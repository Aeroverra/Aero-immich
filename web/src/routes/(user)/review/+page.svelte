<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import { ReviewQueue } from '#lib/constants.ts';
  import ShortcutsModal from '#lib/modals/ShortcutsModal.svelte';
  import { Route } from '#lib/route.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { Icon, IconButton, modalManager, shortcuts } from '@immich/ui';
  import { mdiAccountQuestionOutline, mdiBlur, mdiCalendarMonth, mdiContentDuplicate, mdiKeyboard } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';
  import type { PageData } from './$types';
  import DuplicateReview from './DuplicateReview.svelte';
  import LowQualityReview from './LowQualityReview.svelte';
  import MonthGrid from './MonthGrid.svelte';
  import MonthReview from './MonthReview.svelte';
  import PeopleReview from './PeopleReview.svelte';

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();

  // counts go down as things are decided, until the page loads them again
  let counts = $derived(data.counts);
  const setCount = (queue: ReviewQueue, count: number) => {
    counts = { ...counts, [queue]: count };
  };

  const tabs = $derived(
    [
      { queue: ReviewQueue.Months, icon: mdiCalendarMonth, label: $t('review_by_month') },
      { queue: ReviewQueue.Quality, icon: mdiBlur, label: $t('review_low_quality') },
      { queue: ReviewQueue.Duplicates, icon: mdiContentDuplicate, label: $t('duplicates') },
      { queue: ReviewQueue.People, icon: mdiAccountQuestionOutline, label: $t('same_person') },
    ].filter(({ queue }) => counts[queue] !== undefined),
  );

  // one photo at a time fills the page; lists scroll
  const isFullHeight = $derived(data.queue === ReviewQueue.Quality || !!data.month);

  const showShortcuts = () =>
    modalManager.show(ShortcutsModal, {
      shortcuts: {
        general: [
          { key: ['←', '→'], action: $t('previous_or_next_photo') },
          { key: tabs.map((_, index) => String(index + 1)), action: $t('review_shortcut_queue') },
        ],
        actions: [
          { key: ['k'], action: $t('review_shortcut_keep') },
          { key: ['x'], action: $t('review_shortcut_trash') },
          { key: ['n'], action: $t('review_shortcut_skip') },
          { key: ['f'], action: $t('favorite_or_unfavorite_photo') },
          { key: ['Enter'], action: $t('review_shortcut_apply') },
          { key: ['z'], action: $t('undo') },
        ],
      },
    });
</script>

<svelte:window
  {@attach shortcuts(
    modalManager.isOpen()
      ? []
      : tabs.map(({ queue }, index) => ({
          shortcut: { key: String(index + 1) },
          onShortcut: () => void goto(Route.review({ queue })),
        })),
  )}
/>

<UserPageLayout title={data.meta.title}>
  {#snippet buttons()}
    <IconButton
      shape="round"
      variant="ghost"
      color="secondary"
      icon={mdiKeyboard}
      title={$t('show_keyboard_shortcuts')}
      onclick={() => void showShortcuts()}
      aria-label={$t('show_keyboard_shortcuts')}
      class="hidden sm:inline-flex"
    />
  {/snippet}

  <div class="mx-auto flex w-full max-w-6xl flex-col gap-3 {isFullHeight ? 'h-full' : 'min-h-full'}">
    <nav aria-label={$t('review_queues')} class="grid shrink-0 grid-cols-4 gap-1 sm:flex sm:justify-center sm:gap-2">
      {#each tabs as { queue, icon, label } (queue)}
        {const isCurrent = $derived(queue === data.queue)}
        <a
          href={Route.review({ queue })}
          aria-current={isCurrent ? 'page' : undefined}
          class="flex min-w-0 flex-col items-center gap-0.5 rounded-2xl px-1 py-2 text-center text-xs sm:flex-row sm:gap-2 sm:px-4 sm:text-sm
            {isCurrent
            ? 'bg-primary/10 font-medium text-primary'
            : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'}"
          data-testid="review-tab-{queue}"
        >
          <Icon {icon} size="20" aria-hidden="true" />
          <span class="max-w-full truncate">{label}</span>
          <span class="tabular-nums opacity-75" data-testid="review-count">
            {counts[queue]?.toLocaleString($locale)}
          </span>
        </a>
      {/each}
    </nav>

    <!-- every load starts over with what is on the server -->
    {#key data}
      {#if data.queue === ReviewQueue.Quality}
        <LowQualityReview sensitivity={data.sensitivity} onCount={(count) => setCount(ReviewQueue.Quality, count)} />
      {:else if data.queue === ReviewQueue.Duplicates}
        <DuplicateReview onCount={(count) => setCount(ReviewQueue.Duplicates, count)} />
      {:else if data.queue === ReviewQueue.People}
        <PeopleReview onCount={(count) => setCount(ReviewQueue.People, count)} />
      {:else if data.month}
        <MonthReview
          month={data.month}
          onChange={(change) => setCount(ReviewQueue.Months, data.counts[ReviewQueue.Months] + change)}
        />
      {:else}
        <MonthGrid />
      {/if}
    {/key}
  </div>
</UserPageLayout>
