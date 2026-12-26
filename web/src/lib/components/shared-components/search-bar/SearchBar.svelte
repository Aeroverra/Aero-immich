<script lang="ts">
  import { focusOutside } from '#lib/actions/focus-outside.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { searchManager } from '#lib/managers/search-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { searchStore } from '#lib/stores/search.svelte.ts';
  import type { SearchFilter } from '#lib/types.ts';
  import { handlePromiseError } from '#lib/utils.ts';
  import { getSearchTextTerm, type SearchTerms } from '#lib/utils/page-filter-search.ts';
  import { IconButton, commandPaletteManager, modalManager, shortcuts } from '@immich/ui';
  import { mdiClose, mdiMagnify } from '@mdi/js';
  import { onDestroy, tick } from 'svelte';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';
  import SearchFilters from './SearchFilters.svelte';
  import { getSearchTypePlaceholder, isPopoverContent } from './search-bar-utils';

  type Props = {
    grayTheme: boolean;
    /** a search was started, or a suggestion was picked */
    onDone?: () => void;
  };

  let { grayTheme, onDone }: Props = $props();

  let showClearIcon = $derived(searchManager.filter.query.length > 0);
  let placeholder = $derived(
    searchStore.isSearchEnabled ? getSearchTypePlaceholder(searchManager.filter.queryType) : $t('search_your_photos'),
  );

  let input = $state<HTMLInputElement>();
  let searchFilters = $state<ReturnType<typeof SearchFilters>>();
  let showSuggestions = $state(false);
  let selectedId: string | undefined = $state();

  const listboxId = $props.id();

  onDestroy(() => {
    searchStore.isSearchEnabled = false;
  });

  // the command palette listens for this key on the page as well, so it is taken before it gets there
  const onSlash = (event: KeyboardEvent) => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
      return;
    }
    const target = event.target;
    const isTyping =
      target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'));
    if (isTyping || !input?.checkVisibility() || assetViewerManager.isViewing || modalManager.isOpen()) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    focus();
  };

  export function focus() {
    input?.focus();
    input?.select();
  }

  const finish = () => {
    closeDropdown();
    searchStore.isSearchEnabled = false;
    onDone?.();
  };

  const handleSearch = async () => {
    finish();
    await searchManager.submit();
  };

  const onSearch = ({ queryType, terms }: { queryType?: SearchFilter['queryType']; terms?: SearchTerms } = {}) => {
    const text = searchManager.filter.query;
    if (text.trim()) {
      saveSearchTerm(text);
    }
    if (terms) {
      finish();
      handlePromiseError(goto(Route.search({ ...terms, ...getSearchTextTerm(searchManager.filter.queryType, text) })));
      return;
    }
    if (queryType) {
      // for this search only, the preferred type is set with the filters
      searchManager.filter.queryType = queryType;
    }
    handlePromiseError(handleSearch());
  };

  const onPick = () => {
    searchManager.filter.query = '';
    finish();
    input?.blur();
  };

  const clearSearchTerm = (searchTerm: string) => {
    input?.focus();
    searchStore.savedSearchTerms = searchStore.savedSearchTerms.filter((item) => item !== searchTerm);
  };

  const saveSearchTerm = (saveValue: string) => {
    const filteredSearchTerms = searchStore.savedSearchTerms.filter(
      (item) => item.toLowerCase() !== saveValue.toLowerCase(),
    );
    searchStore.savedSearchTerms = [saveValue, ...filteredSearchTerms];

    if (searchStore.savedSearchTerms.length > 5) {
      searchStore.savedSearchTerms = searchStore.savedSearchTerms.slice(0, 5);
    }
  };

  const clearAllSearchTerms = () => {
    input?.focus();
    searchStore.savedSearchTerms = [];
  };

  const onFocusIn = () => {
    searchStore.isSearchEnabled = true;
  };

  const onFocusOut = (event: FocusEvent) => {
    if (isPopoverContent(event)) {
      return;
    }

    searchStore.isSearchEnabled = false;
  };

  const onDropdownFocusOut = (event: FocusEvent) => {
    if (isPopoverContent(event)) {
      return;
    }

    closeDropdown();
  };

  const onHistoryTermClick = async (searchTerm: string) => {
    searchManager.filter.query = searchTerm;
    await handleSearch();
  };

  const onSubmit = () => {
    handlePromiseError(handleSearch());
    saveSearchTerm(searchManager.filter.query);
  };

  const onClear = () => {
    searchManager.filter.query = '';
    input?.focus();
  };

  const onEscape = () => {
    closeDropdown();
  };

  const onArrow = async (direction: 1 | -1) => {
    openDropdown();
    await tick();
    searchFilters?.moveSelection(direction);
  };

  const onEnter = (event: KeyboardEvent) => {
    if (!selectedId) {
      return;
    }

    event.preventDefault();
    searchFilters?.selectActiveOption();
  };

  const onOpenOption = (event: KeyboardEvent) => {
    if (!selectedId) {
      return;
    }

    event.preventDefault();
    searchFilters?.openActiveOption();
  };

  const onInput = () => {
    openDropdown();
    searchFilters?.clearSelection();
  };

  const openPalette = () => {
    closeDropdown();
    commandPaletteManager.open(searchManager.filter.query || undefined);
  };

  const openDropdown = () => {
    showSuggestions = true;
  };

  const closeDropdown = () => {
    showSuggestions = false;
    searchFilters?.clearSelection();
  };

  const onsubmit = (event: Event) => {
    event.preventDefault();
    onSubmit();
  };
</script>

<svelte:window onkeydowncapture={onSlash} />

<div class="relative z-auto w-full" {@attach focusOutside({ onFocusOut })} tabindex="-1">
  <form
    draggable="false"
    autocomplete="off"
    class="text-sm select-text"
    action={Route.search()}
    onreset={() => (searchManager.filter.query = '')}
    {onsubmit}
    onfocusin={onFocusIn}
    role="search"
  >
    <div {@attach focusOutside({ onFocusOut: onDropdownFocusOut })} tabindex="-1">
      <label for="main-search-bar" class="sr-only">{$t('search_your_photos')}</label>
      <input
        type="text"
        name="q"
        id="main-search-bar"
        class="w-full border-b py-4 ps-14 text-immich-fg/75 transition-all max-md:py-2 dark:text-immich-dark-fg
        {showClearIcon ? 'pe-22.5' : 'pe-14'}
        {grayTheme || showSuggestions ? 'dark:bg-immich-dark-gray' : 'dark:bg-immich-dark-bg'}
        {showSuggestions ? 'rounded-t-3xl shadow-[0_8px_20px_rgba(0,0,0,0.12)]' : 'rounded-3xl bg-gray-200'}
        {searchStore.isSearchEnabled ? 'border-light-200 bg-white dark:border-dark-600' : 'border-transparent'}"
        {placeholder}
        required
        pattern="^(?!m:$).*$"
        bind:value={searchManager.filter.query}
        bind:this={input}
        onfocus={openDropdown}
        onclick={openDropdown}
        oninput={onInput}
        role="combobox"
        aria-controls={showSuggestions ? listboxId : undefined}
        aria-activedescendant={selectedId}
        aria-expanded={showSuggestions}
        aria-autocomplete="list"
        {@attach shortcuts([
          { shortcut: { key: 'Escape' }, onShortcut: onEscape },
          { shortcut: { key: 'ArrowUp' }, onShortcut: () => onArrow(-1) },
          { shortcut: { key: 'ArrowDown' }, onShortcut: () => onArrow(1) },
          { shortcut: { key: 'Enter' }, onShortcut: onEnter, preventDefault: false },
          { shortcut: { key: 'Enter', ctrl: true }, onShortcut: onOpenOption, preventDefault: false },
          { shortcut: { key: 'Enter', meta: true }, onShortcut: onOpenOption, preventDefault: false },
          // the palette leaves keys typed in a field alone, so it is opened from here
          { shortcut: { key: 'k', ctrl: true }, onShortcut: openPalette },
          { shortcut: { key: 'k', meta: true }, onShortcut: openPalette },
          { shortcut: { key: 'ArrowDown', alt: true }, onShortcut: openDropdown },
        ])}
      />

      <SearchFilters
        bind:this={searchFilters}
        id={listboxId}
        isOpen={showSuggestions}
        onClearAllSearchTerms={clearAllSearchTerms}
        onClearSearchTerm={(searchTerm) => clearSearchTerm(searchTerm)}
        onSelectSearchTerm={(searchTerm) => handlePromiseError(onHistoryTermClick(searchTerm))}
        onActiveSelectionChange={(id) => (selectedId = id)}
        {onSearch}
        {onPick}
      />
    </div>

    {#if showClearIcon}
      <div class="absolute inset-y-0 inset-e-0 flex items-center pe-2">
        <IconButton
          onclick={onClear}
          icon={mdiClose}
          aria-label={$t('clear')}
          size="medium"
          color="secondary"
          variant="ghost"
          shape="round"
        />
      </div>
    {/if}
    <div class="absolute inset-y-0 inset-s-0 flex items-center ps-2">
      <IconButton
        type="submit"
        aria-label={$t('search')}
        icon={mdiMagnify}
        size="medium"
        onclick={() => {}}
        shape="round"
        color="secondary"
        variant="ghost"
      />
    </div>
  </form>
</div>
