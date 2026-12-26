import { describe, expect, it } from 'vitest';
import { ReviewReason, ReviewSensitivity } from 'src/enum.js';
import { getReviewReasons, getReviewThresholds } from 'src/utils/review.js';

describe('getReviewThresholds', () => {
  it('should find more photos the higher the sensitivity', () => {
    const [low, medium, high] = [ReviewSensitivity.Low, ReviewSensitivity.Medium, ReviewSensitivity.High].map(
      (sensitivity) => getReviewThresholds(sensitivity),
    );

    expect(low.sharpness).toBeLessThan(medium.sharpness);
    expect(medium.sharpness).toBeLessThan(high.sharpness);
    expect(low.brightness).toBeLessThan(medium.brightness);
    expect(medium.brightness).toBeLessThan(high.brightness);
  });
});

describe('getReviewReasons', () => {
  const thresholds = { sharpness: 60, brightness: 0.1 };

  it.each([
    { name: 'a sharp and bright photo', quality: { sharpness: 500, brightness: 0.5 }, reasons: [] },
    { name: 'a photo right at the thresholds', quality: { sharpness: 60, brightness: 0.1 }, reasons: [] },
    { name: 'a blurry photo', quality: { sharpness: 59, brightness: 0.5 }, reasons: [ReviewReason.Blurry] },
    { name: 'a dark photo', quality: { sharpness: 500, brightness: 0.05 }, reasons: [ReviewReason.Dark] },
    {
      name: 'a blurry and dark photo',
      quality: { sharpness: 5, brightness: 0.05 },
      reasons: [ReviewReason.Blurry, ReviewReason.Dark],
    },
  ])('should give the reasons for $name', ({ quality, reasons }) => {
    expect(getReviewReasons(quality, thresholds)).toEqual(reasons);
  });
});
