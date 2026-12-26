import { Injectable } from '@nestjs/common';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  ReviewAssetDto,
  ReviewAssetsResponseDto,
  ReviewLowQualitySearchDto,
  ReviewMonthResponseDto,
  ReviewStatisticsDto,
  ReviewStatisticsResponseDto,
  ReviewUpdateDto,
  ReviewUpdateResponseDto,
} from 'src/dtos/review.dto.js';
import { Permission, type ReviewReason } from 'src/enum.js';
import type { ReviewRepository } from 'src/repositories/review.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { toPrivateScope } from 'src/utils/access.js';
import { asDateTimeString } from 'src/utils/date.js';
import { getReviewReasons, getReviewThresholds } from 'src/utils/review.js';

type ReviewAsset = Awaited<ReturnType<ReviewRepository['getMonthAssets']>>[number];

const mapReviewAsset = (asset: ReviewAsset, reasons: ReviewReason[]): ReviewAssetDto => ({
  id: asset.id,
  type: asset.type,
  originalFileName: asset.originalFileName,
  localDateTime: asDateTimeString(asset.localDateTime),
  thumbhash: asset.thumbhash?.toString('base64') ?? null,
  width: asset.width,
  height: asset.height,
  isFavorite: asset.isFavorite,
  city: asset.city,
  country: asset.country,
  fileSizeInByte: asset.fileSizeInByte,
  stackCount: asset.stackCount ?? 0,
  reasons,
});

@Injectable()
export class ReviewService extends BaseService {
  async getStatistics(auth: AuthDto, { sensitivity }: ReviewStatisticsDto): Promise<ReviewStatisticsResponseDto> {
    const scope = toPrivateScope(auth);
    const [months, lowQuality, duplicates] = await Promise.all([
      this.reviewRepository.getMonths(scope),
      this.reviewRepository.getLowQualityCount(scope, getReviewThresholds(sensitivity)),
      this.reviewRepository.getDuplicateCount(scope),
    ]);

    let total = 0;
    let reviewed = 0;
    for (const month of months) {
      total += month.total;
      reviewed += month.reviewed;
    }

    return { total, reviewed, lowQuality, duplicates };
  }

  getMonths(auth: AuthDto): Promise<ReviewMonthResponseDto[]> {
    return this.reviewRepository.getMonths(toPrivateScope(auth));
  }

  async getMonth(auth: AuthDto, month: string): Promise<ReviewAssetsResponseDto> {
    const assets = await this.reviewRepository.getMonthAssets(toPrivateScope(auth), month);
    return { assets: assets.map((asset) => mapReviewAsset(asset, [])), total: assets.length };
  }

  async getLowQuality(
    auth: AuthDto,
    { sensitivity, size }: ReviewLowQualitySearchDto,
  ): Promise<ReviewAssetsResponseDto> {
    const scope = toPrivateScope(auth);
    const thresholds = getReviewThresholds(sensitivity);
    const [assets, total] = await Promise.all([
      this.reviewRepository.getLowQualityAssets(scope, thresholds, size),
      this.reviewRepository.getLowQualityCount(scope, thresholds),
    ]);
    return { assets: assets.map((asset) => mapReviewAsset(asset, getReviewReasons(asset, thresholds))), total };
  }

  async update(auth: AuthDto, dto: ReviewUpdateDto): Promise<ReviewUpdateResponseDto> {
    let ids: string[];
    if (dto.month) {
      // only what the caller can see right now, so private photos are not marked behind their back
      ids = await this.reviewRepository.getMonthAssetIds(toPrivateScope(auth), dto.month, {
        isReviewed: !dto.isReviewed,
      });
    } else {
      ids = dto.ids ?? [];
      await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids });
    }

    return {
      ids: dto.isReviewed
        ? await this.reviewRepository.markReviewed(ids)
        : await this.reviewRepository.unmarkReviewed(ids),
    };
  }
}
