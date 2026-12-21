<script lang="ts">
  import OnEvents from '#lib/components/OnEvents.svelte';
  import TagGroups from '#lib/components/tags/TagGroups.svelte';
  import TagTreePicker from '#lib/components/tags/TagTreePicker.svelte';
  import { rememberRecentTags, tagPicker } from '#lib/components/tags/tag-picker.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { eventManager } from '#lib/managers/event-manager.svelte.ts';
  import { getAssetInfoQuery } from '#lib/queries/asset.query.ts';
  import { createQuery, executeMutation, queryClient } from '#lib/queries/client.ts';
  import { getAllTagsQuery, updateAssetTagsMutation, upsertTagsMutation } from '#lib/queries/tag.query.ts';
  import { resolveAssetStackIds } from '#lib/services/stack-selection.service.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { type AssetResponseDto, type TagResponseDto } from '@immich/sdk';
  import { Button, IconButton, Text } from '@immich/ui';
  import { mdiChevronUp, mdiTagEditOutline, mdiTagPlusOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  interface Props {
    asset: AssetResponseDto;
    isOwner: boolean;
  }

  let { asset = $bindable(), isOwner }: Props = $props();

  const tags = $derived(asset.tags ?? []);
  const tagIds = $derived(new Set(tags.map(({ id }) => id)));
  // loaded when the picker first opens; the panel stays mounted while the viewer moves between assets, and tag
  // changes made anywhere (a new tag, a rename) invalidate the query
  const allTagsQuery = createQuery(() => ({ ...getAllTagsQuery(), enabled: tagPicker.isOpen.current }));
  // requests still running per asset: the asset is read back from the server once they are all done
  const pending: Record<string, number> = {};

  // the viewer can move to another asset while a request runs, so a response only updates the asset it was for.
  // AssetUpdate also gives the viewer (and its cache of assets) the new tags, so going back to the asset shows them
  const refresh = async (id: string) => {
    try {
      const updated = await queryClient.query(getAssetInfoQuery({ id }));
      if ((pending[id] ?? 0) > 0) {
        return;
      }
      if (asset.id === id) {
        asset = updated;
      }
      eventManager.emit('AssetUpdate', updated);
    } catch (error) {
      handleError(error, $t('errors.something_went_wrong'));
    }
  };

  const setTag = async (tag: TagResponseDto, checked: boolean) => {
    const current = asset;
    asset = { ...current, tags: checked ? [...tags, tag] : tags.filter(({ id }) => id !== tag.id) };
    pending[current.id] = (pending[current.id] ?? 0) + 1;
    try {
      // a manual stack (a Video Boost pair, RAW and JPEG) is one item: its tags change together.
      // The mutation tells the viewer (and its cache of assets) that the assets of the stack changed
      const assetIds = await resolveAssetStackIds(current);
      await executeMutation(
        updateAssetTagsMutation,
        [{ assetIds, tagIds: checked ? [tag.id] : [], untagIds: checked ? [] : [tag.id] }],
        { onSuccess: () => checked && rememberRecentTags([tag.id]) },
      );
    } finally {
      pending[current.id] -= 1;
    }
    await refresh(current.id);
  };

  const createTag = async (path: string) => {
    const created = await executeMutation(upsertTagsMutation, [{ tagUpsertDto: { tags: [path] } }]);
    if (created) {
      await setTag(created[0], true);
    }
  };

  const onAssetsTag = async (ids: string[]) => {
    // a change made here reads the asset back itself once its requests are done
    if (ids.includes(asset.id) && (pending[asset.id] ?? 0) === 0) {
      await refresh(asset.id);
    }
  };

  const toggleOpen = () => (tagPicker.isOpen.current = !tagPicker.isOpen.current);
</script>

<OnEvents {onAssetsTag} />

{#if isOwner && !authManager.isSharedLink}
  <section class="mt-4 px-4" data-testid="detail-panel-tags-section">
    <div class="flex h-10 w-full items-center justify-between text-sm">
      <Text color="muted">{$t('tags')}</Text>
      <IconButton
        icon={tagPicker.isOpen.current ? mdiChevronUp : mdiTagEditOutline}
        variant="ghost"
        shape="round"
        color="secondary"
        size="small"
        aria-label={tagPicker.isOpen.current ? $t('done') : $t('edit_tags')}
        aria-expanded={tagPicker.isOpen.current}
        title={tagPicker.isOpen.current ? $t('done') : $t('edit_tags')}
        onclick={toggleOpen}
        data-testid="detail-panel-tags-toggle"
      />
    </div>

    <!-- while editing, the tree shows what the asset carries, so the tag list makes way for the search -->
    {#if tagPicker.isOpen.current}
      <div class="pt-2" data-testid="detail-panel-tags-picker">
        {#if allTagsQuery.data}
          <TagTreePicker
            tags={allTagsQuery.data}
            checkedIds={tagIds}
            onToggle={setTag}
            onCreate={createTag}
            rememberSearch
          />
        {/if}
      </div>
    {:else}
      <section class="pt-2" data-testid="detail-panel-tags">
        {#if tags.length > 0}
          <TagGroups {tags} link onRemove={(tag) => setTag(tag, false)} />
        {:else}
          <Button size="small" variant="ghost" leadingIcon={mdiTagPlusOutline} onclick={toggleOpen}>
            {$t('add_tag')}
          </Button>
        {/if}
      </section>
    {/if}
  </section>
{/if}
