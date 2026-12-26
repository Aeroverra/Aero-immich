<script lang="ts">
  import { pageFilterManager, type PageFilterScope } from '#lib/managers/page-filter-manager.svelte.ts';
  import type { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
  import type { getTimeBuckets } from '@immich/sdk';
  import { Button, Icon, Modal, ModalBody, ModalFooter } from '@immich/ui';
  import { mdiChevronDown, mdiChevronUp, mdiFilterVariant } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import FilterMenu from './FilterMenu.svelte';
  import type { FilterMenuItem, FilterMenuName } from './filter-menus.ts';
  import type { FilterNames } from './filter-names.svelte.ts';

  type Props = {
    menus: FilterMenuItem[];
    options: Parameters<typeof getTimeBuckets>[0];
    scope: PageFilterScope;
    names: FilterNames;
    timelineManager: TimelineManager;
    getSummary: (menu: FilterMenuItem) => string | undefined;
    /** the menu to start with */
    menu?: FilterMenuName;
    onClose: () => void;
  };

  let { menus, options, scope, names, timelineManager, getSummary, menu, onClose }: Props = $props();

  // svelte-ignore state_referenced_locally
  let open = $state(menu);
</script>

<Modal title={$t('filters')} icon={mdiFilterVariant} size="small" {onClose}>
  <ModalBody>
    <div class="divide-y divide-gray-200 dark:divide-gray-700" data-testid="filter-sheet">
      {#each menus as item (item.name)}
        {const summary = $derived(getSummary(item))}
        {const isOpen = $derived(open === item.name)}
        <section>
          <button
            type="button"
            class="flex min-h-12 w-full items-center gap-3 text-start"
            aria-expanded={isOpen}
            onclick={() => (open = isOpen ? undefined : item.name)}
          >
            <Icon icon={item.icon} size="20" class={summary ? 'text-primary' : ''} />
            <span class="shrink-0 text-sm font-medium">{$t(item.title)}</span>
            <span class="min-w-0 flex-1 truncate text-end text-sm text-primary">{summary ?? ''}</span>
            <Icon icon={isOpen ? mdiChevronUp : mdiChevronDown} size="20" />
          </button>
          {#if isOpen}
            <div class="pb-3">
              <FilterMenu menu={item} {options} {scope} {names} />
            </div>
          {/if}
        </section>
      {/each}
    </div>
  </ModalBody>
  <ModalFooter>
    <div class="flex w-full gap-2">
      <Button
        shape="round"
        fullWidth
        color="secondary"
        disabled={!pageFilterManager.isActive}
        onclick={() => pageFilterManager.clear()}
      >
        {$t('clear_all')}
      </Button>
      <Button shape="round" fullWidth onclick={onClose} loading={!timelineManager.isInitialized}>
        {$t('page_filter_show_results', { values: { count: timelineManager.assetCount } })}
      </Button>
    </div>
  </ModalFooter>
</Modal>
