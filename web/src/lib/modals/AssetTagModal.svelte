<script lang="ts">
  import TagGroups from '#lib/components/tags/TagGroups.svelte';
  import TagTreePicker from '#lib/components/tags/TagTreePicker.svelte';
  import { rememberRecentTags } from '#lib/components/tags/tag-picker.svelte.ts';
  import { tagChangeConfirmationThreshold } from '#lib/constants.ts';
  import { createMutation, createQuery } from '#lib/queries/client.ts';
  import {
    getAllTagsQuery,
    getTagsForAssetsQuery,
    updateAssetTagsMutation,
    upsertTagsMutation,
  } from '#lib/queries/tag.query.ts';
  import { removeAssetsLeavingView } from '#lib/services/tag.service.ts';
  import type { TagResponseDto } from '@immich/sdk';
  import { FormModal, modalManager, toastManager } from '@immich/ui';
  import { mdiTag } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { SvelteSet } from 'svelte/reactivity';

  interface Props {
    onClose: (updated?: boolean) => void;
    assetIds: string[];
  }

  let { onClose, assetIds }: Props = $props();

  const allTagsQuery = createQuery(getAllTagsQuery);
  const assignmentsQuery = createQuery(() => getTagsForAssetsQuery(assetIds));
  const updateAssetTags = createMutation(updateAssetTagsMutation);
  const upsertTags = createMutation(upsertTagsMutation);

  const addedIds = new SvelteSet<string>();
  const removedIds = new SvelteSet<string>();

  const allTags = $derived(allTagsQuery.data ?? []);
  const tagMap = $derived(new Map(allTags.map((tag) => [tag.id, tag])));
  const assignedCounts = $derived(
    new Map((assignmentsQuery.data ?? []).map(({ tagId, assetIds }) => [tagId, assetIds?.length ?? 0])),
  );
  const selectedTags = $derived([
    ...[...assignedCounts]
      .filter(([id]) => !addedIds.has(id) && !removedIds.has(id))
      .map(([id, count]) => ({ id, count })),
    ...[...addedIds].map((id) => ({ id, count: assetIds.length })),
  ]);
  const fullTagIds = $derived(
    new Set(selectedTags.filter(({ count }) => count === assetIds.length).map(({ id }) => id)),
  );
  const partialTagIds = $derived(
    new Set(selectedTags.filter(({ count }) => count < assetIds.length).map(({ id }) => id)),
  );
  const selectedTagList = $derived(
    selectedTags.map(({ id }) => tagMap.get(id)).filter((tag): tag is TagResponseDto => tag !== undefined),
  );
  const isReady = $derived(allTagsQuery.isSuccess && assignmentsQuery.isSuccess);
  const isBusy = $derived(updateAssetTags.isPending || upsertTags.isPending);

  const onSubmit = async () => {
    if (!isReady || isBusy) {
      return;
    }

    const tagIds = [...addedIds];
    const untagIds = [...removedIds];
    if (tagIds.length === 0 && untagIds.length === 0) {
      onClose(false);
      return;
    }

    if (
      assetIds.length > tagChangeConfirmationThreshold &&
      !(await modalManager.showDialog({
        prompt: $t('modify_tags_confirmation', { values: { count: assetIds.length } }),
      }))
    ) {
      return;
    }

    updateAssetTags.mutate([{ assetIds, tagIds, untagIds }], {
      onSuccess: ({ taggedCount, untaggedCount }) => {
        rememberRecentTags(tagIds);
        if (taggedCount) {
          toastManager.primary($t('tagged_assets', { values: { count: taggedCount } }));
        }
        if (untaggedCount) {
          toastManager.primary($t('removed_tagged_assets', { values: { count: untaggedCount } }));
        }
        void removeAssetsLeavingView(assetIds, allTags, { addIds: tagIds, removeIds: untagIds });
        onClose(true);
      },
    });
  };

  const onToggle = (tag: TagResponseDto, checked: boolean) => {
    if (isBusy) {
      return;
    }

    if (checked) {
      selectTag(tag.id);
    } else {
      handleRemove(tag.id);
    }
  };

  // the parents the new path needs are created too; the tag list is loaded again once it is done
  const onCreate = (path: string) => {
    if (isBusy) {
      return;
    }

    upsertTags.mutate([{ tagUpsertDto: { tags: [path] } }], { onSuccess: ([newTag]) => selectTag(newTag.id) });
  };

  const selectTag = (id: string) => {
    removedIds.delete(id);
    if (assignedCounts.get(id) !== assetIds.length) {
      addedIds.add(id);
    }
  };

  const handleRemove = (id: string) => {
    if (isBusy) {
      return;
    }

    addedIds.delete(id);
    if (assignedCounts.has(id)) {
      removedIds.add(id);
    }
  };

  const getTooltipText = (tag: TagResponseDto) => {
    const count = selectedTags.find(({ id }) => id === tag.id)?.count ?? assetIds.length;
    if (count < assetIds.length) {
      return $t('tag_on_some_selected_assets', { values: { count, total: assetIds.length } });
    }

    return assetIds.length > 1 ? $t('tag_on_all_selected_assets', { values: { total: assetIds.length } }) : undefined;
  };
</script>

<FormModal
  size="small"
  title={$t('tag_add_edit')}
  icon={mdiTag}
  {onClose}
  {onSubmit}
  submitText={$t('save_tags')}
  onOpenAutoFocus={(event) => event.preventDefault()}
  disabled={!isReady || isBusy || (selectedTags.length === 0 && assignedCounts.size === 0)}
>
  {#if allTagsQuery.isError || assignmentsQuery.isError}
    <p role="alert">{$t('errors.failed_to_tag_assets')}</p>
  {/if}
  <div class="my-4 flex flex-col gap-4">
    <TagTreePicker
      tags={allTags}
      checkedIds={fullTagIds}
      partialIds={partialTagIds}
      {onToggle}
      {onCreate}
      autofocus
      listClass="max-h-[50vh] overflow-y-auto immich-scrollbar"
    />

    {#if selectedTagList.length > 0}
      <TagGroups
        tags={selectedTagList}
        partialIds={partialTagIds}
        getTitle={getTooltipText}
        onRemove={(tag) => handleRemove(tag.id)}
      />
    {/if}
  </div>
</FormModal>
