<script lang="ts">
  import { pageFilterManager, type PageFilterScope } from '#lib/managers/page-filter-manager.svelte.ts';
  import { createQuery } from '#lib/queries/client.ts';
  import { getTimelineFacetsQuery } from '#lib/queries/timeline.query.ts';
  import { getPeopleThumbnailUrl } from '#lib/utils.ts';
  import { getCameraName } from '#lib/utils/camera-utils.ts';
  import { serializePageFilter } from '#lib/utils/page-filter.ts';
  import {
    AssetTypeEnum,
    TimelineFacet,
    type PersonResponseDto,
    type TimelineFacetResponseDto,
    type getTimeBuckets,
  } from '@immich/sdk';
  import { Button, Input, LoadingSpinner, Text } from '@immich/ui';
  import { sumBy } from 'lodash-es';
  import { t } from 'svelte-i18n';
  import { SvelteMap } from 'svelte/reactivity';
  import FilterDateMenu from './FilterDateMenu.svelte';
  import FilterOption from './FilterOption.svelte';
  import {
    getFacetFilter,
    getIds,
    getMatchMode,
    getTexts,
    searchOptions,
    setMatchMode,
    toggleId,
    togglePresence,
    toggleText,
    type FilterMenuItem,
    type FilterMenuName,
    type FilterOptionItem,
    type FilterSide,
    type IdField,
    type TextField,
  } from './filter-menus.ts';
  import type { FilterNames } from './filter-names.svelte.ts';

  type Props = {
    menu: FilterMenuItem;
    options: Parameters<typeof getTimeBuckets>[0];
    scope: PageFilterScope;
    names: FilterNames;
  };

  let { menu, options, scope, names }: Props = $props();

  /** more options than this are easier to find by typing */
  const SEARCH_THRESHOLD = 8;

  const facets: Partial<Record<FilterMenuName, TimelineFacet>> = {
    people: TimelineFacet.Person,
    tags: TimelineFacet.Tag,
    type: TimelineFacet.Type,
    places: TimelineFacet.City,
    camera: TimelineFacet.Camera,
    rating: TimelineFacet.Rating,
    favorites: TimelineFacet.Favorite,
  };

  let search = $state('');

  const filter = $derived(pageFilterManager.filter);
  const facet = $derived(facets[menu.name]);
  const facetParams = $derived({ ...options, filter: serializePageFilter(getFacetFilter(filter, menu)) });
  const query = createQuery(() => ({
    ...getTimelineFacetsQuery({ ...facetParams, facet: facet ?? TimelineFacet.Type }),
    enabled: !!facet,
    // keep the list in place while it counts again
    placeholderData: (previous: TimelineFacetResponseDto[] | undefined) => previous,
  }));
  const lensQuery = createQuery(() => ({
    ...getTimelineFacetsQuery({ ...facetParams, facet: TimelineFacet.Lens }),
    enabled: menu.name === 'camera',
    placeholderData: (previous: TimelineFacetResponseDto[] | undefined) => previous,
  }));

  const values = $derived(query.data ?? []);
  const countOf = (value: string | null) => values.find((item) => item.value === value)?.count ?? 0;

  $effect(() => {
    if (menu.name === 'people') {
      names.add(values);
    }
  });

  type Row = FilterOptionItem & {
    thumbnailUrl?: string;
    onInclude: () => void;
    onExclude?: () => void;
  };

  const set = (next: typeof filter) => void pageFilterManager.set(next);
  const sideOf = (lists: Record<FilterSide, string[]>, value: string): FilterSide | undefined =>
    lists.include.includes(value) ? 'include' : lists.exclude.includes(value) ? 'exclude' : undefined;

  const idRows = (field: IdField, ownId: string | undefined): Row[] => {
    const lists = getIds(filter, field);
    const items = values
      .filter(({ id }) => id && id !== ownId)
      .map(({ id, value, count }) => ({ id: id!, value, count }));
    // what is picked stays in the list, also when nothing of it is left
    for (const id of [...lists.include, ...lists.exclude]) {
      if (items.every((item) => item.id !== id) && !query.isPending) {
        items.unshift({ id, value: names.get(field, id) ?? $t('unknown'), count: 0 });
      }
    }
    return items.map(({ id, value, count }) => ({
      key: id,
      label: field === 'tagIds' ? (value ?? '').replaceAll('/', ' › ') : (value ?? ''),
      count,
      side: sideOf(lists, id),
      thumbnailUrl: field === 'personIds' ? getPeopleThumbnailUrl({ id } as PersonResponseDto) : undefined,
      onInclude: () => set(toggleId(filter, field, id, 'include')),
      onExclude: () => set(toggleId(filter, field, id, 'exclude')),
    }));
  };

  const textRow = (field: TextField, value: string, row: Partial<Row>): Row => ({
    key: `${field}-${value}`,
    label: value,
    side: sideOf(getTexts(filter, field), value),
    onInclude: () => set(toggleText(filter, field, value, 'include')),
    onExclude: () => set(toggleText(filter, field, value, 'exclude')),
    ...row,
  });

  const textRows = (field: TextField, items: TimelineFacetResponseDto[], isPending: boolean): Row[] => {
    const { include, exclude } = getTexts(filter, field);
    const missing = [...include, ...exclude].filter((value) => items.every((item) => item.value !== value));
    return [
      ...(isPending ? [] : missing.map((value) => textRow(field, value, { count: 0 }))),
      ...items.map(({ value, parent, count }) =>
        textRow(field, value!, { count, label: field === 'model' ? getCameraName(parent, value) : value! }),
      ),
    ];
  };

  const placeRows = (): Row[] => {
    const countries = new SvelteMap<string, TimelineFacetResponseDto[]>();
    for (const item of values) {
      const country = item.parent ?? '';
      countries.set(country, [...(countries.get(country) ?? []), item]);
    }
    for (const country of [...getTexts(filter, 'country').include, ...getTexts(filter, 'country').exclude]) {
      if (!countries.has(country) && !query.isPending) {
        countries.set(country, []);
      }
    }
    const cities = textRows('city', values, query.isPending);
    const rows: Row[] = cities.filter(({ label }) => values.every(({ value }) => value !== label));
    for (const [country, items] of countries) {
      if (country) {
        rows.push(textRow('country', country, { count: sumBy(items, 'count') }));
      }
      for (const { value, count } of items) {
        rows.push(
          textRow('city', value!, {
            key: `city-${country}-${value}`,
            count,
            depth: country ? 1 : 0,
            // found by the name of the country too
            description: search && country ? country : undefined,
          }),
        );
      }
    }
    return rows;
  };

  /** options of which one at a time applies, picking it again clears it */
  const choice = (
    key: string,
    label: string,
    isActive: boolean,
    changes: Partial<typeof filter>,
    count?: number,
  ): Row => ({
    key,
    label,
    count,
    side: isActive ? 'include' : undefined,
    onInclude: () => {
      const cleared = Object.fromEntries(Object.keys(changes).map((field) => [field, undefined]));
      void pageFilterManager.update(isActive ? cleared : changes);
    },
  });

  const ratingRows = (): Row[] => {
    const rows = [5, 4, 3, 2, 1].map((stars) => {
      const count = sumBy(
        values.filter(({ value }) => Number(value ?? 0) >= stars),
        'count',
      );
      return choice(
        String(stars),
        $t('page_filter_rating_at_least', { values: { count: stars } }),
        filter.rating?.gte === stars,
        { rating: { gte: stars } },
        count,
      );
    });
    const unrated = $t('rating_count', { values: { count: 0 } });
    return [...rows, choice('none', unrated, filter.rating?.eq === null, { rating: { eq: null } }, countOf(null))];
  };

  const rows = $derived.by((): Row[] => {
    switch (menu.name) {
      case 'people': {
        return idRows('personIds', scope.personId);
      }
      case 'tags': {
        return idRows('tagIds', scope.tagId);
      }
      case 'places': {
        return placeRows();
      }
      case 'camera': {
        return textRows('model', values, query.isPending);
      }
      case 'type': {
        return (
          [
            [AssetTypeEnum.Image, 'photos'],
            [AssetTypeEnum.Video, 'videos'],
          ] as const
        ).map(([type, title]) =>
          choice(type, $t(title), filter.type?.eq === type, { type: { eq: type } }, countOf(type)),
        );
      }
      case 'favorites': {
        return [true, false].map((value) =>
          choice(
            String(value),
            $t(value ? 'favorites' : 'page_filter_not_favorites'),
            filter.isFavorite?.eq === value,
            { isFavorite: { eq: value } },
            countOf(String(value)),
          ),
        );
      }
      case 'rating': {
        return ratingRows();
      }
      case 'albums': {
        return [true, false].map((value) =>
          choice(
            String(value),
            $t(value ? 'page_filter_in_album' : 'not_in_any_album'),
            filter.hasAlbums?.eq === value,
            {
              hasAlbums: { eq: value },
            },
          ),
        );
      }
      default: {
        return [];
      }
    }
  });

  const isSingle = $derived(rows.every(({ onExclude }) => !onExclude));
  const lensRows = $derived(
    menu.name === 'camera' ? textRows('lensModel', lensQuery.data ?? [], lensQuery.isPending) : [],
  );
  const visibleRows = $derived(search ? searchOptions(rows, search) : rows);
  const visibleLensRows = $derived(search ? searchOptions(lensRows, search) : lensRows);

  const idField = $derived(
    menu.name === 'people' ? ('personIds' as const) : menu.name === 'tags' ? ('tagIds' as const) : undefined,
  );
  const presence = $derived(menu.name === 'people' ? filter.hasPeople?.eq : filter.hasTags?.eq);
</script>

{#snippet list(items: Row[])}
  <ul role={isSingle ? 'radiogroup' : undefined}>
    {#each items as row (row.key)}
      <FilterOption
        option={row}
        thumbnailUrl={row.thumbnailUrl}
        single={isSingle}
        onInclude={row.onInclude}
        onExclude={row.onExclude}
      />
    {/each}
  </ul>
{/snippet}

{#if menu.name === 'date'}
  <FilterDateMenu {options} />
{:else if facet && query.isPending}
  <div class="flex h-24 items-center justify-center"><LoadingSpinner /></div>
{:else}
  {#if rows.length + lensRows.length > SEARCH_THRESHOLD}
    <Input size="small" bind:value={search} placeholder={$t('search')} aria-label={$t('search')} class="mb-2" />
  {/if}

  {#if idField}
    <div class="flex flex-wrap gap-1 pb-2">
      {#if getIds(filter, idField).include.length > 1}
        {#each ['any', 'all'] as const as mode (mode)}
          <Button
            size="tiny"
            shape="round"
            variant={getMatchMode(filter, idField) === mode ? 'filled' : 'outline'}
            color={getMatchMode(filter, idField) === mode ? 'primary' : 'secondary'}
            aria-pressed={getMatchMode(filter, idField) === mode}
            onclick={() => set(setMatchMode(filter, idField, mode))}
          >
            {$t(mode === 'any' ? 'page_filter_match_any' : 'page_filter_match_all')}
          </Button>
        {/each}
      {/if}
      {#if !(idField === 'personIds' && scope.personId) && !(idField === 'tagIds' && scope.tagId)}
        {#each [true, false] as value (value)}
          <Button
            size="tiny"
            shape="round"
            variant={presence === value ? 'filled' : 'outline'}
            color={presence === value ? 'primary' : 'secondary'}
            aria-pressed={presence === value}
            onclick={() => set(togglePresence(filter, idField, value))}
          >
            {idField === 'personIds'
              ? $t(value ? 'search_filter_with_people' : 'search_filter_no_people')
              : $t(value ? 'page_filter_with_tags' : 'untagged')}
          </Button>
        {/each}
      {/if}
    </div>
  {/if}

  {@render list(visibleRows)}
  {#if visibleLensRows.length > 0}
    <Text size="tiny" color="muted" class="px-2 pt-3 pb-1">{$t('page_filter_lens')}</Text>
    {@render list(visibleLensRows)}
  {/if}
  {#if visibleRows.length + visibleLensRows.length === 0}
    <Text size="small" color="muted" class="px-2 py-3">{$t('page_filter_no_options')}</Text>
  {/if}
{/if}
