import { rememberRecentTags } from '#lib/components/tags/tag-picker.svelte.ts';
import { tagChangeConfirmationThreshold } from '#lib/constants.ts';
import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { viewManager } from '#lib/managers/view-manager.svelte.ts';
import TagCreateModal from '#lib/modals/TagCreateModal.svelte';
import TagEditModal from '#lib/modals/TagEditModal.svelte';
import { getAssetInfoQuery } from '#lib/queries/asset.query.ts';
import { executeMutation, queryClient } from '#lib/queries/client.ts';
import { getCustomViewsQuery } from '#lib/queries/custom-view.query.ts';
import { deleteTagMutation, updateAssetTagsMutation, updateTagPathMutation } from '#lib/queries/tag.query.ts';
import { Route } from '#lib/route.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { TreeNode } from '#lib/utils/tree-utils.ts';
import { getViewDeparture } from '#lib/utils/view-departures.ts';
import type { TagResponseDto, TagUpdateDto } from '@immich/sdk';
import { modalManager, toastManager, type ActionItem } from '@immich/ui';
import { mdiPencil, mdiPlus, mdiTrashCanOutline } from '@mdi/js';
import { type MessageFormatter } from 'svelte-i18n';
import { goto } from '$app/navigation';

// a view rule on this tag (or a child, which is deleted with it) silently disappears, so the prompt names those views
const getViewNamesUsingTag = async (tagId: string) => {
  if (!featureFlagsManager.value.customViews) {
    return [];
  }

  try {
    const views = await queryClient.query(getCustomViewsQuery({ tagId }));
    return views.map(({ name }) => name);
  } catch {
    // the list is only a warning
    return [];
  }
};

export const getTagActions = ($t: MessageFormatter, tag: TreeNode) => {
  const Create: ActionItem = {
    title: $t('create_tag'),
    icon: mdiPlus,
    onAction: () => modalManager.show(TagCreateModal, { baseTag: tag }),
  };

  const Update: ActionItem = {
    title: $t('edit_tag'),
    icon: mdiPencil,
    $if: () => tag.path.length > 0,
    onAction: () => modalManager.show(TagEditModal, { tag }),
  };

  const Delete: ActionItem = {
    title: $t('delete_tag'),
    icon: mdiTrashCanOutline,
    $if: () => tag.path.length > 0,
    onAction: async () => {
      const tagId = tag.id;
      if (!tagId) {
        return;
      }

      const prompt = $t('delete_tag_confirmation_prompt', { values: { tagName: tag.value } });
      const views = await getViewNamesUsingTag(tagId);
      await executeMutation(deleteTagMutation, [{ id: tagId }], {
        confirm: {
          title: $t('delete_tag'),
          prompt:
            views.length > 0
              ? `${prompt} ${$t('delete_tag_used_by_views', { values: { count: views.length, views: views.join(', ') } })}`
              : prompt,
          confirmText: $t('delete'),
        },
        onSuccess: () => void goto(Route.tags({ path: tag.parent?.path ?? '' })),
      });
    },
  };

  return { Create, Update, Delete };
};

/** how many assets are looked up at once to find the ones a tag change took out of the view */
const VIEW_CHECK_CONCURRENCY = 6;

/** The assets of [assetIds] the session cannot read anymore, looked up one by one */
const findUnreadableAssets = async (assetIds: string[]) => {
  const unreadable: string[] = [];
  const queue = [...assetIds];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      try {
        await queryClient.query(getAssetInfoQuery({ id }));
      } catch {
        unreadable.push(id);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(VIEW_CHECK_CONCURRENCY, queue.length) }, worker));
  return unreadable;
};

/**
A tag change can take assets out of the view the session sees, like adding a tag the view excludes. Those assets
leave the selection, and what is on screen reloads the way it does when the view changes, so they disappear from the
page instead of staying behind as assets the server refuses to read.
*/
export const removeAssetsLeavingView = async (
  assetIds: string[],
  tags: TagResponseDto[],
  changes: { addIds: string[]; removeIds: string[] },
) => {
  const departure = getViewDeparture(viewManager.active.view, tags, changes);
  if (departure === 'none') {
    return;
  }

  const changed = new Set(assetIds);
  const selected = assetMultiSelectManager.assets.filter(({ id }) => changed.has(id)).map(({ id }) => id);
  let leaving = departure === 'all' ? assetIds : [];
  if (departure === 'unknown') {
    try {
      leaving = await findUnreadableAssets(selected);
    } catch (error) {
      console.warn('Could not check which assets left the view', error);
    }
  }
  if (leaving.length === 0) {
    return;
  }

  for (const id of leaving) {
    assetMultiSelectManager.removeAssetFromMultiselectGroup(id);
  }
  privateModeManager.invalidate();
};

/**
Adds the tags [addIds] to every asset of [assetIds] and takes the tags [removeIds] off every one of them: the save of
the pinned tags in the selection bar, like the save of the tag dialog. [tags] are the tags of the user, to tell whether
the change takes assets out of the view the session sees. Resolves to whether the tags were saved.
*/
export const handleTagAssetsChanges = async ({
  assetIds,
  addIds,
  removeIds,
  tags,
}: {
  assetIds: string[];
  addIds: string[];
  removeIds: string[];
  tags: TagResponseDto[];
}) => {
  const $t = await getFormatter();
  const result = await executeMutation(updateAssetTagsMutation, [{ assetIds, tagIds: addIds, untagIds: removeIds }], {
    confirm:
      assetIds.length > tagChangeConfirmationThreshold
        ? { prompt: $t('modify_tags_confirmation', { values: { count: assetIds.length } }) }
        : undefined,
  });
  if (!result) {
    return false;
  }

  rememberRecentTags(addIds);
  if (result.taggedCount) {
    toastManager.primary($t('tagged_assets', { values: { count: result.taggedCount } }));
  }
  if (result.untaggedCount) {
    toastManager.primary($t('removed_tagged_assets', { values: { count: result.untaggedCount } }));
  }
  await removeAssetsLeavingView(assetIds, tags, { addIds, removeIds });
  return true;
};
/** The parts of a tag path the user typed, without stray slashes or spaces around them */
export const parseTagPath = (path: string) =>
  path
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

const isInSubtree = (tag: TreeNode, path: string) => path === tag.path || path.startsWith(`${tag.path}/`);

/**
Saves a tag under a full path: a different parent path moves the tag (and its children) under that parent, creating
the parent tags that do not exist yet, and a plain name keeps it where it is. When the tag on screen ([currentPath])
is the saved tag or one of its children, the page follows it to its new path. Resolves to true once saved.
*/
export const handleUpdateTagPath = async (
  tag: TreeNode,
  path: string,
  { currentPath, ...dto }: Omit<TagUpdateDto, 'name' | 'parentId'> & { currentPath?: string } = {},
) => {
  const $t = await getFormatter();
  const tagId = tag.id;
  if (!tagId) {
    return false;
  }

  const parts = parseTagPath(path);
  const name = parts.at(-1);
  if (!name) {
    toastManager.danger($t('errors.tag_name_required'));
    return false;
  }

  const parentPath = parts.slice(0, -1).join('/');
  const moved = parentPath !== (tag.parent?.path ?? '');
  if (moved && isInSubtree(tag, parentPath)) {
    toastManager.danger($t('errors.tag_move_into_itself'));
    return false;
  }

  let saved = false;
  await executeMutation(updateTagPathMutation, [{ id: tagId, ...dto, name, ...(moved && { parentPath }) }], {
    onSuccess: (updated) => {
      saved = true;
      toastManager.primary($t('tag_updated', { values: { tag: updated.value } }));
      if (currentPath !== undefined && isInSubtree(tag, currentPath) && updated.value !== tag.path) {
        void goto(Route.tags({ path: updated.value + currentPath.slice(tag.path.length) }));
      }
    },
  });

  return saved;
};

/** Moves a tag dragged in the tag tree under [target], or to the top level for the tree root, after a confirmation */
export const handleMoveTag = async (
  tag: TreeNode,
  target: TreeNode,
  { currentPath }: { currentPath?: string } = {},
) => {
  const $t = await getFormatter();

  if (target.path === (tag.parent?.path ?? '') || isInSubtree(tag, target.path)) {
    return false;
  }

  const confirmed = await modalManager.showDialog({
    title: target.path
      ? $t('tag_move_confirm', { values: { tag: tag.value, parent: target.path } })
      : $t('tag_move_to_top_level_confirm', { values: { tag: tag.value } }),
    prompt: $t('tag_move_confirm_description'),
    confirmText: $t('move_to'),
    confirmColor: 'primary',
  });
  if (!confirmed) {
    return false;
  }

  return handleUpdateTagPath(tag, target.path ? `${target.path}/${tag.value}` : tag.value, { currentPath });
};
