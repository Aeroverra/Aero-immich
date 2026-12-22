import { describe, expect, it } from 'vitest';
import {
  JpegStreamSplitter,
  VideoFrameFace,
  cosineDistance,
  createVideoFrameMatcher,
  getFramePosition,
  getUnconfirmedFrameTimestamps,
  getVideoFrameGroups,
  getVideoFrameTimestamps,
  groupVideoFrameFaces,
  hasIndexedSeek,
  removeDuplicateFrames,
} from 'src/utils/video-frame.js';

const defaults = { frameDensity: 1.2, minFrameInterval: 2, maxFrames: 30 };

const face = (embedding: number[], overrides: Partial<VideoFrameFace> = {}): VideoFrameFace => ({
  frameTimestamp: 0,
  imageWidth: 1920,
  imageHeight: 1080,
  boundingBox: { x1: 100, y1: 100, x2: 300, y2: 300 },
  score: 0.9,
  embedding: JSON.stringify(embedding),
  ...overrides,
});

describe('getVideoFrameTimestamps', () => {
  it.each([
    { seconds: 1.5, count: 1 },
    { seconds: 3, count: 1 },
    { seconds: 10, count: 4 },
    { seconds: 30, count: 7 },
    { seconds: 60, count: 9 },
    { seconds: 180, count: 16 },
    { seconds: 300, count: 21 },
    { seconds: 600, count: 29 },
    { seconds: 1200, count: 30 },
    { seconds: 3600, count: 30 },
  ])('should sample $count frames from a $seconds second video', ({ seconds, count }) => {
    expect(getVideoFrameTimestamps(seconds * 1000, defaults)).toHaveLength(count);
  });

  it('should take each frame from the middle of its slice', () => {
    expect(getVideoFrameTimestamps(10_000, defaults)).toEqual([1250, 3750, 6250, 8750]);
  });

  it('should keep frames at least the minimum interval apart', () => {
    const timestamps = getVideoFrameTimestamps(20_000, { frameDensity: 10, minFrameInterval: 5, maxFrames: 100 });
    expect(timestamps).toEqual([2500, 7500, 12_500, 17_500]);
  });

  it('should respect the maximum', () => {
    expect(getVideoFrameTimestamps(3_600_000, { ...defaults, maxFrames: 5 })).toHaveLength(5);
  });

  it.each([null, undefined, 0, -1, NaN])('should return nothing for a duration of %s', (duration) => {
    expect(getVideoFrameTimestamps(duration, defaults)).toEqual([]);
  });
});

describe('cosineDistance', () => {
  it('should be 0 for the same direction and 1 for orthogonal vectors', () => {
    expect(cosineDistance([1, 2], [2, 4])).toBeCloseTo(0);
    expect(cosineDistance([1, 0], [0, 1])).toBeCloseTo(1);
  });

  it('should treat a zero vector as unrelated', () => {
    expect(cosineDistance([0, 0], [1, 1])).toBe(1);
  });
});

describe('removeDuplicateFrames', () => {
  it('should drop frames that look like the previous kept frame', () => {
    const frames = [
      { frameTimestamp: 1, embedding: '[1, 0]' },
      { frameTimestamp: 2, embedding: '[1, 0.01]' },
      { frameTimestamp: 3, embedding: '[0, 1]' },
      { frameTimestamp: 4, embedding: '[1, 0]' },
    ];

    expect(removeDuplicateFrames(frames, 0.03).map(({ frameTimestamp }) => frameTimestamp)).toEqual([1, 3, 4]);
  });

  it('should drop frames that look like the thumbnail', () => {
    const frames = [
      { frameTimestamp: 1, embedding: '[1, 0]' },
      { frameTimestamp: 2, embedding: '[0, 1]' },
    ];

    expect(removeDuplicateFrames(frames, 0.03, '[1, 0.001]').map(({ frameTimestamp }) => frameTimestamp)).toEqual([2]);
  });
});

describe('getUnconfirmedFrameTimestamps', () => {
  it('should list each frame once that has an unclear person seen in no other frame, clearest person first', () => {
    const groups = groupVideoFrameFaces(
      [
        face([1, 0, 0, 0, 0], { frameTimestamp: 1000, score: 0.7 }),
        face([0, 1, 0, 0, 0], { frameTimestamp: 2000, score: 0.75 }),
        face([0, 0, 1, 0, 0], { frameTimestamp: 2000, score: 0.65 }),
        face([0, 0, 0, 1, 0], { frameTimestamp: 3000, score: 0.85 }),
        face([0, 0, 0, 0, 1], { frameTimestamp: 4000, score: 0.7 }),
        face([0, 0, 0, 0.05, 1], { frameTimestamp: 5000, score: 0.72 }),
      ],
      0.4,
    );

    expect(getUnconfirmedFrameTimestamps(groups, 0.8)).toEqual([2000, 1000]);
  });

  it('should list nothing when every person is clear or seen twice', () => {
    const groups = groupVideoFrameFaces(
      [face([1, 0], { frameTimestamp: 1000, score: 0.8 }), face([0, 1], { frameTimestamp: 2000, score: 0.9 })],
      0.4,
    );

    expect(getUnconfirmedFrameTimestamps(groups, 0.8)).toEqual([]);
  });
});

describe('groupVideoFrameFaces', () => {
  it('should keep one face per person with the best detection', () => {
    const groups = groupVideoFrameFaces(
      [
        face([1, 0], { frameTimestamp: 1, score: 0.8 }),
        face([0.99, 0.05], { frameTimestamp: 2, score: 0.95 }),
        face([1, 0.02], { frameTimestamp: 2, score: 0.7 }),
        face([0, 1], { frameTimestamp: 3 }),
      ],
      0.4,
    );

    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual({ face: expect.objectContaining({ score: 0.95 }), frameCount: 2 });
    expect(groups[1]).toEqual({ face: expect.objectContaining({ frameTimestamp: 3 }), frameCount: 1 });
  });

  it('should prefer larger faces with the same score', () => {
    const [group] = groupVideoFrameFaces(
      [
        face([1, 0], { frameTimestamp: 1, boundingBox: { x1: 0, y1: 0, x2: 50, y2: 50 } }),
        face([1, 0], { frameTimestamp: 2, boundingBox: { x1: 0, y1: 0, x2: 400, y2: 400 } }),
      ],
      0.4,
    );

    expect(group.face.frameTimestamp).toBe(2);
  });
});

describe('hasIndexedSeek', () => {
  it.each(['/a/video.mp4', '/a/IMG_0001.MOV', '/a/clip.mkv', '/a/clip.webm', '/a/old.3gp'])(
    'should allow several frames per launch for %s',
    (path) => expect(hasIndexedSeek(path)).toBe(true),
  );

  it.each(['/a/camcorder.MTS', '/a/recording.ts', '/a/old.avi', '/a/video', '/a/tape.mpg'])(
    'should take the frames of %s one launch each',
    (path) => expect(hasIndexedSeek(path)).toBe(false),
  );
});

describe('getVideoFrameGroups', () => {
  const hd = { width: 1920, height: 1080, frameRate: 30 };
  const uhd = { width: 3840, height: 2160, frameRate: 30 };

  it('should take frames that are seconds apart one launch each when decoding in software', () => {
    expect(getVideoFrameGroups([1000, 3000, 5000], hd, false)).toEqual([[1000], [3000], [5000]]);
  });

  it('should take frames less than 24 frames apart in one software launch', () => {
    // 800 ms at 30 frames per second
    expect(getVideoFrameGroups([1000, 1790, 2600, 3100], hd, false)).toEqual([
      [1000, 1790],
      [2600, 3100],
    ]);
    expect(getVideoFrameGroups([1000, 1500], { ...hd, frameRate: 60 }, false)).toEqual([[1000], [1500]]);
    expect(getVideoFrameGroups([1000, 1990], { ...hd, frameRate: 24 }, false)).toEqual([[1000, 1990]]);
  });

  it('should group further with a hardware decoder, less so for large frames', () => {
    // 205 frames (6.8 s) for 1080p and 81 frames (2.7 s) for 4K
    expect(getVideoFrameGroups([1000, 7800, 14_650], hd, true)).toEqual([[1000, 7800], [14_650]]);
    expect(getVideoFrameGroups([1000, 3690, 6400], uhd, true)).toEqual([[1000, 3690], [6400]]);
  });

  it('should not decode the long stretches between the frames of a long video', () => {
    const timestamps = Array.from({ length: 120 }, (_, index) => 15_000 + index * 30_000);

    expect(getVideoFrameGroups(timestamps, hd, true)).toHaveLength(120);
    expect(getVideoFrameGroups(timestamps, hd, false)).toHaveLength(120);
  });

  it('should assume 30 frames per second when the frame rate is unknown', () => {
    expect(getVideoFrameGroups([1000, 1790, 2600], { ...hd, frameRate: null }, false)).toEqual([[1000, 1790], [2600]]);
    expect(getVideoFrameGroups([1000, 1790], { ...hd, frameRate: 0 }, false)).toEqual([[1000, 1790]]);
  });

  it('should return nothing for no positions', () => {
    expect(getVideoFrameGroups([], hd, true)).toEqual([]);
  });
});

describe('createVideoFrameMatcher', () => {
  const timeBase = 1 / 15_360;
  // the tick of a frame after the first position of the launch, like showinfo prints it
  const tick = (frameMs: number, firstMs: number) =>
    Math.round((frameMs / 1000) * 15_360) - getFramePosition(firstMs, timeBase);

  it('should give the first frame to the first position', () => {
    const match = createVideoFrameMatcher([1250]);

    expect(match(148, timeBase)).toEqual([1250]);
    expect(match(660, timeBase)).toEqual([]);
  });

  it('should give every position the first frame at or after it', () => {
    const match = createVideoFrameMatcher([1250, 3750, 6250]);

    expect(match(tick(1266.667, 1250), timeBase)).toEqual([1250]);
    expect(match(tick(3766.667, 1250), timeBase)).toEqual([3750]);
    expect(match(tick(6266.667, 1250), timeBase)).toEqual([6250]);
    expect(match(tick(6300, 1250), timeBase)).toEqual([]);
  });

  it('should give a frame that lies exactly on a position to that position', () => {
    const match = createVideoFrameMatcher([1000, 2000]);

    expect(match(tick(1000, 1000), timeBase)).toEqual([1000]);
    expect(match(tick(2000, 1000), timeBase)).toEqual([2000]);
  });

  it('should give one frame to two positions when no frame lies between them', () => {
    const match = createVideoFrameMatcher([1000, 1010, 4000]);

    expect(match(tick(1033.333, 1000), timeBase)).toEqual([1000, 1010]);
    expect(match(tick(4000, 1000), timeBase)).toEqual([4000]);
  });

  it('should compare in ticks of the time base like the seek of ffmpeg', () => {
    // with a tick per frame at 30 frames per second, 1.010 s is tick 30, the frame at 1.000 s
    const match = createVideoFrameMatcher([500, 1010]);

    expect(match(0, 1 / 30)).toEqual([500]);
    expect(match(15, 1 / 30)).toEqual([1010]);
  });

  it('should round a position between two ticks up', () => {
    expect(getFramePosition(50, 1 / 30)).toBe(2);
    expect(getFramePosition(1010, 1 / 30)).toBe(30);
    expect(getFramePosition(12_345, 1 / 90_000)).toBe(1_111_050);
  });
});

// start, a segment whose content looks like an end marker, start of scan, picture data with a stuffed 0xff,
// a restart marker and fill bytes, end
const image = (fill: number) =>
  Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x04,
    0xff,
    0xd9,
    0xff,
    0xda,
    0x00,
    0x03,
    0x01,
    fill,
    0xff,
    0x00,
    fill,
    0xff,
    0xd0,
    fill,
    0xff,
    0xff,
    0xd9,
  ]);

describe(JpegStreamSplitter.name, () => {
  it('should cut images that arrive in one chunk apart', () => {
    const splitter = new JpegStreamSplitter();

    expect(splitter.push(Buffer.concat([image(1), image(2), image(3)]))).toEqual([image(1), image(2), image(3)]);
    expect(splitter.remaining).toBe(0);
  });

  it('should cut images apart wherever the chunks end', () => {
    const stream = Buffer.concat([image(1), image(2), image(3)]);
    for (let size = 1; size <= stream.length; size++) {
      const splitter = new JpegStreamSplitter();
      const images: Buffer[] = [];
      for (let offset = 0; offset < stream.length; offset += size) {
        images.push(...splitter.push(stream.subarray(offset, offset + size)));
      }

      expect(images).toEqual([image(1), image(2), image(3)]);
      expect(splitter.remaining).toBe(0);
    }
  });

  it('should keep an image that has not ended', () => {
    const splitter = new JpegStreamSplitter();

    expect(splitter.push(Buffer.concat([image(1), image(2).subarray(0, 10)]))).toEqual([image(1)]);
    expect(splitter.remaining).toBe(10);
  });

  it('should reject data that is not a JPEG image', () => {
    expect(() => new JpegStreamSplitter().push(Buffer.from('not a jpeg'))).toThrow(
      'Expected the start of a JPEG image',
    );
  });
});
