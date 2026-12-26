<script lang="ts">
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { eventManager } from '#lib/managers/event-manager.svelte.ts';
  import { pageFilterManager, type PageFilterScope } from '#lib/managers/page-filter-manager.svelte.ts';
  import type { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
  import type { TimelineManagerOptions } from '#lib/managers/timeline-manager/types.ts';
  import { queryClient } from '#lib/queries/client.ts';
  import { getAllTagsQuery } from '#lib/queries/tag.query.ts';
  import { Route } from '#lib/route.ts';
  import { mediaQueryManager } from '#lib/stores/media-query-manager.svelte.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { PAGE_FILTER_PARAM } from '#lib/utils/page-filter.ts';
  import { Button, Icon, IconButton, Text, modalManager } from '@immich/ui';
  import { mdiChevronDown, mdiClose, mdiFilterRemoveOutline, mdiFilterVariant } from '@mdi/js';
  import { clamp, omit } from 'lodash-es';
  import { onMount, tick, untrack } from 'svelte';
  import { t } from 'svelte-i18n';
  import FilterMenu from './FilterMenu.svelte';
  import FilterModal from './FilterModal.svelte';
  import FilterSearch from './FilterSearch.svelte';
  import { filterMenus, getIds, type FilterMenuItem, type FilterMenuName } from './filter-menus.ts';
  import { FilterNames } from './filter-names.svelte.ts';
  import { getFilterSummary } from './filter-summary.ts';

  type Props = {
    timelineManager: TimelineManager;
    /** the timeline without the filter */
    options: TimelineManagerOptions;
    scope: PageFilterScope;
    /** while photos are selected the filter stays as it is, so nothing selected goes out of sight */
    disabled?: boolean;
  };

  let { timelineManager, options, scope, disabled = false }: Props = $props();

  const PANEL_WIDTH = 336;

  const names = new FilterNames();
  let openMenu = $state<FilterMenuName>();
  let isSearchOpen = $state(false);
  let panelLeft = $state(0);
  let bar = $state<HTMLElement>();
  let panel = $state<HTMLElement>();

  const filter = $derived(pageFilterManager.filter);
  const facetOptions = $derived(
    omit(options, ['deferInit', 'assetFilter', 'timelineAlbumId', 'key', 'slug', 'filter', 'order', 'orderBy']),
  );

  const menus = $derived(
    filterMenus.filter(({ name }) => {
      switch (name) {
        case 'tags': {
          return authManager.preferences.tags.enabled;
        }
        case 'rating': {
          return authManager.preferences.ratings.enabled;
        }
        case 'favorites': {
          return options.isFavorite === undefined;
        }
        case 'albums': {
          return !scope.albumId;
        }
        default: {
          return true;
        }
      }
    }),
  );
  const getSummary = (menu: FilterMenuItem) =>
    getFilterSummary(menu.name, filter, { $t, locale: $locale, getName: (field, id) => names.get(field, id) });
  const chips = $derived(
    menus.map((menu) => ({ menu, summary: getSummary(menu) })).filter(({ summary }) => summary !== undefined),
  );
  const current = $derived(menus.find(({ name }) => name === openMenu));

  $effect(() => void names.load(filter));
  $effect(() => {
    const registered = scope;
    return untrack(() => pageFilterManager.register(registered));
  });

  const close = () => (openMenu = undefined);

  const toggleMenu = async (name: FilterMenuName, button: HTMLElement) => {
    if (openMenu === name) {
      close();
      return;
    }
    const { left, width } = bar!.getBoundingClientRect();
    panelLeft = clamp(button.getBoundingClientRect().left - left, 0, Math.max(0, width - PANEL_WIDTH));
    openMenu = name;
    await tick();
    panel?.focus({ preventScroll: true });
  };

  const openSheet = (menu?: FilterMenuName) =>
    modalManager.show(FilterModal, {
      menus,
      options: facetOptions,
      scope,
      names,
      timelineManager,
      getSummary,
      menu,
    });

  const clearMenu = (menu: FilterMenuItem) => {
    close();
    void pageFilterManager.update(Object.fromEntries(menu.fields.map((field) => [field, undefined])));
  };

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as Element;
    // the calendar of the date menu is outside of the panel
    if (openMenu && !bar?.contains(target) && !target.closest('[data-popover-content]')) {
      close();
    }
  };

  const onKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !openMenu) {
      return;
    }
    event.stopPropagation();
    bar?.querySelector<HTMLElement>(`[data-filter-menu="${CSS.escape(openMenu)}"]`)?.focus();
    close();
  };

  // hidden tags do not exist while private mode is off, so they cannot stay in the filter
  onMount(() =>
    eventManager.on({
      PrivateModeChange: async (enabled) => {
        const { include, exclude } = getIds(pageFilterManager.filter, 'tagIds');
        if (enabled || include.length + exclude.length === 0) {
          return;
        }
        const tags = await queryClient.query({ ...getAllTagsQuery(), staleTime: 0 }).catch(() => []);
        const isHidden = (id: string) => tags.every((tag) => tag.id !== id);
        if ([...include, ...exclude].some((id) => isHidden(id))) {
          await pageFilterManager.update({ tagIds: undefined });
        }
      },
    }),
  );
</script>

<svelte:window onpointerdown={onPointerDown} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={bar}
  class="relative z-2 flex h-11 items-center gap-2 {disabled ? 'opacity-50' : ''}"
  inert={disabled}
  onkeydown={onKeydown}
  data-testid="filter-bar"
>
  <!-- these pages have no search bar of their own -->
  {#if scope.albumId || scope.personId}
    <FilterSearch {scope} bind:isOpen={isSearchOpen} />
  {/if}
  {#if mediaQueryManager.maxMd && isSearchOpen}
    <!-- the search field takes the whole row -->
  {:else if mediaQueryManager.maxMd}
    <Button
      size="small"
      shape="round"
      variant="outline"
      color={pageFilterManager.isActive ? 'primary' : 'secondary'}
      class="shrink-0 bg-transparent"
      leadingIcon={mdiFilterVariant}
      onclick={() => openSheet()}
    >
      {$t('filters')}
    </Button>
    <div class="flex min-w-0 flex-1 scrollbar-hidden items-center gap-2 overflow-x-auto">
      {#each chips as { menu, summary } (menu.name)}
        <span
          class="flex h-9 shrink-0 items-center rounded-full bg-primary/10 text-sm text-primary"
          data-testid="filter-chip"
        >
          <button type="button" class="h-full max-w-48 truncate ps-3" onclick={() => openSheet(menu.name)}>
            {summary}
          </button>
          <button
            type="button"
            class="flex h-full items-center ps-2 pe-3"
            aria-label={$t('page_filter_clear_menu', { values: { name: $t(menu.title) } })}
            onclick={() => clearMenu(menu)}
          >
            <Icon icon={mdiClose} size="16" />
          </button>
        </span>
      {/each}
    </div>
  {:else}
    <div class="flex min-w-0 scrollbar-hidden items-center gap-1.5 overflow-x-auto">
      {#each menus as menu (menu.name)}
        {const summary = $derived(getSummary(menu))}
        <span
          class="flex h-8 shrink-0 items-center rounded-full border text-sm transition-colors {summary
            ? 'border-transparent bg-primary/10 text-primary'
            : openMenu === menu.name
              ? 'border-primary'
              : 'border-gray-300 hover:bg-subtle dark:border-gray-600'}"
          data-testid={summary ? 'filter-chip' : undefined}
        >
          <button
            type="button"
            class="flex h-full items-center gap-1.5 rounded-full ps-2.5 {summary ? 'pe-1' : 'pe-2'}"
            aria-haspopup="dialog"
            aria-expanded={openMenu === menu.name}
            data-filter-menu={menu.name}
            title={$t(menu.title)}
            onclick={(event) => toggleMenu(menu.name, event.currentTarget)}
          >
            <Icon icon={menu.icon} size="16" />
            <span class="max-w-56 truncate">{summary ?? $t(menu.title)}</span>
            {#if !summary}
              <Icon icon={mdiChevronDown} size="16" class="opacity-60" />
            {/if}
          </button>
          {#if summary}
            <button
              type="button"
              class="flex h-full items-center rounded-full ps-0.5 pe-2 hover:text-danger"
              aria-label={$t('page_filter_clear_menu', { values: { name: $t(menu.title) } })}
              title={$t('page_filter_clear_menu', { values: { name: $t(menu.title) } })}
              onclick={() => clearMenu(menu)}
            >
              <Icon icon={mdiClose} size="16" />
            </button>
          {/if}
        </span>
      {/each}
    </div>
  {/if}

  {#if pageFilterManager.isActive && !(mediaQueryManager.maxMd && isSearchOpen)}
    <IconButton
      size="small"
      shape="round"
      variant="ghost"
      color="secondary"
      class="shrink-0"
      icon={mdiFilterRemoveOutline}
      aria-label={$t('clear_all')}
      title={$t('clear_all')}
      onclick={() => (close(), void pageFilterManager.clear())}
    />
    {#if !mediaQueryManager.maxMd}
      <div class="ms-auto flex shrink-0 items-center gap-2 pe-2">
        <Text size="small" color="muted" data-testid="filter-count">
          {#if timelineManager.isInitialized}
            {$t('items_count', { values: { count: timelineManager.assetCount } })}
          {/if}
        </Text>
        {#if !scope.isEverything}
          <Button
            size="tiny"
            shape="round"
            variant="ghost"
            href="{Route.photos()}?{new URLSearchParams({ [PAGE_FILTER_PARAM]: pageFilterManager.value! })}"
          >
            {$t('page_filter_show_everywhere')}
          </Button>
        {/if}
      </div>
    {/if}
  {/if}

  {#if current && !mediaQueryManager.maxMd}
    <div
      bind:this={panel}
      role="dialog"
      aria-label={$t(current.title)}
      tabindex="-1"
      class="absolute top-full z-3 max-h-[min(32rem,70vh)] immich-scrollbar overflow-y-auto rounded-2xl border border-gray-200 bg-light p-3 shadow-xl outline-none dark:border-gray-700 dark:bg-subtle"
      style:left="{panelLeft}px"
      style:width="{PANEL_WIDTH}px"
      data-testid="filter-panel"
    >
      {#key current.name}
        <FilterMenu menu={current} options={facetOptions} {scope} {names} />
      {/key}
    </div>
  {/if}
</div>
