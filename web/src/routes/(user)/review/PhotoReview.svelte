<script lang="ts">
  import { deleteAssetsMutation, updateAssetsMutation } from '#lib/queries/asset.query.ts';
  import { executeMutation, readPreloadedQuery } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { updateReviewAssetsMutation } from '#lib/queries/review.query.ts';
  import { restoreAssetsMutation } from '#lib/queries/trash.query.ts';
  import { Route } from '#lib/route.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { getAssetMediaUrl, getAssetPlaybackUrl } from '#lib/utils.ts';
  import {
    AssetMediaSize,
    AssetTypeEnum,
    ReviewReason,
    type ReviewAssetDto,
    type ReviewAssetsResponseDto,
  } from '@immich/sdk';
  import { Button, FormatBytes, Icon, IconButton, LoadingSpinner, modalManager, shortcuts } from '@immich/ui';
  import {
    mdiCheck,
    mdiCheckAll,
    mdiChevronRight,
    mdiHeart,
    mdiHeartOutline,
    mdiImageBrokenVariant,
    mdiImageMultipleOutline,
    mdiOpenInNew,
    mdiPlayCircleOutline,
    mdiTrashCanOutline,
    mdiUndo,
  } from '@mdi/js';
  import type { Snippet } from 'svelte';
  import { t } from 'svelte-i18n';
  import ReviewButton from './ReviewButton.svelte';
  import { enqueue, succeeds } from './review-actions.ts';
  import { formatTaken } from './review-format.ts';

  interface Props {
    initial: ReviewAssetsResponseDto;
    /** set when going through a month, which can also be finished at once */
    month?: string;
    onReload: () => Promise<ReviewAssetsResponseDto>;
    /** how many are left, on this page and beyond */
    onCount: (count: number) => void;
    header: Snippet;
    /** shown when nothing is left */
    done: Snippet;
    /** where to go on from the end */
    more?: Snippet;
  }

  let { initial, month, onReload, onCount, header, done, more }: Props = $props();

  type Step = {
    /** puts things back on this page */
    revert: () => void;
    /** puts things back on the server */
    undo: () => Promise<boolean>;
  };

  const { trash } = readPreloadedQuery(getUserConfigQuery());

  // the page keeps its own list from here on: decisions take photos off it and undo puts them back
  // svelte-ignore state_referenced_locally
  let assets = $state.raw(initial.assets);
  // svelte-ignore state_referenced_locally
  let total = $state(initial.total);
  let index = $state(0);
  let steps = $state.raw<Step[]>([]);
  let message = $state('');
  let isReloading = $state(false);
  let loadedId = $state<string>();
  let brokenId = $state<string>();

  const current = $derived<ReviewAssetDto | undefined>(assets[index]);
  const strip = $derived.by(() => {
    const start = Math.max(0, Math.min(index - 3, assets.length - 12));
    return assets.slice(start, start + 12).map((asset, offset) => ({ asset, position: start + offset }));
  });

  const getPreviewUrl = ({ id, thumbhash }: ReviewAssetDto) =>
    getAssetMediaUrl({ id, size: AssetMediaSize.Preview, cacheKey: thumbhash });

  // the next photos load while this one is looked at
  $effect(() => {
    for (const asset of assets.slice(index + 1, index + 3)) {
      const image = new Image();
      image.src = getPreviewUrl(asset);
    }
  });

  const setTotal = (value: number) => {
    total = value;
    onCount(value);
  };

  const putBack = (asset: ReviewAssetDto, position: number) => {
    if (assets.some(({ id }) => id === asset.id)) {
      return;
    }

    const at = Math.min(position, assets.length);
    assets = [...assets.slice(0, at), asset, ...assets.slice(at)];
    index = at;
    setTotal(total + 1);
  };

  const patch = (id: string, change: Partial<ReviewAssetDto>) => {
    assets = assets.map((asset) => (asset.id === id ? { ...asset, ...change } : asset));
  };

  const reload = async () => {
    isReloading = true;
    try {
      const response = await enqueue(onReload);
      assets = response.assets;
      index = 0;
      setTotal(response.total);
    } finally {
      isReloading = false;
    }
  };

  /** saves in the background, and takes the step back when that fails */
  const save = async (action: () => Promise<boolean>, step?: Step) => {
    if (step) {
      steps = [...steps, step];
    }

    const isSaved = await enqueue(action);
    if (!isSaved && step && steps.includes(step)) {
      steps = steps.filter((item) => item !== step);
      message = '';
      step.revert();
    }

    return isSaved;
  };

  const decide = async (asset: ReviewAssetDto, action: () => Promise<boolean>, undo?: () => Promise<boolean>) => {
    const position = index;
    assets = assets.filter(({ id }) => id !== asset.id);
    setTotal(Math.max(0, total - 1));
    const isSaved = await save(action, undo && { revert: () => putBack(asset, position), undo });

    // more than fit on one page
    if (isSaved && assets.length === 0 && total > 0 && !isReloading) {
      await reload();
    }
  };

  const setReviewed = (ids: string[], isReviewed: boolean) => () =>
    succeeds(updateReviewAssetsMutation, [{ reviewUpdateDto: { ids, isReviewed } }]);

  const handleKeep = () => {
    if (!current) {
      return;
    }

    message = $t('review_kept', { values: { name: current.originalFileName } });
    void decide(current, setReviewed([current.id], true), setReviewed([current.id], false));
  };

  const handleTrash = async () => {
    const asset = current;
    if (!asset) {
      return;
    }

    const remove = (force: boolean) => () =>
      succeeds(deleteAssetsMutation, [{ assetBulkDeleteDto: { ids: [asset.id], force } }]);

    if (!trash.enabled) {
      const isConfirmed = await modalManager.showDialog({
        prompt: $t('review_delete_confirmation'),
        confirmText: $t('permanently_delete'),
      });
      if (isConfirmed && (await enqueue(remove(true)))) {
        message = $t('review_deleted', { values: { name: asset.originalFileName } });
        await decide(asset, () => Promise.resolve(true));
      }
      return;
    }

    message = $t('review_trashed', { values: { name: asset.originalFileName } });
    void decide(asset, remove(false), () => succeeds(restoreAssetsMutation, [{ bulkIdsDto: { ids: [asset.id] } }]));
  };

  const handleFavorite = () => {
    if (!current) {
      return;
    }

    const { id, isFavorite, originalFileName: name } = current;
    const setFavorite = (value: boolean) => () =>
      succeeds(updateAssetsMutation, [{ assetBulkUpdateDto: { ids: [id], isFavorite: value } }]);

    patch(id, { isFavorite: !isFavorite });
    message = isFavorite
      ? $t('review_unfavorited', { values: { name } })
      : $t('review_favorited', { values: { name } });
    void save(setFavorite(!isFavorite), { revert: () => patch(id, { isFavorite }), undo: setFavorite(isFavorite) });
  };

  const handleMarkRest = async () => {
    if (!month || isReloading) {
      return;
    }

    isReloading = true;
    try {
      const before = { assets, index };
      const response = await enqueue(() =>
        executeMutation(updateReviewAssetsMutation, [{ reviewUpdateDto: { month, isReviewed: true } }]),
      );
      if (!response) {
        return;
      }

      const { ids } = response;
      assets = [];
      index = 0;
      setTotal(0);
      message = $t('review_marked_count', { values: { count: ids.length } });
      steps = [
        ...steps,
        {
          revert: () => {
            assets = before.assets;
            index = before.index;
            setTotal(before.assets.length);
          },
          undo: setReviewed(ids, false),
        },
      ];
    } finally {
      isReloading = false;
    }
  };

  const handleUndo = async () => {
    const step = steps.at(-1);
    if (!step || isReloading) {
      return;
    }

    steps = steps.slice(0, -1);
    step.revert();
    message = $t('review_undone');
    if (!(await enqueue(step.undo))) {
      await reload();
    }
  };

  const move = (offset: number) => {
    index = Math.max(0, Math.min(index + offset, assets.length));
  };
</script>

<svelte:window
  {@attach shortcuts(
    modalManager.isOpen()
      ? []
      : [
          { shortcut: { key: 'k' }, onShortcut: handleKeep },
          { shortcut: { key: 'x' }, onShortcut: () => void handleTrash() },
          { shortcut: { key: 'n' }, onShortcut: () => move(1) },
          { shortcut: { key: 'f' }, onShortcut: handleFavorite },
          { shortcut: { key: 'z' }, onShortcut: () => void handleUndo() },
          { shortcut: { key: 'ArrowLeft' }, onShortcut: () => move(-1) },
          { shortcut: { key: 'ArrowRight' }, onShortcut: () => move(1) },
        ],
  )}
/>

<div class="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1">
  {@render header()}
  <span class="text-sm text-gray-600 tabular-nums dark:text-gray-400" data-testid="review-left">
    {$t('review_left', { values: { count: total.toLocaleString($locale) } })}
  </span>
  <div class="ms-auto flex items-center gap-1">
    {#if month && assets.length > 0}
      <Button
        size="small"
        variant="ghost"
        color="secondary"
        leadingIcon={mdiCheckAll}
        disabled={isReloading}
        onclick={() => void handleMarkRest()}
        data-testid="review-mark-rest"
      >
        {$t('review_mark_rest')}
      </Button>
    {/if}
    <ReviewButton
      size="small"
      variant="ghost"
      color="secondary"
      leadingIcon={mdiUndo}
      disabled={steps.length === 0 || isReloading}
      onclick={() => void handleUndo()}
      shortcutKey="Z"
      label={$t('undo')}
      data-testid="review-undo"
    />
  </div>
</div>

{#if current}
  <div
    class="relative min-h-64 grow overflow-hidden rounded-2xl bg-gray-100 dark:bg-gray-900"
    data-testid="review-photo"
    data-asset={current.id}
  >
    {#key current.id}
      {#if current.type === AssetTypeEnum.Video}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video
          class="absolute inset-0 size-full object-contain"
          src={getAssetPlaybackUrl({ id: current.id, cacheKey: current.thumbhash })}
          poster={getPreviewUrl(current)}
          controls
          playsinline
          loop
        ></video>
      {:else}
        <!-- no small version in the meantime: enlarged it would look blurry when the photo is not -->
        {#if brokenId === current.id}
          <div class="absolute inset-0 grid place-content-center text-gray-500">
            <Icon icon={mdiImageBrokenVariant} size="4em" />
          </div>
        {:else if loadedId !== current.id}
          <div class="absolute inset-0 grid place-content-center"><LoadingSpinner size="large" /></div>
        {/if}
        <img
          class="absolute inset-0 size-full object-contain {loadedId === current.id ? '' : 'opacity-0'}"
          src={getPreviewUrl(current)}
          alt={current.originalFileName}
          draggable="false"
          onload={() => (loadedId = current?.id)}
          onerror={() => (brokenId = current?.id)}
        />
      {/if}
    {/key}

    <div class="pointer-events-none absolute inset-s-2 top-2 flex flex-wrap gap-1 text-xs font-medium">
      {#each current.reasons as reason (reason)}
        <span class="rounded-full bg-black/65 px-2.5 py-1 text-white" data-testid="review-reason">
          {reason === ReviewReason.Blurry ? $t('review_blurry') : $t('review_dark')}
        </span>
      {/each}
      {#if current.stackCount > 1}
        <span class="flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-1 text-white">
          <Icon icon={mdiImageMultipleOutline} size="14" aria-hidden="true" />
          {$t('review_stack_count', { values: { count: current.stackCount } })}
        </span>
      {/if}
    </div>
  </div>

  <div class="flex shrink-0 items-center gap-2">
    <div class="min-w-0 grow text-sm">
      <p class="truncate" data-testid="review-taken">
        {formatTaken(current.localDateTime, $locale)}{current.city ? ` · ${current.city}` : ''}
      </p>
      <p class="truncate text-xs text-gray-600 dark:text-gray-400">
        {current.originalFileName}
        {#if current.width && current.height}
          · {current.width} × {current.height}
        {/if}
        {#if current.fileSizeInByte}
          · <FormatBytes bytes={current.fileSizeInByte} />
        {/if}
      </p>
    </div>
    <IconButton
      shape="round"
      variant="ghost"
      color={current.isFavorite ? 'primary' : 'secondary'}
      icon={current.isFavorite ? mdiHeart : mdiHeartOutline}
      onclick={handleFavorite}
      aria-label={current.isFavorite ? $t('unfavorite') : $t('favorite')}
      aria-keyshortcuts="F"
      title="{current.isFavorite ? $t('unfavorite') : $t('favorite')} (F)"
      data-testid="review-favorite"
    />
    <IconButton
      shape="round"
      variant="ghost"
      color="secondary"
      icon={mdiOpenInNew}
      href={Route.viewAsset(current)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={$t('review_open_original')}
      title={$t('review_open_original')}
    />
  </div>

  <div class="hidden h-14 shrink-0 gap-1 overflow-hidden sm:flex" data-testid="review-strip">
    {#each strip as { asset, position } (asset.id)}
      <button
        type="button"
        class="relative size-14 shrink-0 overflow-hidden rounded-lg {position === index
          ? 'border-2 border-primary'
          : 'opacity-60 hover:opacity-100'}"
        aria-label={asset.originalFileName}
        aria-current={position === index}
        onclick={() => (index = position)}
      >
        <img
          class="size-full object-cover"
          src={getAssetMediaUrl({ id: asset.id, size: AssetMediaSize.Thumbnail, cacheKey: asset.thumbhash })}
          alt=""
          draggable="false"
        />
        {#if asset.type === AssetTypeEnum.Video}
          <Icon
            icon={mdiPlayCircleOutline}
            size="20"
            class="absolute inset-e-0.5 top-0.5 text-white"
            aria-hidden="true"
          />
        {/if}
      </button>
    {/each}
  </div>

  <div class="grid shrink-0 grid-cols-3 gap-2 pb-1 sm:flex sm:justify-center sm:gap-3">
    <ReviewButton
      color="danger"
      variant="outline"
      leadingIcon={mdiTrashCanOutline}
      onclick={() => void handleTrash()}
      shortcutKey="X"
      label={$t('trash')}
      data-testid="review-trash"
    />
    <ReviewButton
      variant="outline"
      color="secondary"
      leadingIcon={mdiChevronRight}
      onclick={() => move(1)}
      shortcutKey="N"
      label={$t('skip')}
      data-testid="review-skip"
    />
    <ReviewButton
      leadingIcon={mdiCheck}
      onclick={handleKeep}
      shortcutKey="K"
      label={$t('keep')}
      data-testid="review-keep"
    />
  </div>
{:else}
  <div
    class="flex grow flex-col items-center justify-center gap-3 px-2 text-center"
    data-testid={assets.length > 0 || total > 0 ? 'review-end' : 'review-done'}
  >
    {#if isReloading}
      <LoadingSpinner size="large" />
    {:else if assets.length > 0}
      <p class="text-2xl font-medium">{$t('review_end')}</p>
      <p class="text-sm text-gray-600 dark:text-gray-400">
        {$t('review_skipped_count', { values: { count: assets.length } })}
      </p>
    {:else}
      <Icon icon={mdiCheckAll} size="3.5em" class="text-primary" />
      {@render done()}
    {/if}
    <div class="flex flex-wrap justify-center gap-2">
      {#if assets.length > 0 && !isReloading}
        <Button variant="outline" color="secondary" onclick={() => void reload()} data-testid="review-again">
          {$t('review_again')}
        </Button>
      {/if}
      {@render more?.()}
    </div>
  </div>
{/if}

<p class="sr-only" role="status" data-testid="review-message">{message}</p>
