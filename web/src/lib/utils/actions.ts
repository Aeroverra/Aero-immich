import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
import type { TimelineAsset } from '#lib/managers/timeline-manager/types.ts';
import { deleteAssetsMutation } from '#lib/queries/asset.query.ts';
import { executeMutation } from '#lib/queries/client.ts';
import { restoreAssetsMutation } from '#lib/queries/trash.query.ts';
import { type StackResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { t } from 'svelte-i18n';
import { get } from 'svelte/store';

export type OnDelete = (assetIds: string[]) => void;
export type OnUndoDelete = (assets: TimelineAsset[]) => void;
export type OnRestore = (ids: string[]) => void;
export type OnLink = (assets: { still: TimelineAsset; motion: TimelineAsset }) => void;
export type OnUnlink = (assets: { still: TimelineAsset; motion: TimelineAsset }) => void;
export type OnSetVisibility = (ids: string[]) => void;

export const deleteAssets = async (
  force: boolean,
  onAssetDelete: OnDelete,
  assets: TimelineAsset[],
  onUndoDelete: OnUndoDelete | undefined = undefined,
  /** assets stacked below the selected ones that are not in the timeline, deleted and restored along with them */
  stackedAssetIds: string[] = [],
) => {
  const $t = get(t);
  const ids = [...assets.map((a) => a.id), ...stackedAssetIds];
  await executeMutation(deleteAssetsMutation, [{ assetBulkDeleteDto: { ids, force } }], {
    onSuccess: () => {
      onAssetDelete(ids);

      if (force) {
        toastManager.primary(
          { description: $t('assets_permanently_deleted_count', { values: { count: ids.length } }) },
          { timeout: 5000 },
        );
        return;
      }

      // every trash can be undone, also from views that do not know how to put the assets back themselves
      toastManager.primary(
        {
          description: $t('assets_trashed_count', { values: { count: ids.length } }),
          button: (close) => ({
            label: $t('undo'),
            color: 'secondary',
            onclick: () => {
              close();
              void undoDeleteAssets(assets, stackedAssetIds, onUndoDelete);
            },
          }),
        },
        { timeout: UNDO_TOAST_TIMEOUT },
      );
    },
  });
};

/** how long the "Undo" button of a trash toast stays clickable */
export const UNDO_TOAST_TIMEOUT = 8000;

export const undoDeleteAssets = (
  assets: TimelineAsset[],
  stackedAssetIds: string[] = [],
  onUndoDelete?: OnUndoDelete,
) => {
  const ids = [...assets.map((a) => a.id), ...stackedAssetIds];
  return executeMutation(restoreAssetsMutation, [{ bulkIdsDto: { ids } }], {
    onSuccess: () => {
      const restored = assets.map((asset) => ({ ...asset, isTrashed: false }));
      eventManager.emit('AssetsRestore', restored);
      onUndoDelete?.(restored);
      toastManager.primary(get(t)('assets_restored_count', { values: { count: ids.length } }));
    },
  });
};

/**
Update the asset stack state in the asset store based on the provided stack response.
This function updates the stack information so that the icon is shown for the primary asset
and removes the non-primary assets from the timeline.
*/
export function updateStackedAssetInTimeline(timelineManager: TimelineManager, stack: StackResponseDto) {
  timelineManager.update([stack.primaryAssetId], (asset) => {
    asset.stack = {
      id: stack.id,
      primaryAssetId: stack.primaryAssetId,
      assetCount: stack.assets.length,
    };
  });

  timelineManager.removeAssets(
    stack.assets.filter((asset) => asset.id !== stack.primaryAssetId).map((asset) => asset.id),
  );
}
