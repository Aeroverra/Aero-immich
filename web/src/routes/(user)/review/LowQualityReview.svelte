<script lang="ts">
  import { ReviewQueue } from '#lib/constants.ts';
  import GroupTab from '#lib/elements/GroupTab.svelte';
  import { queryClient, readPreloadedQuery } from '#lib/queries/client.ts';
  import { getReviewLowQualityQuery } from '#lib/queries/review.query.ts';
  import { Route } from '#lib/route.ts';
  import { ReviewSensitivity } from '@immich/sdk';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';
  import PhotoReview from './PhotoReview.svelte';

  interface Props {
    sensitivity: ReviewSensitivity;
    onCount: (count: number) => void;
  }

  let { sensitivity, onCount }: Props = $props();

  const initial = $derived(readPreloadedQuery(getReviewLowQualityQuery({ sensitivity })));
  const options = $derived([
    { value: ReviewSensitivity.Low, label: $t('review_sensitivity_low') },
    { value: ReviewSensitivity.Medium, label: $t('review_sensitivity_medium') },
    { value: ReviewSensitivity.High, label: $t('review_sensitivity_high') },
  ]);
</script>

<PhotoReview
  {initial}
  onReload={() => queryClient.query({ ...getReviewLowQualityQuery({ sensitivity }), staleTime: 0 })}
  {onCount}
>
  {#snippet header()}
    <div class="h-8">
      <GroupTab
        label={$t('review_sensitivity')}
        filters={options.map(({ value }) => value)}
        labels={options.map(({ label }) => label)}
        selected={sensitivity}
        onSelect={(value) =>
          void goto(Route.review({ queue: ReviewQueue.Quality, sensitivity: value as ReviewSensitivity }))}
      />
    </div>
  {/snippet}
  {#snippet done()}
    <p class="text-2xl font-medium">{$t('review_low_quality_empty')}</p>
    <p class="max-w-md text-sm text-gray-600 dark:text-gray-400">{$t('review_low_quality_empty_description')}</p>
  {/snippet}
</PhotoReview>
