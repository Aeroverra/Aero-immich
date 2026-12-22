import { decodeImage, imageDimensions, type Decode, type Step, type Transform } from '@immich/native-core';
import { Injectable } from '@nestjs/common';
import { ExifDateTime, WriteTags, exiftool } from 'exiftool-vendored';
import ffmpeg, { FfprobeData, FfprobeStream } from 'fluent-ffmpeg';
import { camelCase, upperFirst } from 'lodash-es';
import { Duration } from 'luxon';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { setPriority } from 'node:os';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';
import { Exif } from 'src/database.js';
import {
  AacProfile,
  Av1Profile,
  ColorMatrix,
  ColorPrimaries,
  ColorTransfer,
  DvProfile,
  DvSignalCompatibility,
  H264Profile,
  HevcProfile,
  LogLevel,
} from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import type {
  Bitmap,
  GenerateThumbhashOptions,
  GenerateThumbnailOptions,
  ImageDimensions,
  ProbeOptions,
  TranscodeCommand,
  TransformOptions,
  VideoInfo,
  VideoPacketInfo,
} from 'src/types.js';
import { isMirrorMatrix } from 'src/utils/media.js';
import { handlePromiseError } from 'src/utils/misc.js';
import { JpegStreamSplitter } from 'src/utils/video-frame.js';

const probe = (input: string, options: string[]): Promise<FfprobeData> =>
  new Promise((resolve, reject) =>
    ffmpeg.ffprobe(input, options, (error, data) => (error ? reject(error) : resolve(data))),
  );

const execFileAsync = promisify(execFile);

const pascalCase = (str: string) => upperFirst(camelCase(str.toLowerCase()));

const ROTATIONS: Record<number, Step | undefined> = { 90: 'rotate90', 180: 'rotate180', 270: 'rotate270' };

type ProgressEvent = {
  frames: number;
  currentFps: number;
  currentKbps: number;
  targetSize: number;
  timemark: string;
  percent?: number;
};

/** a frame of a launch for several frames, with its position in ticks of `timeBase` seconds after the first position */
export type ExtractedVideoFrame = { data: Buffer; pts: number; timeBase: number };

export type EmbeddedImage = {
  tag: string;
  buffer: Buffer;
  photometricInterpretation?: number;
};

@Injectable()
export class MediaRepository {
  constructor(private logger: LoggingRepository) {
    this.logger.setContext(MediaRepository.name);
  }

  /**
  @param input file path to the input image
  @param tags binary tags to read, e.g. `PreviewImage`
  @returns every copy of each tag across the file's IFDs and maker notes, ordered by `tags`, then by file order
  @throws if the file cannot be read
  */
  async getEmbeddedImages(input: string, tags: string[]): Promise<EmbeddedImage[]> {
    // tags are named explicitly because -all skips some, e.g. JpgFromRaw in RW2
    const result = await exiftool.read(input, {
      readArgs: ['-g1', '-a', '-n', '-b', '-PhotometricInterpretation', ...tags.map((tag) => `-${tag}`)],
    });
    const groups = Object.values(result).filter(
      (value): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value),
    );

    return tags.flatMap((tag) =>
      groups.flatMap((group) => {
        const data = group[tag];
        if (typeof data !== 'string') {
          return [];
        }

        const buffer = Buffer.from(data.replace(/^base64:/, ''), 'base64');
        return { tag, buffer, photometricInterpretation: group.PhotometricInterpretation as number | undefined };
      }),
    );
  }

  async writeExif(tags: Partial<Exif>, output: string): Promise<boolean> {
    try {
      const tagsToWrite: WriteTags = {
        ExifImageWidth: tags.exifImageWidth,
        ExifImageHeight: tags.exifImageHeight,
        DateTimeOriginal: tags.dateTimeOriginal && ExifDateTime.fromMillis(tags.dateTimeOriginal.getTime()),
        ModifyDate: tags.modifyDate && ExifDateTime.fromMillis(tags.modifyDate.getTime()),
        TimeZone: tags.timeZone,
        GPSLatitude: tags.latitude,
        GPSLongitude: tags.longitude,
        ProjectionType: tags.projectionType,
        City: tags.city,
        Country: tags.country,
        Make: tags.make,
        Model: tags.model,
        LensModel: tags.lensModel,
        Fnumber: tags.fNumber?.toFixed(1),
        FocalLength: tags.focalLength?.toFixed(1),
        ISO: tags.iso,
        ExposureTime: tags.exposureTime,
        ProfileDescription: tags.profileDescription,
        ColorSpace: tags.colorspace,
        Rating: tags.rating === null ? 0 : tags.rating,
        // specially convert Orientation to numeric Orientation# for exiftool
        'Orientation#': tags.orientation ? Number(tags.orientation) : undefined,
      };

      await exiftool.write(output, tagsToWrite, {
        ignoreMinorErrors: true,
        writeArgs: ['-overwrite_original'],
      });
      return true;
    } catch (error: any) {
      this.logger.warn(`Could not write exif data to image: ${error.message}`);
      return false;
    }
  }

  async copyTagGroup(tagGroup: string, source: string, target: string): Promise<boolean> {
    try {
      await exiftool.write(
        target,
        {},
        {
          ignoreMinorErrors: true,
          writeArgs: ['-TagsFromFile', source, `-${tagGroup}:all>${tagGroup}:all`, '-overwrite_original'],
        },
      );
      return true;
    } catch (error: any) {
      this.logger.warn(`Could not copy tag data to image: ${error.message}`);
      return false;
    }
  }

  async decodeImage(input: string | Buffer, options: Decode): Promise<Bitmap> {
    const bitmap = await decodeImage(input, options);
    // the pixels are outside the JS heap, so they are freed by scope rather than left to the garbage collector
    return Object.assign(bitmap, { [Symbol.dispose]: () => bitmap.close() });
  }

  private transform({ size, fit = 'outside', edits = [] }: TransformOptions): Transform {
    const crop = edits.find((edit) => edit.action === 'crop')?.parameters;
    const steps: Step[] = [];
    for (const edit of edits) {
      if (edit.action === 'rotate') {
        const step = ROTATIONS[edit.parameters.angle];
        if (step) {
          steps.push(step);
        }
      } else if (edit.action === 'mirror') {
        steps.push(edit.parameters.axis === 'horizontal' ? 'mirrorHorizontal' : 'mirrorVertical');
      }
    }

    return { crop: crop && { left: crop.x, top: crop.y, width: crop.width, height: crop.height }, steps, size, fit };
  }

  generateThumbnail(image: Bitmap, options: GenerateThumbnailOptions, output: string): Promise<void> {
    const { size, fit, edits, ...encode } = options;
    return image.save(output, encode, this.transform({ size, fit, edits }));
  }

  async generateThumbhash(image: Bitmap, options: GenerateThumbhashOptions): Promise<Buffer> {
    const { rgbaToThumbHash } = await import('thumbhash');
    const { data, width, height } = await image.pixels(this.transform({ ...options, fit: 'inside', size: 100 }));
    return Buffer.from(rgbaToThumbHash(width, height, data));
  }

  async probe(input: string, options?: ProbeOptions): Promise<VideoInfo> {
    const results = await probe(input, options?.countFrames ? ['-count_packets'] : []); // gets frame count quickly: https://stackoverflow.com/a/28376817
    await this.clearMirrorRotation(input, results.streams);
    return {
      format: {
        formatName: results.format.format_name,
        formatLongName: results.format.format_long_name,
        duration: this.parseFloat(results.format.duration),
        bitrate: this.parseInt(results.format.bit_rate),
        isFragmented: this.isFragmented(results),
      },
      videoStreams: results.streams
        .filter((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic)
        .sort((a, b) => this.compareStreams(a, b))
        .map((stream) => {
          const height = this.parseInt(stream.height);
          const dar = this.getDar(stream.display_aspect_ratio);
          const timeBase = this.parseRational(stream.time_base);
          return {
            index: stream.index,
            height,
            width: dar ? Math.round(height * dar) : this.parseInt(stream.width),
            codecName: stream.codec_name === 'h265' ? 'hevc' : (stream.codec_name ?? null),
            profile: this.parseVideoProfile(stream.codec_name, stream.profile as string | undefined) ?? null,
            level: this.parseOptionalInt(stream.level),
            frameCount: this.parseInt(options?.countFrames ? stream.nb_read_packets : stream.nb_frames),
            frameRate: this.parseFrameRate(stream.avg_frame_rate ?? stream.r_frame_rate),
            timeBase: timeBase?.den ?? null,
            timeBaseNum: timeBase?.num ?? null,
            rotation: this.parseInt(stream.rotation),
            bitrate: this.parseInt(stream.bit_rate),
            pixelFormat: stream.pix_fmt || 'yuv420p',
            colorPrimaries: this.parseEnum(ColorPrimaries, stream.color_primaries) ?? ColorPrimaries.Unknown,
            colorMatrix: this.parseEnum(ColorMatrix, stream.color_space) ?? ColorMatrix.Unknown,
            colorTransfer: this.parseEnum(ColorTransfer, stream.color_transfer) ?? ColorTransfer.Unknown,
            dvProfile: this.parseOptionalInt(stream.dv_profile) as DvProfile | null,
            dvLevel: this.parseOptionalInt(stream.dv_level),
            dvBlSignalCompatibilityId: this.parseOptionalInt(
              stream.dv_bl_signal_compatibility_id,
            ) as DvSignalCompatibility | null,
          };
        }),
      audioStreams: results.streams
        .filter((stream) => stream.codec_type === 'audio' && stream.codec_name !== 'unknown')
        .sort((a, b) => this.compareStreams(a, b))
        .map((stream) => ({
          index: stream.index,
          codecName: stream.codec_name ?? null,
          profile:
            stream.codec_name === 'aac' ? this.parseEnum(AacProfile, stream.profile as string | undefined) : null,
          bitrate: this.parseInt(stream.bit_rate),
        })),
    };
  }

  extractVideoFrame(
    input: string,
    { inputOptions, outputOptions }: { inputOptions: string[]; outputOptions: string[] },
    timeoutMs = 120_000,
  ): Promise<Buffer> {
    const args = ['-nostdin', '-v', 'error', ...inputOptions, '-i', input, ...outputOptions, 'pipe:1'];
    return this.pipeFfmpeg(args, timeoutMs, 'a frame');
  }

  /**
  Runs one ffmpeg launch that writes several JPEG frames to stdout (`VideoFrameConfig.getFramesCommand`) and hands
  them over one at a time, each with the tick its `showinfo` filter printed for it. ffmpeg is only read while the
  caller waits for a frame, so it stops decoding while a frame is looked at and at most two frames are kept in memory.
  The launch is ended when the caller stops asking. `timeoutMs` is how long one frame may take to arrive.

  Fails when ffmpeg does, also when it reports that the hardware decoder it was asked for could not be set up: it
  would carry on with a single software thread, so the caller is better off asking again without the hardware.
  */
  async *extractVideoFrames(
    input: string,
    { inputOptions, outputOptions }: { inputOptions: string[]; outputOptions: string[] },
    timeoutMs = 120_000,
  ): AsyncGenerator<ExtractedVideoFrame> {
    const args = [
      '-nostdin',
      '-hide_banner',
      '-nostats',
      '-loglevel',
      'level+info',
      ...inputOptions,
      '-i',
      input,
      ...outputOptions,
      'pipe:1',
    ];
    this.logger.debug(`ffmpeg ${args.join(' ')}`);
    const ffmpegProcess = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      if (ffmpegProcess.pid) {
        setPriority(ffmpegProcess.pid, 10);
      }
    } catch {
      // lowering the priority is best effort
    }

    const splitter = new JpegStreamSplitter();
    const images: Buffer[] = [];
    const ticks: number[] = [];
    const errors: string[] = [];
    let timeBase: number | undefined;
    let line = '';
    let failure: Error | undefined;
    let exitCode: number | null | undefined;
    let wake: (() => void) | undefined;
    const notify = () => wake?.();
    const fail = (error: Error) => {
      failure ??= error;
      ffmpegProcess.kill('SIGKILL');
      notify();
    };

    ffmpegProcess.stdout.on('data', (chunk: Buffer) => {
      try {
        images.push(...splitter.push(chunk));
      } catch (error) {
        return fail(error as Error);
      }

      if (images.length >= 2) {
        ffmpegProcess.stdout.pause();
      }
      notify();
    });
    ffmpegProcess.stderr.setEncoding('utf8');
    ffmpegProcess.stderr.on('data', (chunk: string) => {
      const lines = (line + chunk).split('\n');
      line = lines.pop()!;
      for (const text of lines) {
        const frame = /Parsed_showinfo.*\bn: *\d+ +pts: *(-?\d+)/.exec(text);
        if (frame) {
          ticks.push(Number(frame[1]));
          continue;
        }

        const config = /Parsed_showinfo.*config in time_base: (\d+)\/(\d+)/.exec(text);
        if (config) {
          timeBase = Number(config[1]) / Number(config[2]);
        } else if (text.includes('hwaccel initialisation returned error')) {
          fail(new Error(`ffmpeg could not set up the hardware decoder for ${input}: ${text.trim()}`));
        } else if (/\[(error|fatal|panic)\]/.test(text) && errors.length < 20) {
          errors.push(text.trim());
        }
      }
      notify();
    });
    ffmpegProcess.on('error', (error) => fail(error));
    ffmpegProcess.on('close', (code) => {
      exitCode = code;
      notify();
    });

    try {
      for (;;) {
        if (failure) {
          throw failure;
        }

        if (images.length > 0 && ticks.length > 0 && timeBase !== undefined) {
          const frame = { data: images.shift()!, pts: ticks.shift()!, timeBase };
          ffmpegProcess.stdout.resume();
          yield frame;
          continue;
        }

        if (exitCode !== undefined) {
          if (exitCode !== 0 || images.length > 0 || splitter.remaining > 0) {
            throw new Error(
              `ffmpeg exited with code ${exitCode} before all frames of ${input} were written: ${errors.join(' ')}`,
            );
          }
          return;
        }

        let timeout: NodeJS.Timeout | undefined;
        await new Promise<void>((resolve) => {
          wake = resolve;
          timeout = setTimeout(
            () => fail(new Error(`ffmpeg timed out after ${timeoutMs}ms while extracting frames from ${input}`)),
            timeoutMs,
          );
        });
        clearTimeout(timeout);
        wake = undefined;
      }
    } finally {
      ffmpegProcess.stdout.removeAllListeners('data');
      ffmpegProcess.stderr.removeAllListeners('data');
      if (exitCode === undefined) {
        ffmpegProcess.kill('SIGKILL');
        // the pipes of a launch that is ended early are drained so that it can exit
        ffmpegProcess.stdout.resume();
        ffmpegProcess.stderr.resume();
      }
    }
  }

  /**
  Extracts one audio stream as 16 kHz mono Ogg Opus, the sample rate speech recognition works at.
  Speech stays clear at this bitrate and an hour of audio is about 15 MB.
  */
  extractAudio(input: string, streamIndex: number, timeoutMs = 600_000): Promise<Buffer> {
    const args = [
      '-nostdin',
      '-v',
      'error',
      '-i',
      input,
      '-map',
      `0:${streamIndex}`,
      '-vn',
      '-sn',
      '-dn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      '-application',
      'voip',
      '-f',
      'ogg',
      'pipe:1',
    ];
    return this.pipeFfmpeg(args, timeoutMs, 'audio');
  }

  private pipeFfmpeg(args: string[], timeoutMs: number, output: string): Promise<Buffer> {
    const input = args[args.indexOf('-i') + 1];
    this.logger.debug(`ffmpeg ${args.join(' ')}`);
    const ffmpegProcess = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      if (ffmpegProcess.pid) {
        setPriority(ffmpegProcess.pid, 10);
      }
    } catch {
      // lowering the priority is best effort
    }

    const chunks: Buffer[] = [];
    let stderr = '';
    ffmpegProcess.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    ffmpegProcess.stderr.setEncoding('utf8');
    ffmpegProcess.stderr.on('data', (chunk: string) => (stderr += chunk));

    return new Promise<Buffer>((resolve, reject) => {
      const timeout = setTimeout(() => {
        ffmpegProcess.kill('SIGKILL');
        reject(new Error(`ffmpeg timed out after ${timeoutMs}ms while extracting ${output} from ${input}`));
      }, timeoutMs);

      ffmpegProcess.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });

      ffmpegProcess.on('close', (code) => {
        clearTimeout(timeout);
        const buffer = Buffer.concat(chunks);
        if (code !== 0 || buffer.length === 0) {
          return reject(new Error(`ffmpeg exited with code ${code} without ${output}: ${stderr.trim()}`));
        }
        resolve(buffer);
      });
    });
  }

  /**
  Needed for accurate segments, especially when remuxing, seeking and/or VFR is involved.
  Scanning packets for keyframes in JS is much faster than -skip_frame nokey since it avoids decoding the video.
  */
  probePackets(input: string, streamIndex: number): Promise<VideoPacketInfo | null> {
    const ffprobe = spawn(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        String(streamIndex),
        '-show_entries',
        'packet=pts,duration,flags',
        '-of',
        'csv=p=0',
        input,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let totalDuration = 0;
    const keyframePts: number[] = [];
    const keyframeAccDuration: number[] = [];
    const keyframeOwnDuration: number[] = [];
    const postDiscard: { pts: number; duration: number }[] = [];
    const parseLine = (line: string) => {
      if (!line) {
        return;
      }
      const [ptsStr, durationStr, flags] = line.split(',', 3);
      const pts = Number.parseInt(ptsStr);
      const duration = Number.parseInt(durationStr);
      if (Number.isNaN(pts) || Number.isNaN(duration) || !flags) {
        return;
      }
      // Discarded packets don't contribute to packet count, but still contribute to video duration
      totalDuration += duration;
      if (flags[1] !== 'D') {
        postDiscard.push({ pts, duration });
      }

      if (flags[0] !== 'K') {
        return;
      }

      keyframePts.push(pts);
      keyframeAccDuration.push(totalDuration);
      // VFR content can have variable duration keyframes,
      // so we need to track their duration separately for accurate segment boundaries.
      // Non-keyframes are accounted for in totalDuration.
      keyframeOwnDuration.push(duration);
    };

    let stderr = '';
    let remainder = '';
    ffprobe.stderr.setEncoding('utf8');
    ffprobe.stderr.on('data', (chunk: string) => (stderr += chunk));
    ffprobe.stdout.setEncoding('utf8');
    ffprobe.stdout.on('data', (chunk: string) => {
      const lines = chunk.split('\n');
      lines[0] = remainder + lines[0];
      remainder = lines.pop() as string;
      for (const line of lines) {
        parseLine(line);
      }
    });

    return new Promise<VideoPacketInfo | null>((resolve, reject) => {
      ffprobe.on('error', reject);
      ffprobe.on('close', (code) => {
        if (code !== 0) {
          return reject(new Error(`ffprobe exited with code ${code}: ${stderr.trim()}`));
        }
        parseLine(remainder);
        if (postDiscard.length === 0) {
          return resolve(null);
        }

        resolve({
          totalDuration,
          packetCount: postDiscard.length,
          outputFrames: this.cfrOutputFrames(postDiscard, postDiscard.length / totalDuration),
          keyframePts,
          keyframeAccDuration,
          keyframeOwnDuration,
        });
      });
    });
  }

  transcode(input: string, output: string | Writable, options: TranscodeCommand): Promise<void> {
    if (!options.twoPass) {
      return new Promise((resolve, reject) => {
        this.configureFfmpegCall(input, output, options)
          .on('error', reject)
          .on('end', () => resolve())
          .run();
      });
    }

    if (typeof output !== 'string') {
      throw new TypeError('Two-pass transcoding does not support writing to a stream');
    }

    // two-pass allows for precise control of bitrate at the cost of running twice
    // recommended for vp9 for better quality and compression
    return new Promise((resolve, reject) => {
      // first pass output is not saved as only the .log file is needed
      this.configureFfmpegCall(input, '/dev/null', options)
        .addOptions('-pass', '1')
        .addOptions('-passlogfile', output)
        .addOptions('-f null')
        .on('error', reject)
        .on('end', () => {
          // second pass
          this.configureFfmpegCall(input, output, options)
            .addOptions('-pass', '2')
            .addOptions('-passlogfile', output)
            .on('error', reject)
            .on('end', () => handlePromiseError(fs.unlink(`${output}-0.log`), this.logger))
            .on('end', () => handlePromiseError(fs.rm(`${output}-0.log.mbtree`, { force: true }), this.logger))
            .on('end', () => resolve())
            .run();
        })
        .run();
    });
  }

  async getVideoFrame(input: string, options: TranscodeCommand): Promise<Buffer> {
    const chunks: Buffer[] = [];
    const output = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk);
        callback();
      },
    });
    await this.transcode(input, output, options);
    return Buffer.concat(chunks);
  }

  getImageMetadata(input: string | Buffer): Promise<ImageDimensions> {
    return imageDimensions(input);
  }

  private configureFfmpegCall(input: string, output: string | Writable, options: TranscodeCommand) {
    const ffmpegCall = ffmpeg(input, { niceness: 10 })
      .inputOptions(options.inputOptions)
      .outputOptions(options.outputOptions)
      .output(output)
      .on('start', (command: string) => this.logger.debug(command))
      .on('error', (error, _, stderr) => this.logger.error(stderr || error));

    const { frameCount, percentInterval } = options.progress;
    const frameInterval = Math.ceil(frameCount / (100 / percentInterval));
    if (this.logger.isLevelEnabled(LogLevel.Debug) && frameCount && frameInterval) {
      let lastProgressFrame: number = 0;
      ffmpegCall.on('progress', (progress: ProgressEvent) => {
        if (progress.frames - lastProgressFrame < frameInterval) {
          return;
        }

        lastProgressFrame = progress.frames;
        const percent = ((progress.frames / frameCount) * 100).toFixed(2);
        const ms = progress.currentFps ? Math.floor((frameCount - progress.frames) / progress.currentFps) * 1000 : 0;
        const duration = ms ? Duration.fromMillis(ms).rescale().toHuman({ unitDisplay: 'narrow' }) : '';
        const outputText = output instanceof Writable ? 'stream' : output.split('/').pop();
        this.logger.debug(
          `Transcoding ${percent}% done${duration ? `, estimated ${duration} remaining` : ''} for output ${outputText}`,
        );
      });
    }

    return ffmpegCall;
  }

  // ffprobe reports a video that is only mirrored as turned by 180 degrees, its matrix tells the two apart
  private async clearMirrorRotation(input: string, streams: FfprobeStream[]) {
    for (const stream of streams) {
      if (stream.codec_type !== 'video' || Math.abs(this.parseInt(stream.rotation)) !== 180) {
        continue;
      }

      const args = ['-v', 'error', '-select_streams', String(stream.index)];
      args.push('-show_entries', 'stream_side_data=displaymatrix', '-of', 'json', input);
      const { stdout } = await execFileAsync('ffprobe', args, { timeout: 60_000 });
      const sideData: { displaymatrix?: string }[] = JSON.parse(stdout).streams?.[0]?.side_data_list ?? [];
      if (sideData.some(({ displaymatrix }) => displaymatrix && isMirrorMatrix(displaymatrix))) {
        stream.rotation = '0';
      }
    }
  }

  private isFragmented({ format, streams }: FfprobeData): boolean {
    const video = streams.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
    return format.format_long_name === 'QuickTime / MOV' && !!video && this.parseInt(video.nb_frames) === 0;
  }

  private parseInt(value: string | number | undefined): number {
    return Number.parseInt(value as string) || 0;
  }

  private parseFloat(value: string | number | undefined): number {
    // eslint-disable-next-line unicorn/prefer-number-coercion
    return Number.parseFloat(value as string) || 0;
  }

  private parseOptionalInt(value: string | number | undefined): number | null {
    const parsed = Number.parseInt(value as string);
    return Number.isNaN(parsed) ? null : parsed;
  }

  private parseEnum<E extends Record<string, number | string>>(enumObj: E, value?: string) {
    return value && typeof value === 'string'
      ? ((enumObj[pascalCase(value)] as Extract<E[keyof E], number> | undefined) ?? null)
      : null;
  }

  /** Parse a rational like "60000/1001" or "1/600" into `{ num, den }`. */
  private parseRational(value: string | undefined): { num: number; den: number } | null {
    if (value) {
      const [num, den = 1] = value.split('/').map(Number);
      if (num && den) {
        return { num, den };
      }
    }
    return null;
  }

  private parseFrameRate(value: string | undefined): number | null {
    const r = this.parseRational(value);
    return r ? r.num / r.den : null;
  }

  private getDar(dar: string | undefined): number {
    if (dar) {
      const [darW, darH] = dar.split(':').map(Number);
      if (darW && darH) {
        return darW / darH;
      }
    }

    return 0;
  }

  private parseVideoProfile(codec?: string, profile?: string) {
    switch (codec) {
      case 'h264': {
        return this.parseEnum(H264Profile, profile);
      }
      case 'h265':
      case 'hevc': {
        return this.parseEnum(HevcProfile, profile);
      }
      case 'av1': {
        return this.parseEnum(Av1Profile, profile);
      }
      default: {
        return null;
      }
    }
  }

  private compareStreams(a: FfprobeStream, b: FfprobeStream): number {
    const d = (b.disposition?.default ?? 0) - (a.disposition?.default ?? 0);
    if (d !== 0) {
      return d;
    }
    return this.parseInt(b.bit_rate) - this.parseInt(a.bit_rate);
  }

  /* Ported from https://code.ffmpeg.org/FFmpeg/FFmpeg/src/commit/5c44245878e235ae64fe87fb9877644856d33d1d/fftools/ffmpeg_filter.c
   * SPDX-License-Identifier: LGPL-2.1-or-later
   * Copyright (c) FFmpeg authors and contributors — https://ffmpeg.org/
   * Modifications: TS port operating on probe-derived packet metadata rather than decoded AVFrames. */
  private cfrOutputFrames(packets: { pts: number; duration: number }[], slotsPerTick: number) {
    packets.sort((a, b) => a.pts - b.pts);
    const firstPts = packets[0].pts;
    let outputFrames = 0;
    let nextPts = 0;
    const history = [0, 0, 0];
    for (const pkt of packets) {
      const syncIpts = (pkt.pts - firstPts) * slotsPerTick;
      const duration = pkt.duration * slotsPerTick;
      let delta0 = syncIpts - nextPts;
      const delta = delta0 + duration;

      if (delta0 < 0 && delta > 0) {
        delta0 = 0;
      }

      let nb = 1;
      let nbPrev = 0;
      if (delta < -1.1) {
        nb = 0;
      } else if (delta > 1.1) {
        nb = Math.round(delta);
        if (delta0 > 1.1) {
          nbPrev = Math.round(delta0 - 0.6);
        }
      }
      outputFrames += nb;
      nextPts += nb;
      history[2] = history[1];
      history[1] = history[0];
      history[0] = nbPrev;
    }
    const median = history.sort((a, b) => a - b)[1];
    return outputFrames + median;
  }
}
