import { ChildProcess, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { defaults } from 'src/dtos/config.dto.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { ExtractedVideoFrame, MediaRepository } from 'src/repositories/media.repository.js';
import { VideoFrameConfig } from 'src/utils/media.js';
import { createVideoFrameMatcher } from 'src/utils/video-frame.js';
import { videoInfoStub } from 'test/fixtures/media.stub.js';
import { automock } from 'test/utils.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const jpeg = (fill: number) => Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, fill, fill, 0xff, 0xd9]);
const showinfo = (index: number, pts: number) =>
  `[Parsed_showinfo_1 @ 0x55d0] [info] n:${String(index).padStart(4)} pts:${String(pts).padStart(7)} pts_time:${pts / 15_360} duration:    512 fmt:yuv420p\n`;
const header =
  "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '/video.mp4':\n" +
  '[Parsed_showinfo_1 @ 0x55d0] [info] config in time_base: 1/15360, frame_rate: 30/1\n' +
  '[Parsed_showinfo_1 @ 0x55d0] [info] config out time_base: 0/0, frame_rate: 0/0\n';
const command = { inputOptions: ['-ss', '1.000'], outputOptions: ['-frames:v', '3'] };

class FakeFfmpeg extends EventEmitter {
  pid = undefined;
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => {
    this.exit(null);
    return true;
  });

  exit(code: number | null) {
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit('close', code));
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe(`${MediaRepository.name} video frames`, () => {
  let sut: MediaRepository;
  let ffmpeg: FakeFfmpeg;

  beforeEach(() => {
    // eslint-disable-next-line no-sparse-arrays
    sut = new MediaRepository(automock(LoggingRepository, { args: [, { getEnv: () => ({}) }], strict: false }));
    ffmpeg = new FakeFfmpeg();
  });

  afterEach(() => {
    vi.mocked(spawn).mockClear();
  });

  const start = () => {
    vi.mocked(spawn).mockReturnValueOnce(ffmpeg as unknown as ChildProcess);
    return sut.extractVideoFrames('/video.mp4', command, 200);
  };

  describe('extractVideoFrames', () => {
    it('should ask ffmpeg for the ticks of the frames and hand the frames over with them', async () => {
      const frames = start();
      const first = frames.next();
      ffmpeg.stderr.write(header + showinfo(0, 148) + showinfo(1, 38_548));
      ffmpeg.stdout.write(Buffer.concat([jpeg(1), jpeg(2).subarray(0, 4)]));

      await expect(first).resolves.toEqual({ done: false, value: { data: jpeg(1), pts: 148, timeBase: 1 / 15_360 } });

      ffmpeg.stdout.write(jpeg(2).subarray(4));
      ffmpeg.exit(0);

      await expect(frames.next()).resolves.toEqual({
        done: false,
        value: { data: jpeg(2), pts: 38_548, timeBase: 1 / 15_360 },
      });
      await expect(frames.next()).resolves.toEqual({ done: true, value: undefined });
      expect(spawn).toHaveBeenCalledWith(
        'ffmpeg',
        [
          '-nostdin',
          '-hide_banner',
          '-nostats',
          '-loglevel',
          'level+info',
          '-ss',
          '1.000',
          '-i',
          '/video.mp4',
          '-frames:v',
          '3',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
    });

    it('should wait for the tick of a frame that arrives first', async () => {
      const frames = start();
      const first = frames.next();
      ffmpeg.stdout.write(jpeg(1));
      await tick();
      ffmpeg.stderr.write(header.slice(0, 80));
      await tick();
      ffmpeg.stderr.write(header.slice(80) + showinfo(0, 0));

      await expect(first).resolves.toEqual({ done: false, value: { data: jpeg(1), pts: 0, timeBase: 1 / 15_360 } });
      await frames.return(undefined);
    });

    it('should stop reading ffmpeg while the caller looks at a frame', async () => {
      const frames = start();
      ffmpeg.stderr.write(header + [0, 1, 2, 3, 4].map((index) => showinfo(index, index * 512)).join(''));
      for (const fill of [1, 2, 3, 4, 5]) {
        ffmpeg.stdout.write(jpeg(fill));
        await tick();
      }

      await expect(frames.next()).resolves.toMatchObject({ value: { data: jpeg(1), pts: 0 } });
      await tick();
      // two frames wait in memory, the rest stays in the pipe
      expect(ffmpeg.stdout.isPaused()).toBe(true);
      expect(ffmpeg.stdout.readableLength).toBeGreaterThan(0);

      const rest: ExtractedVideoFrame[] = [];
      ffmpeg.exit(0);
      for await (const frame of frames) {
        rest.push(frame);
      }
      expect(rest.map(({ data, pts }) => [data[6], pts])).toEqual([
        [2, 512],
        [3, 1024],
        [4, 1536],
        [5, 2048],
      ]);
    });

    it('should end ffmpeg when the caller stops asking', async () => {
      const frames = start();
      ffmpeg.stderr.write(header + showinfo(0, 0));
      ffmpeg.stdout.write(jpeg(1));

      for await (const frame of frames) {
        expect(frame.pts).toBe(0);
        break;
      }

      expect(ffmpeg.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it('should fail when ffmpeg fails, after the frames it wrote', async () => {
      const frames = start();
      ffmpeg.stderr.write(header + showinfo(0, 0));
      ffmpeg.stdout.write(jpeg(1));
      ffmpeg.stderr.write('[h264 @ 0x1] [error] Invalid NAL unit size\n[in#0 @ 0x2] [info] not an error\n');
      ffmpeg.exit(187);

      await expect(frames.next()).resolves.toMatchObject({ value: { pts: 0 } });
      await expect(frames.next()).rejects.toThrow(
        'ffmpeg exited with code 187 before all frames of /video.mp4 were written: [h264 @ 0x1] [error] Invalid NAL unit size',
      );
    });

    it('should fail when ffmpeg ends in the middle of a frame', async () => {
      const frames = start();
      ffmpeg.stderr.write(header + showinfo(0, 0));
      ffmpeg.stdout.write(jpeg(1).subarray(0, 5));
      ffmpeg.exit(0);

      await expect(frames.next()).rejects.toThrow('ffmpeg exited with code 0 before all frames');
    });

    it('should end ffmpeg and fail when the hardware decoder cannot be set up', async () => {
      const frames = start();
      const first = frames.next();
      ffmpeg.stdout.write(jpeg(1));
      ffmpeg.stderr.write(
        '[h264 @ 0x1] [error] Failed setup for format vaapi: hwaccel initialisation returned error.\n' +
          header +
          showinfo(0, 0),
      );

      await expect(first).rejects.toThrow('ffmpeg could not set up the hardware decoder for /video.mp4');
      expect(ffmpeg.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it('should end ffmpeg and fail when a frame takes too long', async () => {
      const frames = start();
      ffmpeg.stderr.write(header + showinfo(0, 0));
      ffmpeg.stdout.write(jpeg(1));

      await expect(frames.next()).resolves.toMatchObject({ value: { pts: 0 } });
      // the time the caller takes does not count
      await new Promise((resolve) => setTimeout(resolve, 300));
      ffmpeg.stderr.write(showinfo(1, 512));
      ffmpeg.stdout.write(jpeg(2));
      await expect(frames.next()).resolves.toMatchObject({ value: { pts: 512 } });

      await expect(frames.next()).rejects.toThrow(
        'ffmpeg timed out after 200ms while extracting frames from /video.mp4',
      );
      expect(ffmpeg.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it('should fail when ffmpeg cannot be started', async () => {
      const frames = start();
      const first = frames.next();
      ffmpeg.emit('error', new Error('spawn ffmpeg ENOENT'));

      await expect(first).rejects.toThrow('spawn ffmpeg ENOENT');
    });
  });

  // needs ffmpeg, which the server image has and a bare checkout may not
  describe.skipIf(spawnSync('ffmpeg', ['-version']).status !== 0)('with ffmpeg', () => {
    const videoStream = { ...videoInfoStub.videoStreamH264.videoStreams[0], width: 320, height: 240, frameRate: 30 };
    // on a frame, between frames, two before the same frame, in the next group of pictures, and past the end
    const timestamps = [0, 333, 401, 410, 700, 1500, 2950, 5000];

    it.each([
      { name: 'a video with reordered frames', options: ['-g', '30', '-bf', '2'], preview: '1440' },
      { name: 'a video that is scaled down', options: ['-g', '12', '-bf', '0'], preview: '120' },
      { name: 'a video with a tick per frame', options: ['-g', '30', '-video_track_timescale', '30'], preview: '1440' },
    ])('should give the frames a launch per position gives for $name', async ({ options, preview }) => {
      using dir = mkdtempDisposableSync(join(tmpdir(), 'media-repository-frames-'));
      const video = join(dir.path, 'video.mp4');
      const made = spawnSync('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x240:rate=30',
        '-t',
        '3',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        ...options,
        video,
      ]);
      expect(made.status).toBe(0);

      const config = VideoFrameConfig.create({ ...defaults.ffmpeg, targetResolution: preview });
      const single = new Map<number, Buffer>();
      for (const timestamp of timestamps) {
        const frame = await sut
          .extractVideoFrame(video, config.getFrameCommand(timestamp, videoStream))
          .catch(() => null);
        if (frame) {
          single.set(timestamp, frame);
        }
      }

      const grouped = new Map<number, Buffer>();
      const match = createVideoFrameMatcher(timestamps);
      for await (const { data, pts, timeBase } of sut.extractVideoFrames(
        video,
        config.getFramesCommand(timestamps, videoStream),
      )) {
        for (const timestamp of match(pts, timeBase)) {
          grouped.set(timestamp, data);
        }
      }

      expect(single.keys().toArray()).toEqual([0, 333, 401, 410, 700, 1500, 2950]);
      expect(grouped.keys().toArray()).toEqual(single.keys().toArray());
      for (const [timestamp, frame] of single) {
        expect(grouped.get(timestamp)!.equals(frame), `the frame at ${timestamp} ms`).toBe(true);
      }
      expect(grouped.get(401)).toBe(grouped.get(410));
      expect(grouped.get(333)!.equals(grouped.get(401)!)).toBe(false);
    });
  });
});
