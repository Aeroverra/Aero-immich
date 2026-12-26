import { ReviewReason, ReviewSensitivity } from 'src/enum.js';

export type ReviewThresholds = {
  /** photos below this variance of the Laplacian (see asset_quality) look blurry */
  sharpness: number;
  /** photos below this mean brightness, 0 to 1, look too dark */
  brightness: number;
};

const thresholds: Record<ReviewSensitivity, ReviewThresholds> = {
  [ReviewSensitivity.Low]: { sharpness: 25, brightness: 0.05 },
  [ReviewSensitivity.Medium]: { sharpness: 60, brightness: 0.09 },
  [ReviewSensitivity.High]: { sharpness: 150, brightness: 0.15 },
};

export const getReviewThresholds = (sensitivity: ReviewSensitivity) => thresholds[sensitivity];

export const getReviewReasons = (
  quality: { sharpness: number; brightness: number },
  { sharpness, brightness }: ReviewThresholds,
): ReviewReason[] => {
  const reasons: ReviewReason[] = [];
  if (quality.sharpness < sharpness) {
    reasons.push(ReviewReason.Blurry);
  }
  if (quality.brightness < brightness) {
    reasons.push(ReviewReason.Dark);
  }
  return reasons;
};
