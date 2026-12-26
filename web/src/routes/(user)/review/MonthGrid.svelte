<script lang="ts">
  import { ReviewQueue } from '#lib/constants.ts';
  import { readPreloadedQuery } from '#lib/queries/client.ts';
  import { getReviewMonthsQuery } from '#lib/queries/review.query.ts';
  import { Route } from '#lib/route.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import type { ReviewMonthResponseDto } from '@immich/sdk';
  import { Button, Icon } from '@immich/ui';
  import { mdiArrowRight, mdiCheck, mdiCheckAll, mdiImageOutline } from '@mdi/js';
  import { groupBy, orderBy, sumBy } from 'lodash-es';
  import { t } from 'svelte-i18n';
  import { formatMonth, monthName } from './review-format.ts';

  const months = readPreloadedQuery(getReviewMonthsQuery());
  const total = sumBy(months, 'total');
  const reviewed = sumBy(months, 'reviewed');
  const next = months.find((month) => month.reviewed < month.total);

  // newest year first, January to December in it, so that a month is always in the same place
  const years = orderBy(
    Object.entries(groupBy(months, ({ month }) => month.slice(0, 4))),
    ([year]) => year,
    'desc',
  ).map(([year, items]) => {
    const byMonth = new Map(items.map((item) => [item.month, item]));
    const cells = Array.from({ length: 12 }, (_, index) => {
      const month = `${year}-${String(index + 1).padStart(2, '0')}-01`;
      return { month, item: byMonth.get(month) };
    });
    return { year, cells };
  });

  const progress = ({ reviewed, total }: { reviewed: number; total: number }) =>
    $t('review_progress', {
      values: { reviewed: reviewed.toLocaleString($locale), total: total.toLocaleString($locale) },
    });
</script>

{#snippet cell(item: ReviewMonthResponseDto)}
  {@const isDone = item.reviewed >= item.total}
  <a
    href={Route.review({ queue: ReviewQueue.Months, month: item.month })}
    title="{formatMonth(item.month, $locale)}: {progress(item)}"
    class="relative flex h-14 flex-col items-center justify-center overflow-hidden rounded-xl text-sm hover:ring-2 hover:ring-primary focus-visible:ring-2 focus-visible:ring-primary
      {isDone ? 'bg-primary/15 text-primary' : 'bg-gray-100 dark:bg-gray-800'}"
    data-testid="review-month"
    data-month={item.month}
    data-done={isDone}
  >
    <span class="font-medium">{monthName(item.month, $locale)}</span>
    {#if isDone}
      <Icon icon={mdiCheck} size="16" aria-hidden="true" />
    {:else}
      <span class="text-xs text-gray-600 tabular-nums dark:text-gray-400">
        {(item.total - item.reviewed).toLocaleString($locale)}
      </span>
      {#if item.reviewed > 0}
        <span class="absolute bottom-0 left-0 h-1 bg-primary" style:width="{(item.reviewed / item.total) * 100}%"
        ></span>
      {/if}
    {/if}
  </a>
{/snippet}

{#if months.length === 0}
  <div class="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center" data-testid="review-empty">
    <Icon icon={mdiImageOutline} size="3.5em" />
    <p class="text-2xl font-medium">{$t('review_no_photos')}</p>
  </div>
{:else}
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-5 px-1 pb-8">
    <div
      class="flex flex-col items-center gap-3 rounded-3xl border border-gray-200 p-4 text-center dark:border-gray-700"
    >
      <div class="h-2 w-full max-w-md overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
        <div class="h-full bg-primary" style:width="{(reviewed / total) * 100}%"></div>
      </div>
      <p class="text-sm" data-testid="review-progress">{progress({ reviewed, total })}</p>
      {#if next}
        <Button
          href={Route.review({ queue: ReviewQueue.Months, month: next.month })}
          trailingIcon={mdiArrowRight}
          data-testid="review-continue"
        >
          {$t('review_continue_month', { values: { month: formatMonth(next.month, $locale) } })}
        </Button>
      {:else}
        <p class="flex items-center gap-2 font-medium text-primary">
          <Icon icon={mdiCheckAll} size="20" aria-hidden="true" />
          {$t('review_all_months_done')}
        </p>
      {/if}
      <p class="text-sm text-gray-600 dark:text-gray-400">{$t('review_nothing_preselected')}</p>
    </div>

    {#each years as { year, cells } (year)}
      <section>
        <h2 class="mb-2 text-sm font-medium">{year}</h2>
        <div class="grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-12">
          {#each cells as { month, item } (month)}
            {#if item}
              {@render cell(item)}
            {:else}
              <div
                class="flex h-14 items-center justify-center rounded-xl text-sm text-gray-400 dark:text-gray-600"
                aria-hidden="true"
              >
                {monthName(month, $locale)}
              </div>
            {/if}
          {/each}
        </div>
      </section>
    {/each}
  </div>
{/if}
