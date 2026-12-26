import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'vitest';
import { AssetType, ReviewReason, ReviewSensitivity } from 'src/enum.js';
import { ReviewService } from 'src/services/review.service.js';
import { getReviewThresholds } from 'src/utils/review.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { newUuid } from 'test/small.factory.js';
import { newTestService, type ServiceMocks } from 'test/utils.js';

const month = '2024-05-01';

const newReviewAsset = () => ({
  id: newUuid(),
  type: AssetType.Image,
  originalFileName: 'IMG_0001.jpg',
  localDateTime: new Date('2024-05-04T10:00:00.000Z'),
  thumbhash: Buffer.from('thumbhash'),
  width: 4000,
  height: 3000,
  isFavorite: false,
  city: 'Valencia',
  country: 'Spain',
  fileSizeInByte: 1234,
  stackCount: 0,
});

describe(ReviewService.name, () => {
  let sut: ReviewService;
  let mocks: ServiceMocks;

  const auth = AuthFactory.create();
  const scope = { privateMode: false, userId: auth.user.id };

  beforeEach(() => {
    ({ sut, mocks } = newTestService(ReviewService));
  });

  describe('getStatistics', () => {
    it('should add up the months and count the other queues', async () => {
      mocks.review.getMonths.mockResolvedValue([
        { month: '2024-06-01', total: 10, reviewed: 4 },
        { month, total: 5, reviewed: 5 },
      ]);
      mocks.review.getLowQualityCount.mockResolvedValue(3);
      mocks.review.getDuplicateCount.mockResolvedValue(2);

      await expect(sut.getStatistics(auth, { sensitivity: ReviewSensitivity.High })).resolves.toEqual({
        total: 15,
        reviewed: 9,
        lowQuality: 3,
        duplicates: 2,
      });
      expect(mocks.review.getLowQualityCount).toHaveBeenCalledWith(scope, getReviewThresholds(ReviewSensitivity.High));
    });

    it('should work for an empty library', async () => {
      mocks.review.getMonths.mockResolvedValue([]);
      mocks.review.getLowQualityCount.mockResolvedValue(0);
      mocks.review.getDuplicateCount.mockResolvedValue(0);

      await expect(sut.getStatistics(auth, { sensitivity: ReviewSensitivity.Medium })).resolves.toEqual({
        total: 0,
        reviewed: 0,
        lowQuality: 0,
        duplicates: 0,
      });
    });
  });

  describe('getMonth', () => {
    it('should map the assets', async () => {
      const asset = newReviewAsset();
      mocks.review.getMonthAssets.mockResolvedValue([asset, { ...asset, thumbhash: null, stackCount: null }]);

      const { assets, total } = await sut.getMonth(auth, month);

      expect(mocks.review.getMonthAssets).toHaveBeenCalledWith(scope, month);
      expect(total).toBe(2);
      expect(assets[0]).toEqual({
        ...asset,
        localDateTime: '2024-05-04T10:00:00.000Z',
        thumbhash: Buffer.from('thumbhash').toString('base64'),
        reasons: [],
      });
      expect(assets[1]).toMatchObject({ thumbhash: null, stackCount: 0 });
    });
  });

  describe('getLowQuality', () => {
    it('should say why each photo is there, and how many there are in all', async () => {
      mocks.review.getLowQualityAssets.mockResolvedValue([{ ...newReviewAsset(), sharpness: 10, brightness: 0.5 }]);
      mocks.review.getLowQualityCount.mockResolvedValue(70);

      const { assets, total } = await sut.getLowQuality(auth, { sensitivity: ReviewSensitivity.Medium, size: 1 });

      expect(mocks.review.getLowQualityAssets).toHaveBeenCalledWith(
        scope,
        getReviewThresholds(ReviewSensitivity.Medium),
        1,
      );
      expect(total).toBe(70);
      expect(assets[0].reasons).toEqual([ReviewReason.Blurry]);
      expect(assets[0]).not.toHaveProperty('sharpness');
    });
  });

  describe('update', () => {
    it('should require access to the assets', async () => {
      await expect(sut.update(auth, { ids: [newUuid()], isReviewed: true })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.review.markReviewed).not.toHaveBeenCalled();
    });

    it('should mark assets as reviewed', async () => {
      const [id, reviewedId] = [newUuid(), newUuid()];
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([id, reviewedId]));
      mocks.review.markReviewed.mockResolvedValue([id]);

      await expect(sut.update(auth, { ids: [id, reviewedId], isReviewed: true })).resolves.toEqual({ ids: [id] });
      expect(mocks.review.markReviewed).toHaveBeenCalledWith([id, reviewedId]);
      expect(mocks.review.unmarkReviewed).not.toHaveBeenCalled();
    });

    it('should mark assets as not reviewed', async () => {
      const id = newUuid();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([id]));
      mocks.review.unmarkReviewed.mockResolvedValue([id]);

      await expect(sut.update(auth, { ids: [id], isReviewed: false })).resolves.toEqual({ ids: [id] });
      expect(mocks.review.unmarkReviewed).toHaveBeenCalledWith([id]);
      expect(mocks.review.markReviewed).not.toHaveBeenCalled();
    });

    it('should mark what is left of a month', async () => {
      const id = newUuid();
      mocks.review.getMonthAssetIds.mockResolvedValue([id]);
      mocks.review.markReviewed.mockResolvedValue([id]);

      await expect(sut.update(auth, { month, isReviewed: true })).resolves.toEqual({ ids: [id] });
      expect(mocks.review.getMonthAssetIds).toHaveBeenCalledWith(scope, month, { isReviewed: false });
      expect(mocks.review.markReviewed).toHaveBeenCalledWith([id]);
    });
  });
});
