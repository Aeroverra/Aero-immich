<script lang="ts">
  import { ReviewQueue } from '#lib/constants.ts';
  import { queryClient, readPreloadedQuery } from '#lib/queries/client.ts';
  import { getReviewMonthQuery, getReviewMonthsQuery } from '#lib/queries/review.query.ts';
  import { Route } from '#lib/route.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { Button } from '@immich/ui';
  import { mdiArrowLeft, mdiArrowRight } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import PhotoReview from './PhotoReview.svelte';
  import { formatMonth } from './review-format.ts';

  interface Props {
    month: string;
    /** how many more photos are left than when it was opened, negative once some are decided */
    onChange: (change: number) => void;
  }

  let { month, onChange }: Props = $props();

  const initial = $derived(readPreloadedQuery(getReviewMonthQuery(month)));
  const months = $derived(readPreloadedQuery(getReviewMonthsQuery()));
  const name = $derived(formatMonth(month, $locale));

  // the next older month with something left, or the newest one after the last
  const next = $derived.by(() => {
    const open = months.filter((item) => item.month !== month && item.reviewed < item.total);
    return open.find((item) => item.month < month) ?? open[0];
  });
</script>

<PhotoReview
  {initial}
  {month}
  onReload={() => queryClient.query({ ...getReviewMonthQuery(month), staleTime: 0 })}
  onCount={(count) => onChange(count - initial.total)}
>
  {#snippet header()}
    <Button
      href={Route.review({ queue: ReviewQueue.Months })}
      size="small"
      variant="ghost"
      color="secondary"
      leadingIcon={mdiArrowLeft}
      data-testid="review-all-months"
    >
      {name}
    </Button>
  {/snippet}
  {#snippet done()}
    <p class="text-2xl font-medium">{$t('review_month_done', { values: { month: name } })}</p>
  {/snippet}
  {#snippet more()}
    <Button href={Route.review({ queue: ReviewQueue.Months })} variant="outline" color="secondary">
      {$t('review_all_months')}
    </Button>
    {#if next}
      <Button
        href={Route.review({ queue: ReviewQueue.Months, month: next.month })}
        trailingIcon={mdiArrowRight}
        data-testid="review-next-month"
      >
        {$t('review_continue_month', { values: { month: formatMonth(next.month, $locale) } })}
      </Button>
    {/if}
  {/snippet}
</PhotoReview>
