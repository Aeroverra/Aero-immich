import { beforeAll, describe, expect, it } from 'vitest';
import { computeImageSample, detectRotationFromSamples } from 'src/takeout/image-sample.js';
import { buildPpm } from 'src/takeout/test-fixtures.js';
import { ImageSample } from 'src/takeout/types.js';

const W = 400;
const H = 300;

// Port of editedrotation_test.go testImage: an asymmetric pattern so every rotation looks different.
function testImageRaw(): Buffer {
  const buf = Buffer.allocUnsafe(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 3;
      let v = Math.floor((x * 255) / W);
      if (y < Math.floor(H / 3) && x < Math.floor(W / 2)) {
        v = 255 - Math.floor(v / 4);
      }
      buf[idx] = v;
      buf[idx + 1] = Math.floor((y * 255) / H);
      buf[idx + 2] = 128;
    }
  }
  return buf;
}

const raw = testImageRaw();

interface Raw {
  data: Buffer;
  width: number;
  height: number;
}

const pattern: Raw = { data: raw, width: W, height: H };

/** clockwise, like sharp's rotate */
function rotate({ data, width, height }: Raw, angle: 90 | 180 | 270): Raw {
  const swap = angle !== 180;
  const [w, h] = swap ? [height, width] : [width, height];
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [sx, sy] =
        angle === 90 ? [y, height - 1 - x] : angle === 180 ? [width - 1 - x, height - 1 - y] : [width - 1 - y, x];
      data.copy(out, (y * w + x) * 3, (sy * width + sx) * 3, (sy * width + sx) * 3 + 3);
    }
  }
  return { data: out, width: w, height: h };
}

/** a "fill" resize, nearest neighbour */
function resize({ data, width, height }: Raw, w: number, h: number): Raw {
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.floor(((x + 0.5) * width) / w);
      const sy = Math.floor(((y + 0.5) * height) / h);
      data.copy(out, (y * w + x) * 3, (sy * width + sx) * 3, (sy * width + sx) * 3 + 3);
    }
  }
  return { data: out, width: w, height: h };
}

function extract({ data, width }: Raw, left: number, top: number, w: number, h: number): Raw {
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    data.copy(out, y * w * 3, ((top + y) * width + left) * 3, ((top + y) * width + left + w) * 3);
  }
  return { data: out, width: w, height: h };
}

function negate({ data, width, height }: Raw): Raw {
  return { data: Buffer.from(data.map((value) => 255 - value)), width, height };
}

const encode = ({ data, width, height }: Raw) => buildPpm(width, height, data);

async function sample(png: Buffer): Promise<ImageSample> {
  const result = await computeImageSample(png);
  if ('skipped' in result) {
    throw new Error(`sample skipped: ${result.skipped}`);
  }
  return result;
}

describe('detectRotationFromSamples (TestDetectRotation)', () => {
  let original: ImageSample;
  const editedPng: Record<string, Buffer> = {};

  beforeAll(async () => {
    original = await sample(encode(pattern));
    editedPng.unchanged = encode(pattern);
    editedPng.cw90 = encode(rotate(pattern, 90));
    editedPng.r180 = encode(rotate(pattern, 180));
    editedPng.cw270 = encode(rotate(pattern, 270));
    editedPng.resized = encode(resize(rotate(pattern, 90), 150, 200));
    editedPng.cropped = encode(extract(pattern, 0, 0, 250, 300));
    editedPng.inverted = encode(negate(pattern));
  });

  const cases: Array<{ name: string; key: string; want: 0 | 90 | 180 | 270 }> = [
    { name: 'unchanged', key: 'unchanged', want: 0 },
    { name: 'clockwise 90', key: 'cw90', want: 90 },
    { name: '180', key: 'r180', want: 180 },
    { name: 'clockwise 270', key: 'cw270', want: 270 },
    { name: 'rotated and resized', key: 'resized', want: 90 },
    { name: 'cropped', key: 'cropped', want: 0 },
    { name: 'color filter only', key: 'inverted', want: 0 },
  ];

  for (const c of cases) {
    it(c.name, async () => {
      const edited = await sample(editedPng[c.key]);
      expect(detectRotationFromSamples(original, edited)).toBe(c.want);
    });
  }
});
