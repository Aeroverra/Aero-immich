import { describe, expect, it } from 'vitest';
import { defaults } from 'src/dtos/config.dto.js';
import {
  ColorTransfer,
  DvProfile,
  DvSignalCompatibility,
  ToneMapping,
  TranscodeHardwareAcceleration,
  TranscodeTarget,
} from 'src/enum.js';
import type { HlsCommandOptions } from 'src/types.js';
import { BaseConfig, VideoFrameConfig, isMirrorMatrix } from 'src/utils/media.js';
import { videoInfoStub } from 'test/fixtures/media.stub.js';

const videoStream = videoInfoStub.videoStreamH264.videoStreams[0];

const create = (ffmpeg: Partial<typeof defaults.ffmpeg>) =>
  VideoFrameConfig.create({ ...defaults.ffmpeg, accelDecode: true, ...ffmpeg });

const getFilters = (options: string[]) => options[options.indexOf('-vf') + 1];

describe(VideoFrameConfig.name, () => {
  it('should seek before the input and write one jpeg frame to stdout', () => {
    const config = VideoFrameConfig.create({ ...defaults.ffmpeg, targetResolution: '720' });

    const { inputOptions, outputOptions } = config.getFrameCommand(12_345, videoStream);

    expect(inputOptions.slice(0, 2)).toEqual(['-ss', '12.345']);
    expect(outputOptions).toEqual(expect.arrayContaining(['-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg']));
    expect(outputOptions[outputOptions.indexOf('-vf') + 1]).toContain('scale=');
  });

  it('should not pass an empty filter graph when no filter is needed', () => {
    const config = VideoFrameConfig.create({ ...defaults.ffmpeg, targetResolution: '1440' });

    const { outputOptions } = config.getFrameCommand(1000, videoStream);

    expect(outputOptions).not.toContain('-vf');
  });

  it('should tone-map hdr videos', () => {
    const config = VideoFrameConfig.create({
      ...defaults.ffmpeg,
      tonemap: ToneMapping.Hable,
      targetResolution: '1440',
    });

    const { outputOptions } = config.getFrameCommand(1000, { ...videoStream, colorTransfer: ColorTransfer.Smpte2084 });

    expect(outputOptions[outputOptions.indexOf('-vf') + 1]).toContain('tonemapx');
  });

  it('should keep the command of a single frame as it was when no decoder is given', () => {
    const config = VideoFrameConfig.create({ ...defaults.ffmpeg, targetResolution: '1440' });

    expect(config.getFrameCommand(12_345, videoStream)).toEqual({
      inputOptions: ['-ss', '12.345', '-sws_flags', 'accurate_rnd+full_chroma_int'],
      outputOptions: ['-map', '0:0', '-frames:v', '1', '-an', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '2'],
    });
  });

  it('should put the decoder options before the seek', () => {
    const config = VideoFrameConfig.create({ ...defaults.ffmpeg, targetResolution: '1440' });

    const { inputOptions } = config.getFrameCommand(1000, videoStream, config.getSoftwareDecoding(true));

    expect(inputOptions.slice(0, 4)).toEqual(['-threads', '6', '-ss', '1.000']);
  });

  describe('getSoftwareDecoding', () => {
    it('should decode a single frame with a few threads and several frames with all of them', () => {
      const config = VideoFrameConfig.create({ ...defaults.ffmpeg, threads: 0 });

      expect(config.getSoftwareDecoding(true)).toEqual({ options: ['-threads', '6'], hardware: false });
      expect(config.getSoftwareDecoding(false)).toEqual({ options: [], hardware: false });
    });

    it('should not use more threads than the transcoding settings allow', () => {
      const config = VideoFrameConfig.create({ ...defaults.ffmpeg, threads: 2 });

      expect(config.getSoftwareDecoding(true).options).toEqual(['-threads', '2']);
      expect(config.getSoftwareDecoding(false).options).toEqual(['-threads', '2']);
      expect(VideoFrameConfig.create({ ...defaults.ffmpeg, threads: 16 }).getSoftwareDecoding(true).options).toEqual([
        '-threads',
        '6',
      ]);
    });
  });

  describe('getFramesCommand', () => {
    it('should seek to the first position and select the first frame at or after each position', () => {
      const config = VideoFrameConfig.create({ ...defaults.ffmpeg, targetResolution: '720' });

      const { inputOptions, outputOptions } = config.getFramesCommand([1250, 3750, 6250], videoStream);

      expect(inputOptions.slice(0, 2)).toEqual(['-ss', '1.250']);
      expect(inputOptions).not.toContain('-threads');
      expect(outputOptions).toEqual(
        expect.arrayContaining(['-frames:v', '3', '-fps_mode', 'passthrough', '-f', 'image2pipe', '-c:v', 'mjpeg']),
      );
      const filters = outputOptions[outputOptions.indexOf('-vf') + 1];
      expect(filters).toBe(
        "select='st(0,round(1.250/TB+1e-7));st(1,pts+ld(0));st(2,prev_pts+ld(0));gt(eq(n,0)" +
          "+between(round(3.750/TB+1e-7),ld(2)+1,ld(1))+between(round(6.250/TB+1e-7),ld(2)+1,ld(1)),0)'," +
          'showinfo=checksum=0,scale=-2:720:flags=lanczos+accurate_rnd+full_chroma_int:out_range=pc',
      );
    });

    it('should use the filters and image settings of a single frame', () => {
      const config = VideoFrameConfig.create({
        ...defaults.ffmpeg,
        tonemap: ToneMapping.Hable,
        targetResolution: '720',
      });
      const hdr = { ...videoStream, colorTransfer: ColorTransfer.Smpte2084 };

      const single = config.getFrameCommand(1000, hdr);
      const several = config.getFramesCommand([1000, 2000], hdr);

      const singleFilters = single.outputOptions[single.outputOptions.indexOf('-vf') + 1];
      expect(singleFilters).toContain('tonemapx');
      expect(several.outputOptions[several.outputOptions.indexOf('-vf') + 1].endsWith(`,${singleFilters}`)).toBe(true);
      expect(several.inputOptions).toEqual(single.inputOptions);
      expect(several.outputOptions.slice(-6)).toEqual(single.outputOptions.slice(-6));
    });

    it('should write a single frame for a single position', () => {
      const config = VideoFrameConfig.create({ ...defaults.ffmpeg, targetResolution: '1440' });

      const { outputOptions } = config.getFramesCommand([500], videoStream, {
        options: ['-hwaccel', 'cuda'],
        hardware: true,
      });

      expect(outputOptions[outputOptions.indexOf('-frames:v') + 1]).toBe('1');
      expect(outputOptions[outputOptions.indexOf('-vf') + 1]).toBe(
        "select='st(0,round(0.500/TB+1e-7));st(1,pts+ld(0));st(2,prev_pts+ld(0));gt(eq(n,0),0)',showinfo=checksum=0",
      );
    });
  });

  describe('getHardwareDecoding', () => {
    const interfaces = { dri: ['card0', 'renderD128'], mali: false };

    it('should decode in software when acceleration or hardware decoding is off', () => {
      expect(
        create({ accel: TranscodeHardwareAcceleration.Disabled }).getHardwareDecoding(videoStream, interfaces),
      ).toBeNull();
      expect(
        create({ accel: TranscodeHardwareAcceleration.Qsv, accelDecode: false }).getHardwareDecoding(
          videoStream,
          interfaces,
        ),
      ).toBeNull();
    });

    it('should decode with CUDA for NVENC and bring the frames back to main memory', () => {
      const decoding = create({ accel: TranscodeHardwareAcceleration.Nvenc }).getHardwareDecoding(
        videoStream,
        interfaces,
      );

      expect(decoding).toEqual({ options: ['-hwaccel', 'cuda', '-threads', '1'], hardware: true });
      expect(decoding!.options).not.toContain('-hwaccel_output_format');
      expect(decoding!.options).not.toContain('-noautorotate');
    });

    it.each([TranscodeHardwareAcceleration.Qsv, TranscodeHardwareAcceleration.Vaapi])(
      'should decode with VAAPI on the device of the settings for %s',
      (accel) => {
        expect(create({ accel }).getHardwareDecoding(videoStream, interfaces)).toEqual({
          options: ['-hwaccel', 'vaapi', '-hwaccel_device', '/dev/dri/renderD128', '-threads', '1'],
          hardware: true,
        });
        expect(
          create({ accel, preferredHwDevice: '/dev/dri/card0' }).getHardwareDecoding(videoStream, interfaces)!.options,
        ).toContain('/dev/dri/card0');
      },
    );

    it('should decode in software when the device is missing', () => {
      const config = create({ accel: TranscodeHardwareAcceleration.Qsv });

      expect(config.getHardwareDecoding(videoStream, { dri: [], mali: false })).toBeNull();
      expect(
        create({ accel: TranscodeHardwareAcceleration.Vaapi, preferredHwDevice: 'renderD129' }).getHardwareDecoding(
          videoStream,
          interfaces,
        ),
      ).toBeNull();
    });

    it('should decode in software with RKMPP', () => {
      expect(
        create({ accel: TranscodeHardwareAcceleration.Rkmpp }).getHardwareDecoding(videoStream, interfaces),
      ).toBeNull();
    });

    it.each([
      { name: 'a codec graphics cards do not decode', stream: { codecName: 'mpeg4' } },
      { name: 'an unknown codec', stream: { codecName: null } },
      { name: '4:2:2 video', stream: { pixelFormat: 'yuv422p10le' } },
      { name: '10-bit H.264', stream: { pixelFormat: 'yuv420p10le' } },
      {
        name: 'Dolby Vision without a base layer',
        stream: {
          codecName: 'hevc',
          pixelFormat: 'yuv420p10le',
          dvProfile: DvProfile.Dvhe05,
          dvBlSignalCompatibilityId: DvSignalCompatibility.None,
        },
      },
    ])('should decode $name in software', ({ stream }) => {
      const config = create({ accel: TranscodeHardwareAcceleration.Nvenc });

      expect(config.getHardwareDecoding({ ...videoStream, ...stream }, interfaces)).toBeNull();
    });

    it.each([
      { codecName: 'hevc', pixelFormat: 'yuv420p10le' },
      { codecName: 'hevc', pixelFormat: 'yuv420p' },
      { codecName: 'h264', pixelFormat: 'yuvj420p' },
      { codecName: 'vp9', pixelFormat: 'yuv420p' },
      { codecName: 'av1', pixelFormat: 'yuv420p10le' },
      {
        codecName: 'hevc',
        pixelFormat: 'yuv420p10le',
        dvProfile: DvProfile.Dvhe08,
        dvBlSignalCompatibilityId: DvSignalCompatibility.Hlg,
      },
    ])('should decode $codecName $pixelFormat with the hardware', (stream) => {
      const config = create({ accel: TranscodeHardwareAcceleration.Nvenc });

      expect(config.getHardwareDecoding({ ...videoStream, ...stream }, interfaces)?.hardware).toBe(true);
    });
  });
});

describe(BaseConfig.name, () => {
  const { Disabled, Nvenc, Qsv, Rkmpp, Vaapi } = TranscodeHardwareAcceleration;
  const landscape = { ...videoStream, width: 3840, height: 2160 };
  const hdr = { ...landscape, pixelFormat: 'yuv420p10le', colorTransfer: ColorTransfer.AribStdB67 };
  const hls = { inputPath: 'in.mp4', target: TranscodeTarget.All, playlistFilename: 'out.m3u8' } as HlsCommandOptions;

  const createConfig = (accel: TranscodeHardwareAcceleration, accelDecode = true) =>
    BaseConfig.create({ ...defaults.ffmpeg, accel, accelDecode }, { dri: ['renderD128'], mali: false });

  describe('rotated videos', () => {
    it.each([
      { accel: Nvenc, filters: 'scale_cuda=-2:720:format=nv12,transpose_cuda=dir=TURN' },
      { accel: Qsv, filters: 'vpp_qsv=transpose=TURN:async_depth=4:w=-1:h=720:scale_mode=hq' },
      { accel: Vaapi, filters: 'scale_vaapi=-2:720:mode=hq,transpose_vaapi=dir=TURN' },
    ])('should turn the frames upright on the gpu with $accel', ({ accel, filters }) => {
      for (const [rotation, turn] of [
        [-90, 'clock'],
        [90, 'cclock'],
        [180, 'reversal'],
      ] as const) {
        const video = { ...landscape, rotation };
        const command = createConfig(accel).getCommand(TranscodeTarget.All, video);
        const args = createConfig(accel).getHlsCommand(hls, video);

        expect(getFilters(command.outputOptions)).toBe(filters.replace('TURN', () => turn));
        expect(getFilters(args)).toBe(filters.replace('TURN', () => turn));
        expect(command.inputOptions).toContain('-noautorotate');
        expect(command.inputOptions.slice(-2)).toEqual(['-display_rotation', '0']);
        expect(args.indexOf('-display_rotation')).toBeGreaterThan(-1);
        expect(args.indexOf('-display_rotation')).toBeLessThan(args.indexOf('-i'));
      }
    });

    it.each([
      { accel: Nvenc, turn: 'transpose_cuda=dir=clock' },
      { accel: Qsv, turn: 'vpp_qsv=transpose=clock:async_depth=4' },
      { accel: Vaapi, turn: 'transpose_vaapi=dir=clock' },
    ])('should turn the frames with $accel when they need no other filter', ({ accel, turn }) => {
      const video = { ...landscape, width: 1280, height: 720, rotation: -90 };

      const { outputOptions } = createConfig(accel).getCommand(TranscodeTarget.Video, video);

      expect(getFilters(outputOptions)).toBe(turn);
    });

    it.each([
      { accel: Nvenc, filters: /^scale_cuda=-2:720,tonemap_cuda=.*:format=nv12,transpose_cuda=dir=clock$/ },
      { accel: Qsv, filters: /^vpp_qsv=transpose=clock:async_depth=4:w=-1:h=720:scale_mode=hq,hwmap=.*,format=qsv$/ },
      { accel: Vaapi, filters: /^scale_vaapi=-2:720:mode=hq,hwmap=.*,format=vaapi,transpose_vaapi=dir=clock$/ },
    ])('should turn and tone-map the frames with $accel', ({ accel, filters }) => {
      const { outputOptions } = createConfig(accel).getCommand(TranscodeTarget.Video, { ...hdr, rotation: -90 });

      expect(getFilters(outputOptions)).toMatch(filters);
    });

    it('should convert 10-bit frames in the filter that turns them with qsv', () => {
      const video = { ...landscape, pixelFormat: 'yuv420p10le', rotation: -90 };

      const { outputOptions } = createConfig(Qsv).getCommand(TranscodeTarget.Video, video);

      expect(getFilters(outputOptions)).toBe(
        'vpp_qsv=transpose=clock:async_depth=4:w=-1:h=720:scale_mode=hq:format=nv12',
      );
    });

    it.each([-90, 90, 180])('should decode a video rotated by %s in software with rkmpp', (rotation) => {
      for (const video of [landscape, hdr]) {
        const command = createConfig(Rkmpp).getCommand(TranscodeTarget.All, { ...video, rotation });

        expect(command).toEqual(createConfig(Rkmpp, false).getCommand(TranscodeTarget.All, { ...video, rotation }));
        expect(command.inputOptions).toEqual([]);
        expect(getFilters(command.outputOptions)).toContain(rotation === 180 ? 'scale=-2:720' : 'scale=720:-2');
      }
    });

    it.each([Nvenc, Qsv, Vaapi, Rkmpp])('should keep the rotation when %s only copies the video', (accel) => {
      const video = { ...landscape, rotation: -90 };

      for (const target of [TranscodeTarget.Audio, TranscodeTarget.None]) {
        const { inputOptions, outputOptions } = createConfig(accel).getCommand(target, video);

        expect(outputOptions).toEqual(expect.arrayContaining(['-c:v', 'copy']));
        expect(inputOptions).not.toContain('-display_rotation');
        expect(outputOptions).not.toContain('-vf');
      }
    });

    it.each([Disabled, Nvenc, Qsv, Vaapi, Rkmpp])(
      'should leave the turn to ffmpeg when decoding in software (%s)',
      (accel) => {
        const { inputOptions, outputOptions } = createConfig(accel, false).getCommand(TranscodeTarget.All, {
          ...landscape,
          rotation: -90,
        });

        expect(inputOptions).not.toContain('-noautorotate');
        expect(inputOptions).not.toContain('-display_rotation');
        expect(getFilters(outputOptions)).not.toContain('transpose');
      },
    );
  });

  it.each([
    { accel: Nvenc, filters: 'scale_cuda=-2:720:format=nv12' },
    { accel: Qsv, filters: 'scale_qsv=-1:720:async_depth=4:mode=hq' },
    { accel: Vaapi, filters: 'scale_vaapi=-2:720:mode=hq' },
    { accel: Rkmpp, filters: 'scale_rkrga=-2:720:format=nv12:afbc=1:async_depth=4' },
  ])('should not turn the frames of a video that is stored upright with $accel', ({ accel, filters }) => {
    const { inputOptions, outputOptions } = createConfig(accel).getCommand(TranscodeTarget.All, landscape);

    expect(getFilters(outputOptions)).toBe(filters);
    expect(inputOptions).not.toContain('-display_rotation');
  });
});

const toMatrix = ([a, b, c, d]: number[]) =>
  `\n00000000: ${a} ${b} 0\n00000001:   ${c}   ${d}   0\n00000002:   0   0  1073741824\n`;

describe(isMirrorMatrix.name, () => {
  it.each([
    { name: 'a half turn', matrix: [-65_536, 0, 0, -65_536], expected: false },
    { name: 'a quarter turn', matrix: [0, -65_536, 65_536, 0], expected: false },
    { name: 'a horizontal mirror', matrix: [-65_536, 0, 0, 65_536], expected: true },
    { name: 'a vertical mirror', matrix: [65_536, 0, 0, -65_536], expected: true },
  ])('should return $expected for $name', ({ matrix, expected }) => {
    expect(isMirrorMatrix(toMatrix(matrix))).toBe(expected);
  });

  it('should not take something else for a mirror', () => {
    expect(isMirrorMatrix('')).toBe(false);
  });
});
