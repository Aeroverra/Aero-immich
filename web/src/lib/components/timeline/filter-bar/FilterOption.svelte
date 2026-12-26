<script lang="ts">
  import ImageThumbnail from '#lib/components/assets/thumbnail/ImageThumbnail.svelte';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { Icon, IconButton } from '@immich/ui';
  import { mdiCheck, mdiMinusCircleOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import type { FilterOptionItem } from './filter-menus.ts';

  type Props = {
    option: FilterOptionItem;
    thumbnailUrl?: string;
    /** picking one option replaces the other */
    single?: boolean;
    onInclude: () => void;
    /** missing when the opposite is an option of its own */
    onExclude?: () => void;
  };

  let { option, thumbnailUrl, single = false, onInclude, onExclude }: Props = $props();

  const isIncluded = $derived(option.side === 'include');
  const isExcluded = $derived(option.side === 'exclude');
</script>

<li class="flex items-center gap-1 rounded-lg hover:bg-subtle dark:hover:bg-immich-dark-bg/60">
  <button
    type="button"
    role={single ? 'radio' : 'checkbox'}
    aria-checked={isIncluded}
    class="flex min-h-9 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1 text-start text-sm max-md:min-h-11"
    style:padding-inline-start={option.depth ? `${0.5 + option.depth * 1.25}rem` : undefined}
    onclick={onInclude}
    data-testid="filter-option"
  >
    <span
      class="flex size-4.5 shrink-0 items-center justify-center border {single
        ? 'rounded-full'
        : 'rounded-sm'} {isIncluded ? 'border-primary bg-primary text-light' : 'border-gray-400 dark:border-gray-500'}"
    >
      {#if isIncluded}
        <Icon icon={mdiCheck} size="14" />
      {/if}
    </span>
    {#if thumbnailUrl}
      <ImageThumbnail circle url={thumbnailUrl} altText="" widthStyle="1.75rem" heightStyle="1.75rem" />
    {/if}
    <span class="min-w-0 flex-1 truncate {isExcluded ? 'text-danger line-through' : ''}" title={option.label}>
      {option.label}
      {#if option.description}
        <span class="text-xs text-gray-500 dark:text-gray-400">{option.description}</span>
      {/if}
    </span>
    {#if option.count !== undefined}
      <span class="shrink-0 text-xs text-gray-500 tabular-nums dark:text-gray-400" data-testid="filter-option-count">
        {option.count.toLocaleString($locale)}
      </span>
    {/if}
  </button>
  {#if onExclude}
    <IconButton
      size="small"
      shape="round"
      variant="ghost"
      color={isExcluded ? 'danger' : 'secondary'}
      icon={mdiMinusCircleOutline}
      aria-label={$t('page_filter_exclude', { values: { name: option.label } })}
      title={$t('page_filter_exclude', { values: { name: option.label } })}
      aria-pressed={isExcluded}
      class={isExcluded ? '' : 'opacity-50 hover:opacity-100 focus-visible:opacity-100'}
      onclick={onExclude}
    />
  {/if}
</li>
