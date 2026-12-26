<script lang="ts">
  import ActionMenuItem from '#lib/components/ActionMenuItem.svelte';
  import OnEvents from '#lib/components/OnEvents.svelte';
  import ControlAppBar from '#lib/components/shared-components/ControlAppBar.svelte';
  import ButtonContextMenu from '#lib/components/shared-components/context-menu/ButtonContextMenu.svelte';
  import GalleryViewer from '#lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import SearchBar from '#lib/components/shared-components/search-bar/SearchBar.svelte';
  import { formatVideoLength } from '#lib/components/shared-components/search-bar/search-bar-utils.ts';
  import AssetSelectControlBar from '#lib/components/timeline/AssetSelectControlBar.svelte';
  import ViewSwitcherButton from '#lib/components/timeline/ViewSwitcherButton.svelte';
  import DeleteAssetsAction from '#lib/components/timeline/actions/DeleteAssetsAction.svelte';
  import DownloadAction from '#lib/components/timeline/actions/DownloadAction.svelte';
  import SetVisibilityAction from '#lib/components/timeline/actions/SetVisibilityAction.svelte';
  import { QueryParameter } from '#lib/constants.ts';
  import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
  import { searchManager } from '#lib/managers/search-manager.svelte.ts';
  import type { TimelineAsset, Viewport } from '#lib/managers/timeline-manager/types.ts';
  import { videoSearchMatchManager } from '#lib/managers/video-search-match-manager.svelte.ts';
  import { getAlbumInfoQuery } from '#lib/queries/album.query.ts';
  import { createInfiniteQuery, createPreloadedQuery, queryClient } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { getPersonQuery } from '#lib/queries/person.query.ts';
  import { searchAssetsQuery, searchSmartQuery, updateSearchResults } from '#lib/queries/search.query.ts';
  import { getTagByIdQuery } from '#lib/queries/tag.query.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetBulkActions } from '#lib/services/asset.service.ts';
  import { lang, locale } from '#lib/stores/preferences.store.ts';
  import { withoutShownStacks } from '#lib/utils/asset-utils.ts';
  import { parseUtcDate } from '#lib/utils/date-time.ts';
  import { isAlbumsRoute, isPeopleRoute } from '#lib/utils/navigation.ts';
  import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
  import {
    AssetVisibility,
    type AssetBulkUpdateDto,
    type AssetResponseDto,
    type MetadataSearchDto,
    type SmartSearchDto,
  } from '@immich/sdk';
  import { ActionButton, CommandPaletteDefaultProvider, Icon, IconButton, LoadingSpinner } from '@immich/ui';
  import { mdiArrowLeft, mdiClose, mdiDotsVertical, mdiImageOffOutline, mdiSelectAll } from '@mdi/js';
  import { DateTime } from 'luxon';
  import { onMount, tick, untrack } from 'svelte';
  import { t } from 'svelte-i18n';
  import { afterNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';

  const query = createPreloadedQuery(getUserConfigQuery);
  const config = $derived(query.data);

  const viewport: Viewport = $state({ width: 0, height: 0 });
  let searchResultsElement: HTMLElement | undefined = $state();

  // The GalleryViewer pushes it's own history state, which causes weird
  // behavior for history.back(). To prevent that we store the previous page
  // manually and navigate back to that.
  let previousRoute = $state<string>(Route.explore());

  let scrollY = $state(0);
  let scrollYHistory = 0;

  type SearchTerms = MetadataSearchDto & Pick<SmartSearchDto, 'query' | 'queryAssetId'>;
  let searchQuery = $derived(page.url.searchParams.get(QueryParameter.QUERY));
  let terms = $derived<SearchTerms>(searchQuery ? JSON.parse(searchQuery) : {});
  let searchTermKeys = $derived(getObjectKeys(terms));

  const isSmartSearch = $derived(('query' in terms || 'queryAssetId' in terms) && config.machineLearning.clip.enabled);
  const searchDto = $derived({
    withExif: true,
    visibility: AssetVisibility.Timeline,
    ...terms,
    // the server rejects an explicit private filter while the mode is off, the effect below drops it from the URL
    isPrivate: privateModeManager.enabled ? terms.isPrivate : undefined,
  });
  const searchOptions = $derived(
    isSmartSearch ? searchSmartQuery({ ...searchDto, language: $lang }) : searchAssetsQuery(searchDto),
  );
  const resultsQuery = createInfiniteQuery(() => searchOptions);
  // a stack found twice (both files of a Video Boost pair) shows once, like in the timeline, also across pages
  const searchResultAssets = $derived(
    withoutShownStacks(resultsQuery.data?.pages.flatMap(({ assets }) => assets.items) ?? []),
  );

  // where smart search (a sampled frame) or a spoken words search (a line of speech) matched inside the videos of the
  // loaded pages, so the player can jump to that moment; a new search (or leaving the page) forgets the matches of the
  // previous one
  const matchedFrames = $derived(resultsQuery.data?.pages.flatMap(({ assets }) => assets.matchedFrames ?? []) ?? []);
  const matchedTranscripts = $derived(
    resultsQuery.data?.pages.flatMap(({ assets }) => assets.matchedTranscripts ?? []) ?? [],
  );
  $effect(() => {
    const frames = matchedFrames;
    const transcripts = matchedTranscripts;
    untrack(() => {
      videoSearchMatchManager.add(frames);
      videoSearchMatchManager.addSpeech(transcripts);
    });
    return () => videoSearchMatchManager.clear();
  });

  const loadNextPage = () => {
    if (resultsQuery.hasNextPage && !resultsQuery.isFetchingNextPage) {
      void resultsQuery.fetchNextPage();
    }
  };

  const reloadResults = () => void queryClient.resetQueries({ queryKey: searchOptions.queryKey });

  const replaceResult = (updated: AssetResponseDto) =>
    updateSearchResults(searchOptions.queryKey, (assets) =>
      assets.map((asset) => (asset.id === updated.id ? updated : asset)),
    );

  const onAssetsUpdate = ({ ids, isFavorite, isPrivate }: AssetBulkUpdateDto) => {
    // private assets are only visible while the mode is on, so marking with the mode off hides them
    if (isPrivate && !privateModeManager.enabled) {
      removeResults(ids);
      return;
    }

    if (isFavorite === undefined && isPrivate === undefined) {
      return;
    }

    const updatedIds = new Set(ids);
    updateSearchResults(searchOptions.queryKey, (assets) =>
      assets.map((asset) =>
        updatedIds.has(asset.id)
          ? { ...asset, isFavorite: isFavorite ?? asset.isFavorite, isPrivate: isPrivate ?? asset.isPrivate }
          : asset,
      ),
    );
  };

  const removeResults = (assetIds: string[]) => {
    const ids = new Set(assetIds);
    updateSearchResults(searchOptions.queryKey, (assets) => assets.filter(({ id }) => !ids.has(id)));
  };

  $effect(() => {
    if (scrollY) {
      scrollYHistory = scrollY;
    }
  });

  afterNavigate(({ from, shallow, type }) => {
    if (shallow && type === 'goto') return;

    // Prevent setting previousRoute to the current page.
    if (from?.url && from.route.id !== page.route.id) {
      previousRoute = from.url.href;
    }
    const route = from?.route?.id;

    if (isPeopleRoute(route)) {
      previousRoute = Route.photos();
    }

    if (isAlbumsRoute(route)) {
      previousRoute = Route.explore();
    }

    tick()
      .then(() => {
        window.scrollTo(0, scrollYHistory);
      })
      .catch(() => {
        // do nothing
      });
  });

  const handleSetVisibility = (assetIds: string[]) => {
    assetMultiSelectManager.clear();
    removeResults(assetIds);
  };

  // an explicit private filter is rejected by the server while the mode is off (and would leak the choice through
  // the URL), so drop it, also when the mode turns off while it is set
  $effect(() => {
    if (!privateModeManager.enabled && terms.isPrivate !== undefined) {
      untrack(() => removeFilter('isPrivate'));
    }
  });

  const handleSelectAll = () => {
    assetMultiSelectManager.selectAssets(searchResultAssets.map((asset) => toTimelineAsset(asset)));
  };

  function getHumanReadableDate(dateString: string) {
    const date = parseUtcDate(dateString).startOf('day');
    return date.toLocaleString(
      {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      },
      { locale: $locale },
    );
  }

  // upload bounds are real moments, sent as the edges of the picked local days
  function getHumanReadableLocalDate(dateString: string) {
    return DateTime.fromISO(dateString).toLocal().toLocaleString(DateTime.DATE_FULL, { locale: $locale });
  }

  function getHumanReadableSearchKey(key: keyof SearchTerms): string {
    const keyMap: Partial<Record<keyof SearchTerms, string>> = {
      takenAfter: $t('start_date'),
      takenBefore: $t('end_date'),
      uploadedAfter: $t('search_uploaded_after'),
      uploadedBefore: $t('search_uploaded_before'),
      albumIds: $t('albums'),
      excludeAlbumIds: $t('search_exclude_albums'),
      visibility: $t('in_archive'),
      isFavorite: $t('favorite'),
      isNotInAlbum: $t('not_in_any_album'),
      type: $t('media_type'),
      query: $t('context'),
      city: $t('city'),
      country: $t('country'),
      state: $t('state'),
      make: $t('camera_brand'),
      model: $t('camera_model'),
      lensModel: $t('lens_model'),
      personIds: $t('people'),
      excludePersonIds: $t('search_exclude_people'),
      tagIds: $t('tags'),
      excludeTagIds: $t('search_exclude_tags'),
      minDuration: $t('search_videos_at_least'),
      maxDuration: $t('search_videos_at_most'),
      originalFileName: $t('file_name_text'),
      originalPath: $t('full_path_or_folder'),
      description: $t('description'),
      queryAssetId: $t('query_asset_id'),
      ocr: $t('ocr'),
      transcript: $t('spoken_words'),
      isPrivate: $t('search_private_filter'),
    };
    return keyMap[key] || key;
  }

  // these filters are one side or the other, their label says which
  function getFaceFilterLabel(key: keyof SearchTerms, value: unknown) {
    const sides: Partial<Record<keyof SearchTerms, [string, string]>> = {
      onlyPersonIds: [$t('search_filter_only_people'), $t('search_filter_with_others')],
      isFavorite: [$t('favorite'), $t('search_not_favorites')],
      hasPeople: [$t('search_filter_with_people'), $t('search_filter_no_people')],
      hasNamedFaces: [$t('search_filter_with_named_people'), $t('search_filter_no_named_people')],
      hasUnnamedFaces: [$t('search_filter_with_unnamed_faces'), $t('search_filter_no_unnamed_faces')],
    };
    const labels = sides[key];
    return labels && typeof value === 'boolean' ? labels[value ? 0 : 1] : undefined;
  }

  async function getPersonName(personIds: string[]) {
    const personNames = await Promise.all(
      personIds.map(async (personId) => {
        const person = await queryClient.query(getPersonQuery(personId));

        if (person.name === '') {
          return $t('no_name');
        }

        return person.name;
      }),
    );

    return personNames.join(', ');
  }

  async function getTagNames(tagIds: string[] | null) {
    if (tagIds === null) {
      return $t('untagged');
    }
    const tagNames = await Promise.all(
      tagIds.map(async (tagId) => {
        const tag = await queryClient.query(getTagByIdQuery(tagId));

        return tag.value;
      }),
    );

    return tagNames.join(', ');
  }

  async function getAlbumNames(albumIds: string[]) {
    const albums = await Promise.all(albumIds.map((id) => queryClient.query(getAlbumInfoQuery(id))));
    return albums.map((album) => album.albumName).join(', ');
  }

  const onAlbumAddAssets = ({ assetIds, albumIds }: { assetIds: string[]; albumIds: string[] }) => {
    assetMultiSelectManager.clear();

    if (terms.isNotInAlbum || albumIds.some((albumId) => terms.excludeAlbumIds?.includes(albumId))) {
      removeResults(assetIds);
    }
  };

  const onAssetsArchive = (assetIds: string[]) => {
    if (!terms.visibility || terms.visibility === AssetVisibility.Timeline) {
      removeResults(assetIds);
    }
  };

  // TODO: add back in opposite case
  const onAssetsUnarchive = (assets: TimelineAsset[]) => {
    if (terms.visibility === AssetVisibility.Archive) {
      removeResults(assets.map(({ id }) => id));
    }
  };

  function getObjectKeys<T extends object>(obj: T): (keyof T)[] {
    return Object.keys(obj) as (keyof T)[];
  }

  function removeFilter(key: keyof SearchTerms) {
    delete terms[key];
    // only these people means nothing without people
    if (key === 'personIds') {
      delete terms.onlyPersonIds;
    }
    assetMultiSelectManager.clear();
    void goto(Route.search(terms));
    searchManager.setQuery(terms);
  }

  onMount(() => searchManager.setQuery(terms));
</script>

<svelte:window bind:scrollY />
<OnEvents {onAlbumAddAssets} {onAssetsArchive} {onAssetsUnarchive} {onAssetsUpdate} />

{#if searchTermKeys.length > 0}
  <section id="search-chips" class="mx-auto mt-24 w-full max-w-7xl px-4 sm:px-8 lg:px-12">
    <div class="flex w-full flex-wrap place-content-center place-items-center gap-2.5 sm:gap-3">
      {#each searchTermKeys as searchKey (searchKey)}
        {const value = $derived(terms[searchKey])}
        {const faceLabel = $derived(getFaceFilterLabel(searchKey, value))}
        <div
          class="inline-flex max-w-full items-center rounded-full bg-primary/10 py-1 ps-1 pe-1 text-xs text-primary ring-1 ring-primary/15 transition-shadow hover:ring-primary/25 dark:bg-immich-dark-primary/15 dark:text-immich-dark-primary dark:ring-immich-dark-primary/20 dark:hover:ring-immich-dark-primary/30"
        >
          <span
            class="shrink-0 rounded-full bg-primary px-3 py-1.5 font-medium text-light dark:bg-immich-dark-primary dark:text-immich-dark-gray"
          >
            {faceLabel ?? getHumanReadableSearchKey(searchKey as keyof SearchTerms)}
          </span>

          {#if (value !== true && !faceLabel) || searchKey === 'isPrivate'}
            <span class="max-w-[min(36rem,55vw)] min-w-0 truncate px-3 py-1.5 text-immich-fg dark:text-immich-dark-fg">
              {#if searchKey === 'isPrivate'}
                {value ? $t('search_private_only') : $t('search_private_exclude')}
              {:else if (searchKey === 'takenAfter' || searchKey === 'takenBefore') && typeof value === 'string'}
                {getHumanReadableDate(value)}
              {:else if (searchKey === 'uploadedAfter' || searchKey === 'uploadedBefore') && typeof value === 'string'}
                {getHumanReadableLocalDate(value)}
              {:else if (searchKey === 'albumIds' || searchKey === 'excludeAlbumIds') && Array.isArray(value)}
                {#await getAlbumNames(value) then albumNames}
                  {albumNames}
                {/await}
              {:else if (searchKey === 'personIds' || searchKey === 'excludePersonIds') && Array.isArray(value)}
                {#await getPersonName(value) then personName}
                  {personName}
                {/await}
              {:else if (searchKey === 'tagIds' || searchKey === 'excludeTagIds') && (Array.isArray(value) || value === null)}
                {#await getTagNames(value) then tagNames}
                  {tagNames}
                {/await}
              {:else if (searchKey === 'minDuration' || searchKey === 'maxDuration') && typeof value === 'number'}
                {formatVideoLength(value)}
              {:else if searchKey === 'rating'}
                {$t('rating_count', { values: { count: value ?? 0 } })}
              {:else if value === null || value === ''}
                {$t('unknown')}
              {:else}
                {value}
              {/if}
            </span>
          {/if}

          <button
            type="button"
            class="ms-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-primary outline-offset-2 outline-immich-primary transition-colors hover:bg-primary/15 focus-visible:outline-2 dark:text-immich-dark-primary dark:outline-immich-dark-primary dark:hover:bg-immich-dark-primary/20"
            aria-label={$t('remove_filter')}
            title={$t('remove_filter')}
            onclick={() => removeFilter(searchKey)}
          >
            <Icon icon={mdiClose} size="14" />
          </button>
        </div>
      {/each}
    </div>
  </section>
{/if}

<section
  class={['m-4 mb-12 max-h-screen bg-immich-bg dark:bg-immich-dark-bg', searchTermKeys.length === 0 && 'mt-24']}
  bind:clientHeight={viewport.height}
  bind:clientWidth={viewport.width}
  bind:this={searchResultsElement}
>
  <section id="search-content">
    {#if searchResultAssets.length > 0}
      <GalleryViewer
        assets={searchResultAssets}
        assetInteraction={assetMultiSelectManager}
        onEndReached={loadNextPage}
        showArchiveIcon={true}
        {viewport}
        onReload={reloadResults}
        onAssetChange={replaceResult}
        onAssetRemove={(id) => removeResults([id])}
        slidingWindowOffset={searchResultsElement.offsetTop}
      />
    {:else if !resultsQuery.isLoading}
      <div class="flex min-h-[calc(66vh-11rem)] w-full place-content-center items-center dark:text-white">
        <div class="flex flex-col content-center items-center text-center">
          <Icon icon={mdiImageOffOutline} size="3.5em" />
          <p class="mt-5 text-3xl font-medium">{$t('no_results')}</p>
          <p class="text-base font-normal">{$t('no_results_description')}</p>
        </div>
      </div>
    {/if}

    {#if resultsQuery.isLoading || resultsQuery.isFetchingNextPage}
      <div class="flex items-center justify-center py-16">
        <LoadingSpinner size="giant" />
      </div>
    {/if}
  </section>

  <section>
    {#if assetMultiSelectManager.selectionActive}
      <div class="fixed inset-s-0 top-0 z-2 w-full">
        <AssetSelectControlBar>
          {const Actions = $derived(getAssetBulkActions($t))}
          <CommandPaletteDefaultProvider name={$t('assets')} actions={Object.values(Actions)} />

          <ActionButton action={Actions.CreateSharedLink} />
          <IconButton
            shape="round"
            color="secondary"
            variant="ghost"
            aria-label={$t('select_all')}
            icon={mdiSelectAll}
            onclick={handleSelectAll}
          />
          <ActionButton action={Actions.AddToAlbum} />
          {#if assetMultiSelectManager.isAllUserOwned}
            <ActionButton action={Actions.Favorite} />
            <ActionButton action={Actions.Unfavorite} />

            <ActionButton action={Actions.MarkPrivate} />
            <ActionButton action={Actions.UnmarkPrivate} />

            <ButtonContextMenu icon={mdiDotsVertical} title={$t('menu')}>
              <ActionMenuItem action={Actions.AddToAlbum} />
              <DownloadAction menuItem />
              <ActionMenuItem action={Actions.ChangeDate} />
              <ActionMenuItem action={Actions.ChangeDescription} />
              <ActionMenuItem action={Actions.ChangeLocation} />
              <ActionMenuItem action={Actions.Archive} />
              <ActionMenuItem action={Actions.Unarchive} />
              <SetVisibilityAction menuItem onVisibilitySet={handleSetVisibility} />
              <ActionMenuItem action={Actions.Tag} />
              <ActionMenuItem action={Actions.AddPeople} />

              <DeleteAssetsAction menuItem onAssetDelete={removeResults} onUndoDelete={reloadResults} />

              <hr />
              <ActionMenuItem action={Actions.RegenerateThumbnailJob} />
              <ActionMenuItem action={Actions.RefreshMetadataJob} />
              <ActionMenuItem action={Actions.TranscodeVideoJob} />
              <ActionMenuItem action={Actions.TranscribeVideoJob} />
            </ButtonContextMenu>
          {:else}
            <DownloadAction />
          {/if}
        </AssetSelectControlBar>
      </div>
    {:else}
      <div class="fixed inset-s-0 top-0 z-2 w-full">
        <ControlAppBar onClose={() => goto(previousRoute)} backIcon={mdiArrowLeft}>
          <div class="mx-auto w-full max-w-2xl pe-2">
            <SearchBar grayTheme={false} />
          </div>
          {#snippet trailing()}
            <ViewSwitcherButton />
          {/snippet}
        </ControlAppBar>
      </div>
    {/if}
  </section>
</section>
