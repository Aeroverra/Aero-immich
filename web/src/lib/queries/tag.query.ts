import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import { findOrFail } from '#lib/utils/array-utils.ts';
import {
  bulkTagAssets,
  bulkUntagAssets,
  deleteTag,
  getAllTags,
  queryTagsForAssets,
  untagAssets,
  updateTag,
  upsertTags,
  type TagUpdateDto,
} from '@immich/sdk';
import { queryOptions } from '@tanstack/svelte-query';

const invalidateTags = () => queryClient.invalidateQueries({ queryKey: QueryKeys.tags() });

export const getAllTagsQuery = () =>
  queryOptions({
    queryKey: QueryKeys.tags(),
    queryFn: ({ signal }) => getAllTags({ signal }),
    // TODO: invalidate from a server websocket event when tags change, then drop staleTime: 0
    staleTime: 0,
  });

export const getTagByIdQuery = (id: string) =>
  queryOptions({
    ...getAllTagsQuery(),
    select: findOrFail(id),
  });

export const upsertTagsMutation = () => asMutation(upsertTags, { onSuccess: invalidateTags });

// upsert cannot hide a tag, so a hidden tag is hidden right after it is created
const createTag = async ({ value, isHidden }: { value: string; isHidden: boolean }) => {
  const [tag] = await upsertTags({ tagUpsertDto: { tags: [value] } });
  return isHidden && !tag.isHidden ? updateTag({ id: tag.id, tagUpdateDto: { isHidden } }) : tag;
};

export const createTagMutation = () => asMutation(createTag, { onSuccess: invalidateTags });

export const updateTagMutation = () => asMutation(updateTag, { onSuccess: invalidateTags });

// a move to a parent path ('' for the top level) creates the parent tags that do not exist yet first
const updateTagPath = async ({
  id,
  parentPath,
  ...dto
}: Omit<TagUpdateDto, 'parentId'> & { id: string; parentPath?: string }) => {
  if (parentPath === undefined) {
    return updateTag({ id, tagUpdateDto: dto });
  }

  const [parent] = parentPath ? await upsertTags({ tagUpsertDto: { tags: [parentPath] } }) : [];
  return updateTag({ id, tagUpdateDto: { ...dto, parentId: parent?.id ?? null } });
};

// settled: a failed move may still have created its new parent tags
export const updateTagPathMutation = () => asMutation(updateTagPath, { onSettled: invalidateTags });

export const deleteTagMutation = () =>
  asMutation(deleteTag, { onSuccess: invalidateTags, meta: { success: { toast: true } } });

export const untagAssetsMutation = () => asMutation(untagAssets);

export const getTagsForAssetsQuery = (assetIds: string[]) =>
  queryOptions({
    queryKey: QueryKeys.tagsForAssets({ assetIds: [...assetIds].sort() }),
    queryFn: ({ signal }) => queryTagsForAssets({ tagsForAssetsDto: { assetIds } }, { signal }),
    gcTime: 0,
  });

const updateAssetTags = async ({
  assetIds,
  tagIds,
  untagIds,
}: {
  assetIds: string[];
  tagIds: string[];
  untagIds: string[];
}) => {
  const { count: taggedCount } =
    tagIds.length > 0 ? await bulkTagAssets({ tagBulkAssetsDto: { assetIds, tagIds } }) : { count: 0 };
  const { count: untaggedCount } =
    untagIds.length > 0 ? await bulkUntagAssets({ tagBulkAssetsDto: { assetIds, tagIds: untagIds } }) : { count: 0 };
  return { taggedCount, untaggedCount };
};

export const updateAssetTagsMutation = () =>
  asMutation(updateAssetTags, {
    onSettled: (_data, _error, [{ assetIds }]) => {
      eventManager.emit('AssetsTag', assetIds);
      void invalidateTags();
    },
    meta: { error: { toast: 'errors.failed_to_tag_assets' } },
  });
