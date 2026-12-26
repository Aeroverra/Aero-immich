<script lang="ts">
  import { getDroppedFilterTitle } from '#lib/components/shared-components/search-bar/search-bar-utils.ts';
  import { pageFilterManager, type PageFilterScope } from '#lib/managers/page-filter-manager.svelte.ts';
  import { searchManager } from '#lib/managers/search-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { getSearchTextTerm, pageFilterToSearchTerms } from '#lib/utils/page-filter-search.ts';
  import { Icon, IconButton, toastManager } from '@immich/ui';
  import { mdiClose, mdiMagnify } from '@mdi/js';
  import { tick } from 'svelte';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';

  type Props = {
    scope: PageFilterScope;
    isOpen?: boolean;
  };

  let { scope, isOpen = $bindable(false) }: Props = $props();

  let text = $state('');
  let input = $state<HTMLInputElement>();
  const label = $derived($t('search_in_page', { values: { title: scope.title } }));

  const open = async () => {
    isOpen = true;
    await tick();
    input?.focus();
  };

  const close = () => {
    isOpen = false;
    text = '';
  };

  const onsubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!text.trim()) {
      return;
    }
    const { terms, dropped } = pageFilterToSearchTerms(pageFilterManager.filter, scope);
    if (dropped.length > 0) {
      const filters = dropped.map((field) => getDroppedFilterTitle(field)).join(', ');
      toastManager.info($t('search_in_page_dropped', { values: { filters } }));
    }
    await goto(Route.search({ ...terms, ...getSearchTextTerm(searchManager.filter.queryType, text) }));
  };

  const onkeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };
</script>

{#if isOpen}
  <form
    {onsubmit}
    class="flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-primary ps-3 pe-1 md:h-8 md:w-64 md:flex-none"
    role="search"
  >
    <Icon icon={mdiMagnify} size="18" class="shrink-0" />
    <!-- 16 px on phones, smaller text makes iOS zoom in -->
    <input
      bind:this={input}
      bind:value={text}
      type="text"
      enterkeyhint="search"
      autocomplete="off"
      class="w-full min-w-0 bg-transparent text-base outline-none md:text-sm"
      placeholder={label}
      aria-label={label}
      {onkeydown}
      data-testid="filter-search-input"
    />
    <IconButton
      size="tiny"
      shape="round"
      variant="ghost"
      color="secondary"
      class="shrink-0"
      icon={mdiClose}
      aria-label={$t('close')}
      onclick={close}
    />
  </form>
{:else}
  <IconButton
    size="small"
    shape="round"
    variant="ghost"
    color="secondary"
    class="shrink-0"
    icon={mdiMagnify}
    aria-label={label}
    title={label}
    onclick={open}
    data-testid="filter-search"
  />
{/if}
