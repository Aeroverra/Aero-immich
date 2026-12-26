import { QueryKeys } from '#lib/queries/query-keys.ts';
import { getTimeBucket, getTimeBuckets, getTimelineFacets } from '@immich/sdk';
import { queryOptions } from '@tanstack/svelte-query';

type TimeBucketsParams = Parameters<typeof getTimeBuckets>[0];
type TimelineFacetsParams = Parameters<typeof getTimelineFacets>[0];
type TimeBucketParams = Parameters<typeof getTimeBucket>[0];

export const getTimeBucketsQuery = (params: TimeBucketsParams) =>
  queryOptions({
    queryKey: QueryKeys.timeBuckets(params),
    queryFn: ({ signal }) => getTimeBuckets(params, { signal }),
    staleTime: 0,
    gcTime: 0,
  });

export const getTimeBucketQuery = (params: TimeBucketParams) =>
  queryOptions({
    queryKey: QueryKeys.timeBucket(params),
    queryFn: ({ signal }) => getTimeBucket(params, { signal }),
    staleTime: 0,
    gcTime: 0,
  });

export const getTimelineFacetsQuery = (params: TimelineFacetsParams) =>
  queryOptions({
    queryKey: QueryKeys.timelineFacets(params),
    queryFn: ({ signal }) => getTimelineFacets(params, { signal }),
    // counted when a menu is opened, the photos can have changed since
    staleTime: 0,
    gcTime: 60_000,
  });
