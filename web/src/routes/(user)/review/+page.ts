import { QueryParameter, ReviewQueue } from '#lib/constants.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getAssetDuplicatesQuery } from '#lib/queries/duplicate.query.ts';
import {
  getPersonSuggestionAnswersQuery,
  getPersonSuggestionStatisticsQuery,
  getPersonSuggestionsQuery,
} from '#lib/queries/person-suggestion.query.ts';
import {
  getReviewLowQualityQuery,
  getReviewMonthQuery,
  getReviewMonthsQuery,
  getReviewStatisticsQuery,
} from '#lib/queries/review.query.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { ReviewSensitivity } from '@immich/sdk';
import type { PageLoad } from './$types';
import { settleReview } from './review-actions.ts';

const oneOf = <T extends string>(values: Record<string, T>, value: string | null) =>
  Object.values(values).find((item) => item === value);

export const load = (async ({ url }) => {
  await authenticate(url);
  await settleReview();

  const hasPeople = authManager.preferences.people.enabled;
  const requested = oneOf(ReviewQueue, url.searchParams.get(QueryParameter.QUEUE)) ?? ReviewQueue.Months;
  const queue = requested === ReviewQueue.People && !hasPeople ? ReviewQueue.Months : requested;
  const sensitivity =
    oneOf(ReviewSensitivity, url.searchParams.get(QueryParameter.SENSITIVITY)) ?? ReviewSensitivity.Medium;
  const monthParam = url.searchParams.get(QueryParameter.MONTH) ?? '';
  const month = queue === ReviewQueue.Months && /^\d{4}-(0[1-9]|1[0-2])-01$/.test(monthParam) ? monthParam : undefined;

  const loadQueue = {
    [ReviewQueue.Months]: () => [
      queryClient.query({ ...getReviewMonthsQuery(), staleTime: 0 }),
      month ? queryClient.query({ ...getReviewMonthQuery(month), staleTime: 0 }) : undefined,
    ],
    [ReviewQueue.Quality]: () => [queryClient.query({ ...getReviewLowQualityQuery({ sensitivity }), staleTime: 0 })],
    [ReviewQueue.Duplicates]: () => [queryClient.query({ ...getAssetDuplicatesQuery(), staleTime: 0 })],
    [ReviewQueue.People]: () => [
      queryClient.query({ ...getPersonSuggestionsQuery({ size: 10 }), staleTime: 0 }),
      queryClient.query({ ...getPersonSuggestionAnswersQuery({ size: 10 }), staleTime: 0 }),
    ],
  }[queue];

  const [$t, statistics, people] = await Promise.all([
    getFormatter(),
    queryClient.query({ ...getReviewStatisticsQuery({ sensitivity }), staleTime: 0 }),
    hasPeople ? queryClient.query({ ...getPersonSuggestionStatisticsQuery({}), staleTime: 0 }) : undefined,
    ...loadQueue(),
  ]);

  return {
    queue,
    month,
    sensitivity,
    counts: {
      [ReviewQueue.Months]: statistics.total - statistics.reviewed,
      [ReviewQueue.Quality]: statistics.lowQuality,
      [ReviewQueue.Duplicates]: statistics.duplicates,
      [ReviewQueue.People]: people?.pending,
    },
    meta: {
      title: $t('review'),
    },
  };
}) satisfies PageLoad;
