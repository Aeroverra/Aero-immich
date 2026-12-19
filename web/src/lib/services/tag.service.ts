import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import TagCreateModal from '#lib/modals/TagCreateModal.svelte';
import TagEditModal from '#lib/modals/TagEditModal.svelte';
import { executeMutation, queryClient } from '#lib/queries/client.ts';
import { getCustomViewsQuery } from '#lib/queries/custom-view.query.ts';
import { deleteTagMutation, updateTagPathMutation } from '#lib/queries/tag.query.ts';
import { Route } from '#lib/route.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { TreeNode } from '#lib/utils/tree-utils.ts';
import type { TagUpdateDto } from '@immich/sdk';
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
