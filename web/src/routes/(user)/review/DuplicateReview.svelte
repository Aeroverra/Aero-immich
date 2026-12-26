<script lang="ts">
  import { updateAssetsMutation } from '#lib/queries/asset.query.ts';
  import { executeMutation, readPreloadedQuery } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { getAssetDuplicatesQuery, resolveDuplicatesMutation } from '#lib/queries/duplicate.query.ts';
  import { restoreAssetsMutation } from '#lib/queries/trash.query.ts';
  import { Route } from '#lib/route.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { AssetMediaSize, type AssetResponseDto, type DuplicateResponseDto } from '@immich/sdk';
  import { Button, FormatBytes, Icon, modalManager, shortcuts } from '@immich/ui';
  import { mdiCheck, mdiCheckAll, mdiChevronRight, mdiHeart, mdiOpenInNew, mdiTrashCanOutline, mdiUndo } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { SvelteSet } from 'svelte/reactivity';
  import ReviewButton from './ReviewButton.svelte';
  import { enqueue, succeeds } from './review-actions.ts';
  import { formatTaken } from './review-format.ts';

  interface Props {
    onCount: (count: number) => void;
  }

  let { onCount }: Props = $props();

  type Step = { group: DuplicateResponseDto; position: number; trashedIds: string[] };

  const { trash } = readPreloadedQuery(getUserConfigQuery());

  // the page keeps its own list from here on: finished groups leave it and undo puts them back
  let groups = $state.raw(readPreloadedQuery(getAssetDuplicatesQuery()));
  let index = $state(0);
  let focused = $state(0);
  let busy = $state(false);
  let message = $state('');
  let steps = $state.raw<Step[]>([]);
  // nothing is marked on its own: every copy stays unless it is chosen here
  const marked = new SvelteSet<string>();

  const current = $derived<DuplicateResponseDto | undefined>(groups[index]);

  const pixels = ({ width, height }: AssetResponseDto) => (width ?? 0) * (height ?? 0);
  const bytes = ({ exifInfo }: AssetResponseDto) => exifInfo?.fileSizeInByte ?? 0;
  const mostPixels = $derived(Math.max(0, ...(current?.assets ?? []).map((asset) => pixels(asset))));
  const mostBytes = $derived(Math.max(0, ...(current?.assets ?? []).map((asset) => bytes(asset))));

  const show = (position: number) => {
    index = position;
    focused = 0;
    marked.clear();
  };

  const setGroups = (value: DuplicateResponseDto[]) => {
    groups = value;
    onCount(value.length);
  };

  const move = (offset: number) => {
    if (current) {
      focused = Math.max(0, Math.min(focused + offset, current.assets.length - 1));
    }
  };

  /** decide about the copy in focus and go to the next one */
  const mark = (isTrash: boolean) => {
    const asset = current?.assets[focused];
    if (!asset || busy) {
      return;
    }

    if (isTrash) {
      marked.add(asset.id);
    } else {
      marked.delete(asset.id);
    }
    move(1);
  };

  const toggle = (asset: AssetResponseDto, position: number) => {
    if (busy) {
      return;
    }

    focused = position;
    if (!marked.delete(asset.id)) {
      marked.add(asset.id);
    }
  };

  const confirm = (trashedIds: string[], count: number) => {
    if (trashedIds.length === 0) {
      return true;
    }

    if (!trash.enabled) {
      return modalManager.showDialog({
        prompt: $t('delete_duplicates_confirmation'),
        confirmText: $t('permanently_delete'),
      });
    }

    return trashedIds.length < count
      ? true
      : modalManager.showDialog({ prompt: $t('review_trash_every_copy'), confirmText: $t('confirm') });
  };

  const handleApply = async () => {
    const group = current;
    if (!group || busy) {
      return;
    }

    busy = true;
    try {
      const trashedIds = group.assets.map(({ id }) => id).filter((id) => marked.has(id));
      const keptIds = group.assets.map(({ id }) => id).filter((id) => !marked.has(id));
      if (!(await confirm(trashedIds, group.assets.length))) {
        return;
      }

      const results = await enqueue(() =>
        executeMutation(resolveDuplicatesMutation, [
          {
            duplicateResolveDto: {
              groups: [{ duplicateId: group.duplicateId, keepAssetIds: keptIds, trashAssetIds: trashedIds }],
            },
          },
        ]),
      );
      const [result] = results ?? [];
      if (!result) {
        return;
      }

      if (!result.success) {
        handleError(new Error(result.errorMessage ?? result.error), $t('errors.unable_to_resolve_duplicate'));
        return;
      }

      // what is deleted for good can't be put back
      if (trash.enabled || trashedIds.length === 0) {
        steps = [...steps, { group, position: index, trashedIds }];
      }
      setGroups(groups.filter((item) => item !== group));
      show(index);
      message =
        trashedIds.length > 0
          ? $t('review_duplicates_trashed', { values: { count: trashedIds.length } })
          : $t('review_duplicates_kept');
    } finally {
      busy = false;
    }
  };

  const handleSkip = () => {
    if (current && !busy) {
      show(index + 1);
    }
  };

  /** first the marks of this group, then the last finished group */
  const handleUndo = async () => {
    if (busy) {
      return;
    }

    if (marked.size > 0) {
      marked.clear();
      focused = 0;
      return;
    }

    const step = steps.at(-1);
    if (!step) {
      return;
    }

    busy = true;
    try {
      const { group, position, trashedIds } = step;
      const isUndone = await enqueue(
        async () =>
          (trashedIds.length === 0 || (await succeeds(restoreAssetsMutation, [{ bulkIdsDto: { ids: trashedIds } }]))) &&
          (await succeeds(
            () => updateAssetsMutation({ error: { toast: 'errors.unable_to_resolve_duplicate' } }),
            [{ assetBulkUpdateDto: { ids: group.assets.map(({ id }) => id), duplicateId: group.duplicateId } }],
          )),
      );
      if (!isUndone) {
        return;
      }

      steps = steps.slice(0, -1);
      const at = Math.min(position, groups.length);
      setGroups([...groups.slice(0, at), group, ...groups.slice(at)]);
      show(at);
      message = $t('review_undone');
    } finally {
      busy = false;
    }
  };

  // Enter finishes the group, except on a button or link that was reached with the keyboard
  const handleEnter = (event: KeyboardEvent) => {
    const control = event.target instanceof Element ? event.target.closest<HTMLElement>('a, button') : null;
    if (control && !Object.hasOwn(control.dataset, 'reviewCopy')) {
      return;
    }

    event.preventDefault();
    void handleApply();
  };
</script>

<svelte:window
  {@attach shortcuts(
    modalManager.isOpen()
      ? []
      : [
          { shortcut: { key: 'k' }, onShortcut: () => mark(false) },
          { shortcut: { key: 'x' }, onShortcut: () => mark(true) },
          { shortcut: { key: 'n' }, onShortcut: handleSkip },
          { shortcut: { key: 'z' }, onShortcut: () => void handleUndo() },
          { shortcut: { key: 'ArrowLeft' }, onShortcut: () => move(-1) },
          { shortcut: { key: 'ArrowRight' }, onShortcut: () => move(1) },
          { shortcut: { key: 'Enter' }, onShortcut: handleEnter, preventDefault: false },
        ],
  )}
/>

<div class="flex shrink-0 flex-wrap items-center gap-2">
  {#if current}
    <span class="text-sm text-gray-600 tabular-nums dark:text-gray-400" data-testid="review-group-position">
      {$t('review_group_position', { values: { index: index + 1, total: groups.length } })}
    </span>
    <span class="hidden text-sm text-gray-600 md:inline dark:text-gray-400">· {$t('review_nothing_preselected')}</span>
  {/if}
  <ReviewButton
    class="ms-auto"
    size="small"
    variant="ghost"
    color="secondary"
    leadingIcon={mdiUndo}
    disabled={busy || (steps.length === 0 && marked.size === 0)}
    onclick={() => void handleUndo()}
    shortcutKey="Z"
    label={$t('undo')}
    data-testid="review-undo"
  />
</div>

{#if current}
  <div class="flex grow flex-wrap content-start justify-center gap-3" data-testid="review-group">
    {#each current.assets as asset, position (asset.id)}
      {const isMarked = $derived(marked.has(asset.id))}
      <div
        class="flex w-[calc(50%-0.375rem)] flex-col overflow-hidden rounded-2xl border-2 sm:w-72 {position === focused
          ? 'border-primary'
          : 'border-transparent'} {isMarked ? 'bg-danger/10' : 'bg-gray-100 dark:bg-gray-900'}"
        data-testid="review-copy"
        data-asset={asset.id}
        data-marked={isMarked}
        data-focused={position === focused}
      >
        <button
          type="button"
          class="relative block aspect-square w-full"
          aria-pressed={isMarked}
          aria-label="{$t('review_to_trash')}: {asset.originalFileName}"
          onclick={() => toggle(asset, position)}
          data-review-copy
        >
          <img
            class="size-full object-contain {isMarked ? 'opacity-40' : ''}"
            src={getAssetMediaUrl({ id: asset.id, size: AssetMediaSize.Preview, cacheKey: asset.thumbhash })}
            alt=""
            draggable="false"
          />
          <span
            class="absolute inset-s-2 top-2 flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-white {isMarked
              ? 'bg-red-700'
              : 'bg-black/65'}"
          >
            <Icon icon={isMarked ? mdiTrashCanOutline : mdiCheck} size="14" aria-hidden="true" />
            {isMarked ? $t('review_to_trash') : $t('keep')}
          </span>
          {#if asset.isFavorite}
            <Icon
              icon={mdiHeart}
              size="20"
              class="absolute inset-e-2 top-2 text-white drop-shadow-sm"
              aria-hidden="true"
            />
          {/if}
        </button>
        <div class="flex items-start gap-1 p-2 text-xs">
          <div class="min-w-0 grow">
            <p class="truncate font-medium" title={asset.originalFileName}>{asset.originalFileName}</p>
            <!-- the biggest one stands out, choosing stays up to the person -->
            <p>
              <span class={pixels(asset) === mostPixels ? 'font-medium' : 'text-gray-600 dark:text-gray-400'}>
                {asset.width} × {asset.height}
              </span>
              ·
              <span class={bytes(asset) === mostBytes ? 'font-medium' : 'text-gray-600 dark:text-gray-400'}>
                <FormatBytes bytes={bytes(asset)} />
              </span>
            </p>
            <p class="truncate text-gray-600 dark:text-gray-400">{formatTaken(asset.localDateTime, $locale)}</p>
          </div>
          <a
            href={Route.viewAsset(asset)}
            target="_blank"
            rel="noopener noreferrer"
            title={$t('review_open_original')}
            aria-label={$t('review_open_original')}
            class="shrink-0 rounded-full p-1 hover:bg-gray-200 dark:hover:bg-gray-700"
          >
            <Icon icon={mdiOpenInNew} size="18" aria-hidden="true" />
          </a>
        </div>
      </div>
    {/each}
  </div>

  <div
    class="sticky -bottom-2 z-10 -mx-2 flex shrink-0 flex-wrap justify-center gap-2 bg-light/95 px-2 py-3 backdrop-blur-sm sm:gap-3"
  >
    <ReviewButton
      variant="outline"
      color="danger"
      leadingIcon={mdiTrashCanOutline}
      disabled={busy}
      onclick={() => mark(true)}
      shortcutKey="X"
      label={$t('trash')}
      class="hidden sm:inline-flex"
    />
    <ReviewButton
      variant="outline"
      color="secondary"
      leadingIcon={mdiCheck}
      disabled={busy}
      onclick={() => mark(false)}
      shortcutKey="K"
      label={$t('keep')}
      class="hidden sm:inline-flex"
    />
    <ReviewButton
      variant="outline"
      color="secondary"
      leadingIcon={mdiChevronRight}
      disabled={busy}
      onclick={handleSkip}
      shortcutKey="N"
      label={$t('skip')}
      data-testid="review-skip"
    />
    <ReviewButton
      color={marked.size > 0 ? 'danger' : 'primary'}
      leadingIcon={marked.size > 0 ? mdiTrashCanOutline : mdiCheckAll}
      disabled={busy}
      onclick={() => void handleApply()}
      shortcutKey="Enter"
      label={marked.size > 0 ? $t('review_trash_marked', { values: { count: marked.size } }) : $t('keep_all')}
      data-testid="review-apply"
    />
  </div>
{:else}
  <div
    class="flex min-h-[40vh] grow flex-col items-center justify-center gap-3 text-center"
    data-testid={groups.length > 0 ? 'review-end' : 'review-done'}
  >
    {#if groups.length > 0}
      <p class="text-2xl font-medium">{$t('review_end')}</p>
      <p class="text-sm text-gray-600 dark:text-gray-400">
        {$t('review_groups_skipped', { values: { count: groups.length } })}
      </p>
      <Button variant="outline" color="secondary" onclick={() => show(0)} data-testid="review-again">
        {$t('review_again')}
      </Button>
    {:else}
      <Icon icon={mdiCheckAll} size="3.5em" class="text-primary" />
      <p class="text-2xl font-medium">{$t('no_duplicates_found')}</p>
    {/if}
  </div>
{/if}

<p class="sr-only" role="status" data-testid="review-message">{message}</p>
