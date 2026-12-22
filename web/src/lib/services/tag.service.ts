import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import TagCreateModal from '#lib/modals/TagCreateModal.svelte';
import TagEditModal from '#lib/modals/TagEditModal.svelte';
import { executeMutation, queryClient } from '#lib/queries/client.ts';
import { getCustomViewsQuery } from '#lib/queries/custom-view.query.ts';
import { deleteTagMutation } from '#lib/queries/tag.query.ts';
import { Route } from '#lib/route.ts';
import type { TreeNode } from '#lib/utils/tree-utils.ts';
import { modalManager, type ActionItem } from '@immich/ui';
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
