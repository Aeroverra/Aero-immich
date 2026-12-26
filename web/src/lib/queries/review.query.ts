import { asMutation } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import {
  getReviewLowQuality,
  getReviewMonth,
  getReviewMonths,
  getReviewStatistics,
  updateReviewAssets,
} from '@immich/sdk';
import { queryOptions } from '@tanstack/svelte-query';

type GetReviewStatisticsParams = Parameters<typeof getReviewStatistics>[0];
type GetReviewLowQualityParams = Parameters<typeof getReviewLowQuality>[0];

export const getReviewStatisticsQuery = (params: GetReviewStatisticsParams) =>
  queryOptions({
    queryKey: QueryKeys.reviewStatistics(params),
    queryFn: ({ signal }) => getReviewStatistics(params, { signal }),
  });

export const getReviewMonthsQuery = () =>
  queryOptions({
    queryKey: QueryKeys.reviewMonths(),
    queryFn: ({ signal }) => getReviewMonths({ signal }),
  });

export const getReviewMonthQuery = (month: string) =>
  queryOptions({
    queryKey: QueryKeys.reviewMonth({ month }),
    queryFn: ({ signal }) => getReviewMonth({ month }, { signal }),
  });

export const getReviewLowQualityQuery = (params: GetReviewLowQualityParams) =>
  queryOptions({
    queryKey: QueryKeys.reviewLowQuality(params),
    queryFn: ({ signal }) => getReviewLowQuality(params, { signal }),
  });

export const updateReviewAssetsMutation = () => asMutation(updateReviewAssets);
