import { decodeImage, imageDimensions } from '@immich/native-core';
import { ImageSample, ImageSampleResult, Rotation } from 'src/takeout/types.js';

const SAMPLE_SIZE = 32;
const PIXEL_LIMIT = 268_402_689;
const MIN_SIMILARITY = 0.95;
const ASPECT_TOLERANCE = 0.02;
/** shortest side the image is decoded at before it is averaged down to the sample */
const DECODE_SIZE = 128;

async function toBuffer(input: NodeJS.ReadableStream | Buffer): Promise<Buffer> {
  if (Buffer.isBuffer(input)) {
    return input;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks);
}

/** for each output index, the source indexes it covers and their share of it (an area average) */
function areaWeights(source: number, target: number): Array<Array<[number, number]>> {
  const scale = source / target;
  return Array.from({ length: target }, (_, k) => {
    const start = k * scale;
    const end = (k + 1) * scale;
    const weights: Array<[number, number]> = [];
    for (let index = Math.floor(start); index < Math.min(Math.ceil(end), source); index++) {
      const overlap = Math.min(index + 1, end) - Math.max(index, start);
      if (overlap > 0) {
        weights.push([index, overlap / scale]);
      }
    }
    return weights;
  });
}

/** RGBA pixels stretched to SAMPLE_SIZE x SAMPLE_SIZE (a "fill" resize) and turned grey (Rec. 709 luma) */
function greySample(data: Buffer, width: number, height: number): Buffer {
  const n = SAMPLE_SIZE;
  const columns = areaWeights(width, n);
  const rows = areaWeights(height, n);
  // horizontal pass: height x n grey values
  const narrow = new Float64Array(height * n);
  for (let y = 0; y < height; y++) {
    for (let col = 0; col < n; col++) {
      let sum = 0;
      for (const [x, weight] of columns[col]) {
        const i = (y * width + x) * 4;
        sum += weight * (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
      }
      narrow[y * n + col] = sum;
    }
  }
  const sample = Buffer.alloc(n * n);
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      let sum = 0;
      for (const [y, weight] of rows[row]) {
        sum += weight * narrow[y * n + col];
      }
      sample[row * n + col] = Math.max(0, Math.min(255, Math.round(sum)));
    }
  }
  return sample;
}

// 32x32 auto-oriented greyscale sample plus the auto-oriented dimensions (spec 2.4).
export async function computeImageSample(input: NodeJS.ReadableStream | Buffer): Promise<ImageSampleResult> {
  const buffer = await toBuffer(input);
  let stored: { width: number; height: number };
  try {
    stored = await imageDimensions(buffer);
  } catch {
    return { skipped: 'decodeError' };
  }
  if (stored.width > 0 && stored.height > 0 && stored.width * stored.height > PIXEL_LIMIT) {
    return { skipped: 'tooLarge' };
  }
  if (stored.width === 0 || stored.height === 0) {
    return { skipped: 'decodeError' };
  }
  try {
    const bitmap = await decodeImage(buffer, { profile: 'srgb', strict: false, size: DECODE_SIZE });
    try {
      const { data, width, height } = await bitmap.pixels({ steps: [], fit: 'inside' });
      if (width === 0 || height === 0) {
        return { skipped: 'decodeError' };
      }
      // the decode is auto-oriented: its aspect tells whether the orientation swapped the stored sides
      const aspect = width / height;
      const swapped = Math.abs(aspect - stored.height / stored.width) < Math.abs(aspect - stored.width / stored.height);
      return {
        width: swapped ? stored.height : stored.width,
        height: swapped ? stored.width : stored.height,
        sample: greySample(data, width, height),
      };
    } finally {
      bitmap.close();
    }
  } catch {
    return { skipped: 'decodeError' };
  }
}

// Rotates the 32x32 grey grid clockwise by the given angle (equivalent to Go's resize-after-rotate for a square box).
export function rotateSample(sample: Buffer, angle: Rotation): Buffer {
  if (angle === 0) {
    return sample;
  }
  const n = SAMPLE_SIZE;
  const out = Buffer.allocUnsafe(n * n);
  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) {
      let sr: number;
      let sc: number;
      if (angle === 90) {
        sr = n - 1 - col;
        sc = r;
      } else if (angle === 180) {
        sr = n - 1 - r;
        sc = n - 1 - col;
      } else {
        sr = col;
        sc = n - 1 - r;
      }
      out[r * n + col] = sample[sr * n + sc];
    }
  }
  return out;
}

function sampleVector(sample: Buffer): Float64Array {
  const v = new Float64Array(sample.length);
  let mean = 0;
  for (let i = 0; i < sample.length; i++) {
    v[i] = sample[i];
    mean += sample[i];
  }
  mean /= sample.length;
  let norm = 0;
  for (let i = 0; i < v.length; i++) {
    v[i] -= mean;
    norm += v[i] * v[i];
  }
  if (norm === 0) {
    return v;
  }
  norm = Math.sqrt(norm);
  for (let i = 0; i < v.length; i++) {
    v[i] /= norm;
  }
  return v;
}

function similarity(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += a[i] * b[i];
  }
  return s;
}

// Port of Go detectRotation over the 32x32 grey samples. Returns the clockwise angle turning original into edited.
export function detectRotationFromSamples(original: ImageSample, edited: ImageSample): Rotation {
  if (edited.width === 0 || edited.height === 0) {
    return 0;
  }
  const editedAspect = edited.width / edited.height;
  const editedVector = sampleVector(edited.sample);

  const candidates: Array<{ angle: Rotation; aspect: number; sample: Buffer }> = [
    { angle: 0, aspect: original.width / original.height, sample: original.sample },
    { angle: 90, aspect: original.height / original.width, sample: rotateSample(original.sample, 90) },
    { angle: 180, aspect: original.width / original.height, sample: rotateSample(original.sample, 180) },
    { angle: 270, aspect: original.height / original.width, sample: rotateSample(original.sample, 270) },
  ];

  let bestAngle: Rotation = 0;
  let bestSimilarity = -1;
  for (const candidate of candidates) {
    if (Math.abs(candidate.aspect - editedAspect) / editedAspect > ASPECT_TOLERANCE) {
      continue;
    }
    const s = similarity(sampleVector(candidate.sample), editedVector);
    if (!(s > bestSimilarity)) {
      continue;
    }

    bestAngle = candidate.angle;
    bestSimilarity = s;
  }
  return bestSimilarity < MIN_SIMILARITY ? 0 : bestAngle;
}
