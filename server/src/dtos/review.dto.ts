import { createZodDto } from '@immich/nestjs-standard-schema/zod';
import z from 'zod';
import { AssetTypeSchema, ReviewReasonSchema, ReviewSensitivity, ReviewSensitivitySchema } from 'src/enum.js';

const ReviewMonthSchema = z.iso
  .date()
  .refine((value) => value.endsWith('-01'), { error: 'month must be the first day of a month' })
  .describe('First day of the month, in the local time of the photos (e.g. 2024-05-01)');

const ReviewStatisticsSchema = z
  .object({
    sensitivity: ReviewSensitivitySchema.default(ReviewSensitivity.Medium),
  })
  .meta({ id: 'ReviewStatisticsDto' });

const ReviewLowQualitySearchSchema = z
  .object({
    sensitivity: ReviewSensitivitySchema.default(ReviewSensitivity.Medium),
    size: z.coerce.number().int().min(1).max(1000).default(500).describe('Number of photos, worst first'),
  })
  .meta({ id: 'ReviewLowQualitySearchDto' });

const ReviewMonthParamSchema = z.object({ month: ReviewMonthSchema }).meta({ id: 'ReviewMonthParamDto' });

const ReviewUpdateSchema = z
  .object({
    ids: z.array(z.uuidv4()).min(1).optional().describe('Asset IDs to update'),
    month: ReviewMonthSchema.optional(),
    isReviewed: z.boolean().describe('True when they were looked at and kept, false to review them again'),
  })
  .refine((dto) => !!dto.ids !== !!dto.month, { error: 'Either ids or month is required, not both' })
  .meta({ id: 'ReviewUpdateDto' });

const ReviewAssetSchema = z
  .object({
    id: z.uuidv4().describe('Asset ID'),
    type: AssetTypeSchema,
    originalFileName: z.string().describe('Original file name'),
    localDateTime: z
      .string()
      .meta({ format: 'date-time' })
      .describe('When it was taken, in local time as if it was UTC'),
    thumbhash: z.string().nullable().describe('Thumbhash, base64 encoded'),
    width: z.int().nullable().describe('Width in pixels'),
    height: z.int().nullable().describe('Height in pixels'),
    isFavorite: z.boolean().describe('Is favorite'),
    city: z.string().nullable().describe('City it was taken in'),
    country: z.string().nullable().describe('Country it was taken in'),
    fileSizeInByte: z.int().nullable().describe('File size in bytes'),
    stackCount: z.int().min(0).describe('Number of items in its stack, 0 when it is not in one'),
    reasons: z.array(ReviewReasonSchema).describe('Why it is in the queue, empty for a month'),
  })
  .meta({ id: 'ReviewAssetDto' });

export class ReviewStatisticsDto extends createZodDto(ReviewStatisticsSchema) {}
export class ReviewLowQualitySearchDto extends createZodDto(ReviewLowQualitySearchSchema) {}
export class ReviewMonthParamDto extends createZodDto(ReviewMonthParamSchema) {}
export class ReviewUpdateDto extends createZodDto(ReviewUpdateSchema) {}
export class ReviewAssetDto extends createZodDto(ReviewAssetSchema) {}

export class ReviewStatisticsResponseDto extends createZodDto({
  total: z.int().min(0).describe('Photos and videos in the timeline, a stack counts once'),
  reviewed: z.int().min(0).describe('How many of them were reviewed'),
  lowQuality: z.int().min(0).describe('Photos to review that look blurry or too dark'),
  duplicates: z.int().min(0).describe('Groups of duplicates'),
}) {}

export class ReviewMonthResponseDto extends createZodDto({
  month: ReviewMonthSchema,
  total: z.int().min(0).describe('Photos and videos in the month, a stack counts once'),
  reviewed: z.int().min(0).describe('How many of them were reviewed'),
}) {}

export class ReviewAssetsResponseDto extends createZodDto({
  assets: z.array(ReviewAssetSchema).describe('What is left to review'),
  total: z.int().min(0).describe('How many are left in all'),
}) {}

export class ReviewUpdateResponseDto extends createZodDto({
  ids: z.array(z.uuidv4()).describe('Assets that changed, to take the update back'),
}) {}
