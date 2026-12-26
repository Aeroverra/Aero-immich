<script lang="ts">
  import { pageFilterManager } from '#lib/managers/page-filter-manager.svelte.ts';
  import { createQuery } from '#lib/queries/client.ts';
  import { getTimeBucketsQuery } from '#lib/queries/timeline.query.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { serializePageFilter } from '#lib/utils/page-filter.ts';
  import type { getTimeBuckets } from '@immich/sdk';
  import { DatePicker, LoadingSpinner, Text } from '@immich/ui';
  import { orderBy } from 'lodash-es';
  import { DateTime } from 'luxon';
  import { t } from 'svelte-i18n';
  import FilterOption from './FilterOption.svelte';
  import { getFilterDates, getPeriod, matchPeriod, toDateCondition, type FilterDates } from './filter-dates.ts';

  type Props = {
    options: Parameters<typeof getTimeBuckets>[0];
  };

  let { options }: Props = $props();

  const dates = $derived(getFilterDates(pageFilterManager.filter));
  const period = $derived(matchPeriod(dates));
  const isInvalid = $derived(!!dates.from && !!dates.to && dates.from > dates.to);

  const query = createQuery(() =>
    getTimeBucketsQuery({
      ...options,
      filter: serializePageFilter({ ...pageFilterManager.filter, localDateTime: undefined }),
    }),
  );

  type Month = { month: number; count: number };
  type Year = { year: number; count: number; months: Month[] };

  const years = $derived.by(() => {
    const result: Year[] = [];
    const buckets = orderBy(query.data ?? [], 'timeBucket', 'desc');
    for (const { timeBucket, count } of buckets) {
      const { year, month } = DateTime.fromISO(timeBucket, { zone: 'utc' });
      let item = result.at(-1);
      if (item?.year !== year) {
        item = { year, count: 0, months: [] };
        result.push(item);
      }
      item.count += count;
      item.months.push({ month, count });
    }
    return result;
  });

  const apply = (dates: FilterDates) => void pageFilterManager.update({ localDateTime: toDateCondition(dates) });

  const togglePeriod = (year: number, month?: number) => {
    if (period?.year !== year || period.month !== month) {
      apply(getPeriod(year, month));
      return;
    }
    // leaving a month goes back to its year
    apply(month ? getPeriod(year) : {});
  };

  const getMonthName = (year: number, month: number) =>
    DateTime.fromObject({ year, month }).toLocaleString({ month: 'long' }, { locale: $locale });
</script>

<div class="flex flex-col gap-2 px-1 pb-3">
  <div>
    <Text size="tiny" color="muted" class="mb-1">{$t('start_date')}</Text>
    <DatePicker value={dates.from} onChange={(from) => apply({ ...dates, from })} />
  </div>
  <div>
    <Text size="tiny" color="muted" class="mb-1">{$t('end_date')}</Text>
    <DatePicker value={dates.to} onChange={(to) => apply({ ...dates, to })} />
  </div>
</div>
{#if isInvalid}
  <Text color="danger" size="small" class="px-1 pb-2">{$t('start_date_before_end_date')}</Text>
{/if}

{#if query.isPending}
  <div class="flex h-24 items-center justify-center"><LoadingSpinner /></div>
{:else}
  <ul>
    {#each years as { year, count, months } (year)}
      <FilterOption
        single
        option={{
          key: String(year),
          label: String(year),
          count,
          side: period?.year === year && !period.month ? 'include' : undefined,
        }}
        onInclude={() => togglePeriod(year)}
      />
      {#if period?.year === year}
        {#each months as { month, count } (month)}
          <FilterOption
            single
            option={{
              key: `${year}-${month}`,
              label: getMonthName(year, month),
              count,
              depth: 1,
              side: period.month === month ? 'include' : undefined,
            }}
            onInclude={() => togglePeriod(year, month)}
          />
        {/each}
      {/if}
    {/each}
  </ul>
{/if}
