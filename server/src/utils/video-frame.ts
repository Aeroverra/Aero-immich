import { extname } from 'node:path';
import { SystemConfig } from 'src/dtos/config.dto.js';
import { BoundingBox } from 'src/repositories/machine-learning.repository.js';
import { FRAME_POSITION_EPSILON } from 'src/utils/media.js';

type FrameSamplingOptions = Pick<
  SystemConfig['machineLearning']['videoFrameAnalysis'],
  'frameDensity' | 'minFrameInterval' | 'maxFrames'
>;

/**
Picks the positions (in milliseconds) of the frames to analyze in a video.
The number of frames grows with the square root of the duration, frames are at least
`minFrameInterval` seconds apart and at most `maxFrames` are taken. Each frame is taken
from the middle of its slice of the video, which skips fade-ins and black first frames.
*/
export const getVideoFrameTimestamps = (
  durationMs: number | null | undefined,
  { frameDensity, minFrameInterval, maxFrames }: FrameSamplingOptions,
): number[] => {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) {
    return [];
  }

  const seconds = durationMs / 1000;
  const countBySpacing = Math.max(1, Math.floor(seconds / minFrameInterval));
  const countByDensity = Math.round(frameDensity * Math.sqrt(seconds));
  const count = Math.max(1, Math.min(countByDensity, countBySpacing, maxFrames));

  const step = durationMs / count;
  return Array.from({ length: count }, (_, index) => Math.floor(step * (index + 0.5)));
};

/** The frames of these containers are found through an index, so seeking to a frame and decoding up to it give the same frame. */
const INDEXED_CONTAINERS = new Set(['.mp4', '.m4v', '.mov', '.3gp', '.3g2', '.mkv', '.webm']);

/**
Whether several frames of the file may be taken in one ffmpeg launch. Other containers, such as MPEG transport streams,
are searched by position, where a launch that seeks to a frame can start at a later one than a launch that decodes up
to it. Their frames are taken one launch each, so the frame a face was found in is the frame its thumbnail is cut from.
*/
export const hasIndexedSeek = (path: string): boolean => INDEXED_CONTAINERS.has(extname(path).toLowerCase());

/**
How many frames one launch decodes or reads for nothing before it hands over its frame, measured with 1080p and 4K
H.264 and HEVC files. A software launch decodes from the keyframe before the frame, half a second of video on average
for a phone, plus the frames its decoder threads have started, plus its own start. A hardware launch mostly waits for
the device: about 250 ms, in which a 1080p file is decoded and copied 200 times and a 4K file 80 times.
*/
const getLaunchCostInFrames = ({ width, height }: FrameGrouping, hardwareDecode: boolean) =>
  hardwareDecode ? Math.round(250 / (0.6 + (0.3 * width * height) / 1_000_000)) : 24;

type FrameGrouping = { width: number; height: number; frameRate: number | null };

/**
Splits the sampled positions (in milliseconds, ascending) into the groups that are each taken by one ffmpeg launch.
Decoding on from one position to the next costs every frame in between, a new launch costs a fixed number of frames,
so the next position joins the group only while the frames up to it are fewer than that. Frames far apart, as in a
long video, are still taken one launch each: seeking 120 times is much cheaper than decoding an hour of video.
*/
export const getVideoFrameGroups = (
  timestamps: number[],
  videoStream: FrameGrouping,
  hardwareDecode: boolean,
): number[][] => {
  const frameRate = videoStream.frameRate && videoStream.frameRate > 0 ? videoStream.frameRate : 30;
  const maxGap = (getLaunchCostInFrames(videoStream, hardwareDecode) / frameRate) * 1000;
  const groups: number[][] = [];
  for (const timestamp of timestamps) {
    const group = groups.at(-1);
    if (group && timestamp - group.at(-1)! <= maxGap) {
      group.push(timestamp);
    } else {
      groups.push([timestamp]);
    }
  }

  return groups;
};

/** The tick of the time base (seconds per tick) a launch that seeks to this position (in milliseconds) starts at. */
export const getFramePosition = (timestampMs: number, timeBase: number) =>
  Math.round(Number((timestampMs / 1000).toFixed(3)) / timeBase + FRAME_POSITION_EPSILON);

/**
Tells which of the positions asked from one launch each frame it wrote stands for. A launch that seeks to a position
gets the first frame at or after it, counted in ticks of the time base of the video, so the frame at `pts` ticks after
the first position of the launch stands for every position up to it that no earlier frame stood for. Mostly that is
one position, two when no frame lies between them, as in a screen recording that stood still.
*/
export const createVideoFrameMatcher = (timestamps: number[]) => {
  let next = 0;
  return (pts: number, timeBase: number): number[] => {
    const position = pts + getFramePosition(timestamps[0], timeBase);
    const matched: number[] = [];
    // the first frame is the one a launch for the first position alone would write
    while (next < timestamps.length && (next === 0 || getFramePosition(timestamps[next], timeBase) <= position)) {
      matched.push(timestamps[next++]);
    }

    return matched;
  };
};

/**
Cuts the JPEG images ffmpeg writes to a pipe one after another apart again. An image ends at its end marker: inside
the compressed picture data a 0xff byte is always followed by a zero or a restart marker, and the segments before it
carry their length, so the marker cannot be mistaken.
*/
export class JpegStreamSplitter {
  private pending: Buffer = Buffer.alloc(0);
  /** how far `pending` has been read */
  private offset = 0;
  private inScan = false;

  push(chunk: Buffer): Buffer[] {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const images: Buffer[] = [];
    for (let image = this.next(); image; image = this.next()) {
      images.push(image);
    }

    return images;
  }

  /** the bytes of an image that has not ended yet */
  get remaining(): number {
    return this.pending.length;
  }

  private next(): Buffer | undefined {
    const data = this.pending;
    if (this.offset === 0) {
      if (data.length < 2) {
        return;
      }

      if (data[0] !== 0xff || data[1] !== 0xd8) {
        throw new Error('Expected the start of a JPEG image');
      }
      this.offset = 2;
    }

    for (;;) {
      if (this.inScan) {
        const marker = data.indexOf(0xff, this.offset);
        if (marker === -1 || marker + 1 >= data.length) {
          this.offset = marker === -1 ? data.length : marker;
          return;
        }

        const code = data[marker + 1];
        if (code === 0x00 || (code >= 0xd0 && code <= 0xd7)) {
          this.offset = marker + 2;
          continue;
        }

        if (code === 0xff) {
          this.offset = marker + 1;
          continue;
        }

        this.offset = marker;
        this.inScan = false;
      }

      if (this.offset + 2 > data.length) {
        return;
      }

      if (data[this.offset] !== 0xff) {
        throw new Error('Expected a JPEG marker');
      }

      const code = data[this.offset + 1];
      if (code === 0xff) {
        this.offset++;
        continue;
      }

      if (code === 0xd9) {
        const end = this.offset + 2;
        const image = Buffer.from(data.subarray(0, end));
        this.pending = data.subarray(end);
        this.offset = 0;
        return image;
      }

      if (code === 0x01 || (code >= 0xd0 && code <= 0xd8)) {
        this.offset += 2;
        continue;
      }

      if (this.offset + 4 > data.length) {
        return;
      }

      const end = this.offset + 2 + data.readUInt16BE(this.offset + 2);
      if (end > data.length) {
        return;
      }

      this.offset = end;
      this.inScan = code === 0xda;
    }
  }
}

export const parseEmbedding = (embedding: string | number[]): number[] =>
  typeof embedding === 'string' ? (JSON.parse(embedding) as number[]) : embedding;

export const cosineDistance = (a: number[], b: number[]): number => {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index++) {
    dot += a[index] * b[index];
    normA += a[index] * a[index];
    normB += b[index] * b[index];
  }

  if (normA === 0 || normB === 0) {
    return 1;
  }

  return 1 - dot / Math.sqrt(normA * normB);
};

export interface VideoFrameEmbedding {
  frameTimestamp: number;
  embedding: string;
}

/**
Drops frames that look almost the same as the previously kept frame or as the thumbnail,
since they cannot improve search results.
*/
export const removeDuplicateFrames = (
  frames: VideoFrameEmbedding[],
  maxDistance: number,
  thumbnailEmbedding?: string | null,
): VideoFrameEmbedding[] => {
  const thumbnail = thumbnailEmbedding ? parseEmbedding(thumbnailEmbedding) : undefined;
  const kept: VideoFrameEmbedding[] = [];
  let previous: number[] | undefined;

  for (const frame of frames) {
    const embedding = parseEmbedding(frame.embedding);
    const isDuplicate =
      (previous && cosineDistance(previous, embedding) <= maxDistance) ||
      (thumbnail && cosineDistance(thumbnail, embedding) <= maxDistance);

    if (isDuplicate) {
      continue;
    }

    kept.push(frame);
    previous = embedding;
  }

  return kept;
};

export interface VideoFrameFace {
  frameTimestamp: number;
  imageWidth: number;
  imageHeight: number;
  boundingBox: BoundingBox;
  score: number;
  embedding: string;
}

export interface VideoFrameFaceGroup {
  /** the clearest, largest detection of this person in the video */
  face: VideoFrameFace;
  /** number of distinct frames this person was detected in */
  frameCount: number;
}

const getFaceQuality = ({ score, boundingBox }: VideoFrameFace) =>
  score * Math.sqrt(Math.max(0, boundingBox.x2 - boundingBox.x1) * Math.max(0, boundingBox.y2 - boundingBox.y1));

export const getFaceSize = ({ boundingBox }: Pick<VideoFrameFace, 'boundingBox'>) =>
  Math.min(boundingBox.x2 - boundingBox.x1, boundingBox.y2 - boundingBox.y1);

/** The frames with a person seen in no other frame and not clearly enough to be kept, clearest person first. */
export const getUnconfirmedFrameTimestamps = (groups: VideoFrameFaceGroup[], minScore: number): number[] => [
  ...new Set(
    groups
      .filter(({ face, frameCount }) => frameCount === 1 && face.score < minScore)
      .map(({ face }) => face.frameTimestamp),
  ),
];

/**
Groups the faces detected across the frames of one video so that every person is kept once.
Faces are visited from best to worst quality and join the first group whose best face is
within `maxDistance`.
*/
export const groupVideoFrameFaces = (faces: VideoFrameFace[], maxDistance: number): VideoFrameFaceGroup[] => {
  const groups: { face: VideoFrameFace; embedding: number[]; frames: Set<number> }[] = [];

  for (const face of faces.toSorted((a, b) => getFaceQuality(b) - getFaceQuality(a))) {
    const embedding = parseEmbedding(face.embedding);
    const group = groups.find((group) => cosineDistance(group.embedding, embedding) <= maxDistance);
    if (group) {
      group.frames.add(face.frameTimestamp);
      continue;
    }

    groups.push({ face, embedding, frames: new Set([face.frameTimestamp]) });
  }

  return groups.map(({ face, frames }) => ({ face, frameCount: frames.size }));
};
