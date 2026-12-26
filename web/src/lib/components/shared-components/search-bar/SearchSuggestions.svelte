<script lang="ts">
  import ImageThumbnail from '#lib/components/assets/thumbnail/ImageThumbnail.svelte';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
  import { pageFilterManager } from '#lib/managers/page-filter-manager.svelte.ts';
  import { searchManager } from '#lib/managers/search-manager.svelte.ts';
  import { getAllAlbumsQuery } from '#lib/queries/album.query.ts';
  import { createPreloadedQuery, createQuery } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { getSearchSuggestionsQuery, searchPersonQuery } from '#lib/queries/search.query.ts';
  import { getAllTagsQuery } from '#lib/queries/tag.query.ts';
  import type { SearchFilter } from '#lib/types.ts';
  import { getPeopleThumbnailUrl } from '#lib/utils.ts';
  import { pageFilterToSearchTerms, type SearchTerms } from '#lib/utils/page-filter-search.ts';
  import {
    getSuggestionFilter,
    getSuggestionRoute,
    suggestAlbums,
    suggestPeople,
    suggestPlaces,
    suggestTags,
    type SearchSuggestion,
  } from '#lib/utils/search-suggestions.ts';
  import { SearchSuggestionType } from '@immich/sdk';
  import { Icon, IconButton, Text } from '@immich/ui';
  import {
    mdiArrowTopRight,
    mdiEarth,
    mdiFileOutline,
    mdiFilterVariant,
    mdiImageAlbum,
    mdiImageSearchOutline,
    mdiKeyboardReturn,
    mdiMagnify,
    mdiMapMarker,
    mdiMicrophoneOutline,
    mdiTagOutline,
    mdiTextBoxOutline,
    mdiTextRecognition,
  } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';
  import SearchOption from './SearchOption.svelte';
  import { getDroppedFilterTitle, getSearchTypeTitle } from './search-bar-utils';

  type QueryType = SearchFilter['queryType'];

  interface Props {
    text: string;
    onActiveSelectionChange: (selectedId: string | undefined) => void;
    /** look for the text, with the terms of the page when they are given */
    onSearch: (options?: { queryType?: QueryType; terms?: SearchTerms }) => void;
    /** something was picked that is not a search */
    onPick: () => void;
  }

  let { text, onActiveSelectionChange, onSearch, onPick }: Props = $props();

  const DEBOUNCE_MS = 200;
  const rootId = $props.id();

  const configQuery = createPreloadedQuery(getUserConfigQuery);
  const { clip, ocr } = $derived(configQuery.data.machineLearning);
  const tagsEnabled = $derived(authManager.authenticated && authManager.preferences.tags.enabled);

  // people are looked up by the server, everything else comes from lists that are cached
  // svelte-ignore state_referenced_locally
  let debouncedText = $state(text);
  $effect(() => {
    const value = text;
    const timeout = setTimeout(() => (debouncedText = value), DEBOUNCE_MS);
    return () => clearTimeout(timeout);
  });

  const isCurrent = (dataUpdatedAt = 0) => dataUpdatedAt > searchManager.suggestionsChangedAt;

  const queries = {
    people: createQuery(() => ({
      ...searchPersonQuery({ name: debouncedText.trim(), withHidden: false }),
      enabled: debouncedText.trim() !== '',
      placeholderData: (people, query) => (isCurrent(query?.state.dataUpdatedAt) ? people : undefined),
    })),
    albums: createQuery(getAllAlbumsQuery),
    tags: createQuery(() => ({ ...getAllTagsQuery(), enabled: tagsEnabled })),
    countries: createQuery(() => getSearchSuggestionsQuery({ $type: SearchSuggestionType.Country })),
    cities: createQuery(() => getSearchSuggestionsQuery({ $type: SearchSuggestionType.City })),
  };

  // answers from before private mode changed may name something that is hidden now
  const read = <T,>({
    data,
    dataUpdatedAt,
    isPlaceholderData,
  }: (typeof queries)[keyof typeof queries] & { data?: T[] }) =>
    data && (isPlaceholderData || isCurrent(dataUpdatedAt)) ? (data as T[]) : [];

  const groups = $derived(
    [
      { title: $t('people'), items: suggestPeople(read(queries.people), text) },
      { title: $t('albums'), items: suggestAlbums(read(queries.albums), text) },
      { title: $t('tags'), items: tagsEnabled ? suggestTags(read(queries.tags), text) : [] },
      {
        title: $t('places'),
        items: suggestPlaces({ cities: read(queries.cities), countries: read(queries.countries) }, text),
      },
    ].filter(({ items }) => items.length > 0),
  );

  const typeIcons: Record<QueryType, string> = {
    smart: mdiImageSearchOutline,
    metadata: mdiFileOutline,
    description: mdiTextBoxOutline,
    fullPath: mdiFileOutline,
    ocr: mdiTextRecognition,
    transcript: mdiMicrophoneOutline,
  };
  const getTypeTitle = (type: QueryType) =>
    type === 'smart' ? $t('context') : type === 'ocr' ? $t('search_text_in_photos') : getSearchTypeTitle(type);

  const activeType = $derived(searchManager.filter.queryType);
  const otherTypes = $derived(
    (
      [
        ...(clip.enabled ? ['smart'] : []),
        'metadata',
        'description',
        ...(ocr.enabled ? ['ocr'] : []),
        ...(featureFlagsManager.value.videoTranscription ? ['transcript'] : []),
      ] as QueryType[]
    ).filter((type) => type !== activeType),
  );

  const pageSearch = $derived.by(() => {
    const { scope, isActive, filter } = pageFilterManager;
    // a search cannot be kept to the archive, a partner and so on
    const isSearchable = scope && ((scope.isEverything && isActive) || scope.albumId || scope.personId || scope.tagId);
    if (!isSearchable) {
      return;
    }
    return { title: scope.title, isActive, ...pageFilterToSearchTerms(filter, scope) };
  });

  const openSuggestion = (suggestion: SearchSuggestion) => {
    onPick();
    void goto(getSuggestionRoute(suggestion));
  };

  const pickSuggestion = (suggestion: SearchSuggestion) => {
    if (!pageFilterManager.isAvailable) {
      openSuggestion(suggestion);
      return;
    }
    onPick();
    void pageFilterManager.update(getSuggestionFilter(pageFilterManager.filter, suggestion));
  };

  type Option = { key: string; select: () => void; open?: () => void };
  const options = $derived<Option[]>([
    ...groups.flatMap(({ items }) =>
      items.map((item) => ({ key: item.key, select: () => pickSuggestion(item), open: () => openSuggestion(item) })),
    ),
    { key: 'search', select: () => onSearch() },
    ...(pageSearch ? [{ key: 'search-page', select: () => onSearch({ terms: pageSearch.terms }) }] : []),
    ...otherTypes.map((queryType) => ({ key: `type-${queryType}`, select: () => onSearch({ queryType }) })),
  ]);

  let selectedKey = $state<string>();
  // an option that is gone is no longer selected
  const selectedIndex = $derived(options.findIndex(({ key }) => key === selectedKey));

  const getId = (key: string) => `${rootId}-option-${options.findIndex((option) => option.key === key)}`;
  const getOptionProps = (key: string) => ({
    id: getId(key),
    selected: key === selectedKey,
    onclick: () => options.find((option) => option.key === key)?.select(),
  });

  $effect(() => {
    const id = selectedIndex === -1 ? undefined : `${rootId}-option-${selectedIndex}`;
    onActiveSelectionChange(id);
    if (id) {
      document.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: 'nearest' });
    }
  });

  export function moveSelection(increment: 1 | -1) {
    // past either end is the text itself, where Enter searches for it
    const index = selectedIndex === -1 && increment === -1 ? options.length - 1 : selectedIndex + increment;
    selectedKey = options[index]?.key;
  }

  export function clearSelection() {
    selectedKey = undefined;
  }

  export function selectActiveOption() {
    options[selectedIndex]?.select();
  }

  /** open the page of the active option, instead of filtering by it */
  export function openActiveOption() {
    const option = options[selectedIndex];
    (option?.open ?? option?.select)?.();
  }
</script>

{#each groups as { title, items } (title)}
  <div role="group" aria-label={title} class="pt-2">
    <Text size="small" color="muted" fontWeight="medium" class="px-5 py-1" aria-hidden={true}>{title}</Text>
    {#each items as item (item.key)}
      <div class="relative">
        <SearchOption {...getOptionProps(item.key)} class="pe-16">
          {#snippet leading()}
            {#if item.type === 'person'}
              <ImageThumbnail circle url={getPeopleThumbnailUrl(item.person)} altText="" widthStyle="2rem" />
            {:else}
              <span class="flex size-8 items-center justify-center rounded-full bg-primary/10 text-primary">
                {#if item.type === 'album'}
                  <Icon icon={mdiImageAlbum} size="1.1rem" aria-hidden />
                {:else if item.type === 'tag'}
                  <Icon icon={mdiTagOutline} size="1.1rem" color={item.tag.color} aria-hidden />
                {:else}
                  <Icon icon={item.type === 'city' ? mdiMapMarker : mdiEarth} size="1.1rem" aria-hidden />
                {/if}
              </span>
            {/if}
          {/snippet}
          <span class="truncate">{item.label}</span>
          {#if item.detail || item.type === 'country'}
            <span class="min-w-0 truncate text-xs text-gray-600 dark:text-gray-400">
              {item.detail ?? $t('country')}
            </span>
          {/if}
          {#snippet trailing()}
            {#if pageFilterManager.isAvailable}
              <span
                class="flex shrink-0 items-center gap-1 text-xs text-gray-600 dark:text-gray-400"
                data-testid="search-filter-hint"
              >
                <Icon icon={mdiFilterVariant} size="1rem" aria-hidden />
                {$t('filter')}
              </span>
            {/if}
          {/snippet}
        </SearchOption>
        {#if pageFilterManager.isAvailable}
          <!-- Ctrl+Enter does the same from the keyboard -->
          <div aria-hidden={true} class="absolute inset-y-0 inset-e-4 flex items-center">
            <IconButton
              shape="round"
              color="secondary"
              variant="ghost"
              size="medium"
              icon={mdiArrowTopRight}
              aria-label={$t('search_open_suggestion', { values: { name: item.label } })}
              title={$t('search_open_suggestion', { values: { name: item.label } })}
              tabindex={-1}
              onclick={() => openSuggestion(item)}
            />
          </div>
        {/if}
      </div>
    {/each}
  </div>
{/each}

<div role="group" aria-label={$t('search')} class={['pt-2', groups.length > 0 && 'mt-2 border-t']}>
  <SearchOption {...getOptionProps('search')}>
    {#snippet leading()}
      <span class="flex size-8 items-center justify-center rounded-full bg-primary text-light">
        <Icon icon={mdiMagnify} size="1.1rem" aria-hidden />
      </span>
    {/snippet}
    <span class="truncate font-medium">{$t('search_photos_for', { values: { query: text.trim() } })}</span>
    {#if activeType !== 'smart'}
      <span class="shrink-0 text-xs text-gray-600 dark:text-gray-400">{getTypeTitle(activeType)}</span>
    {/if}
    {#snippet trailing()}
      {#if selectedIndex === -1}
        <Icon
          icon={mdiKeyboardReturn}
          size="1.1rem"
          class="hidden text-gray-600 sm:block dark:text-gray-400"
          aria-hidden
        />
      {/if}
    {/snippet}
  </SearchOption>

  {#if pageSearch}
    <SearchOption {...getOptionProps('search-page')}>
      {#snippet leading()}
        <span class="flex size-8 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Icon icon={mdiFilterVariant} size="1.1rem" aria-hidden />
        </span>
      {/snippet}
      <span class="flex min-w-0 flex-col">
        <span class="truncate">{$t('search_in_page', { values: { title: pageSearch.title } })}</span>
        {#if pageSearch.isActive}
          <span class="text-xs text-gray-600 dark:text-gray-400">{$t('search_in_page_filtered')}</span>
        {/if}
        {#if pageSearch.dropped.length > 0}
          <span class="text-xs text-gray-600 dark:text-gray-400" data-testid="search-dropped-filters">
            {$t('search_in_page_dropped', {
              values: { filters: pageSearch.dropped.map((field) => getDroppedFilterTitle(field)).join(', ') },
            })}
          </span>
        {/if}
      </span>
    </SearchOption>
  {/if}

  <div class="grid sm:grid-cols-2">
    {#each otherTypes as type (type)}
      <SearchOption {...getOptionProps(`type-${type}`)} compact>
        {#snippet leading()}
          <span class="flex w-8 justify-center text-gray-600 dark:text-gray-400">
            <Icon icon={typeIcons[type]} size="1.1rem" aria-hidden />
          </span>
        {/snippet}
        <span class="shrink-0">{getTypeTitle(type)}</span>
        <span class="truncate text-gray-600 dark:text-gray-400">"{text.trim()}"</span>
      </SearchOption>
    {/each}
  </div>
</div>
