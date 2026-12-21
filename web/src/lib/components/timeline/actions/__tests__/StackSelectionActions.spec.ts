import DeleteAssetsAction from '#lib/components/timeline/actions/DeleteAssetsAction.svelte';
import DownloadAction from '#lib/components/timeline/actions/DownloadAction.svelte';
import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import AssetDeleteConfirmModal from '#lib/modals/AssetDeleteConfirmModal.svelte';
import AssetPeopleModal from '#lib/modals/AssetPeopleModal.svelte';
import AssetTagModal from '#lib/modals/AssetTagModal.svelte';
import StackSelectionModal from '#lib/modals/StackSelectionModal.svelte';
import { getAssetBulkActions } from '#lib/services/asset.service.ts';
import { UNDO_TOAST_TIMEOUT } from '#lib/utils/actions.ts';
import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import { AssetVisibility, StackActionMode, StackSource } from '@immich/sdk';
import { modalManager, toastManager, type ActionItem } from '@immich/ui';
import { afterEach, expect, vi, type MockInstance } from 'vitest';
import { page } from 'vitest/browser';

afterEach(() => {
  assetMultiSelectManager.clear();
  vi.restoreAllMocks();
});

const $t = ((key: string) => key) as never;

/**
an automatic stack of three assets and a plain asset, selected as the timeline shows them (the stack by its primary
asset); only automatic stacks ask, a manual stack is always acted on as a whole
*/
const setup = async (data: MockData, mode = StackActionMode.Ask) => {
  data.setPreferences(factory.preferences({ stackActions: { mode }, tags: { enabled: true, sidebarWeb: false } }));
  await authManager.load();

  const stackAssets = factory.many(3, () => factory.asset());
  const plain = factory.asset();
  data.addAssets([...stackAssets, plain]);
  data.addStacks(factory.stack({ assets: stackAssets, source: StackSource.Auto }));

  const selection = [toTimelineAsset(stackAssets[0]), toTimelineAsset(plain)];
  assetMultiSelectManager.selectAssets(selection);

  const [primaryId, ...memberIds] = stackAssets.map(({ id }) => id);
  return { selection, selectedIds: [primaryId, plain.id], memberIds };
};

/** answers the stack prompt, every other modal is confirmed */
const chooseInDialog = (includeStacked: boolean) =>
  vi
    .spyOn(modalManager, 'show')
    .mockImplementation((...[component]) =>
      Promise.resolve((component === StackSelectionModal ? { includeStacked, remember: false } : true) as never),
    );

const run = (action: ActionItem) => action.onAction?.({ action } as never);

test('favorites only the top items when asked to', async ({ data, api, settle }) => {
  const { selectedIds } = await setup(data);
  const show = chooseInDialog(false);

  await run(getAssetBulkActions($t).Favorite);
  await settle();

  expect(show).toHaveBeenCalledWith(StackSelectionModal, { stackCount: 1 });
  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids: selectedIds, isFavorite: true } });
});

test('favorites the stacked items too when asked to', async ({ data, api, settle }) => {
  const { selectedIds, memberIds } = await setup(data);
  chooseInDialog(true);

  await run(getAssetBulkActions($t).Favorite);
  await settle();

  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids: [...selectedIds, ...memberIds], isFavorite: true } });
});

test('does nothing when the dialog is closed', async ({ data, api, settle }) => {
  await setup(data);
  vi.spyOn(modalManager, 'show').mockResolvedValue(undefined as never);

  await run(getAssetBulkActions($t).Favorite);
  await settle();

  expect(api.updateAssets).not.toHaveBeenCalled();
  expect(assetMultiSelectManager.selectionActive).toBe(true);
});

test('tags the stacked items with a remembered choice without asking', async ({ data }) => {
  const { selectedIds, memberIds } = await setup(data, StackActionMode.Stack);
  const show = vi.spyOn(modalManager, 'show').mockResolvedValue(false as never);

  await run(getAssetBulkActions($t).Tag);

  expect(show).toHaveBeenCalledExactlyOnceWith(AssetTagModal, { assetIds: [...selectedIds, ...memberIds] });
});

test('offers editing people on owned assets while people are turned on', async ({ data }) => {
  await setup(data);
  expect(getAssetBulkActions($t).AddPeople.$if?.()).toBe(true);

  authManager.setPreferences(factory.preferences({ people: { ...factory.preferences().people, enabled: false } }));
  expect(getAssetBulkActions($t).AddPeople.$if?.()).toBe(false);
});

test('adds people to the stacked items with a remembered choice without asking', async ({ data }) => {
  const { selectedIds, memberIds } = await setup(data, StackActionMode.Stack);
  const show = vi.spyOn(modalManager, 'show').mockResolvedValue(true as never);

  await run(getAssetBulkActions($t).AddPeople);

  expect(show).toHaveBeenCalledExactlyOnceWith(AssetPeopleModal, { assetIds: [...selectedIds, ...memberIds] });
  expect(assetMultiSelectManager.selectionActive).toBe(false);
});

test('does not ask for a selection without stacks', async ({ data, api }) => {
  await setup(data);
  const plain = factory.asset();
  data.addAssets(plain);
  assetMultiSelectManager.clear();
  assetMultiSelectManager.selectAssets([toTimelineAsset(plain)]);
  const show = vi.spyOn(modalManager, 'show').mockResolvedValue(false as never);

  await run(getAssetBulkActions($t).Tag);

  expect(show).toHaveBeenCalledExactlyOnceWith(AssetTagModal, { assetIds: [plain.id] });
  expect(api.getStack).not.toHaveBeenCalled();
});

test('archives and restores the stacked items along with the selection', async ({ data, api, settle }) => {
  const { selectedIds, memberIds } = await setup(data);
  chooseInDialog(true);
  const primary = vi.spyOn(toastManager, 'primary');
  const ids = [...selectedIds, ...memberIds];

  await run(getAssetBulkActions($t).Archive);
  await settle();

  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids, visibility: AssetVisibility.Archive } });

  const { button } = primary.mock.calls[0][0] as { button: (close: () => void) => { onclick: () => void } };
  button(vi.fn()).onclick();
  await settle();

  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids, visibility: AssetVisibility.Timeline } });
});

test('downloads a single stack with its stacked items as an archive', async ({ data, api, settle }) => {
  const { selection, memberIds } = await setup(data);
  const [primary] = selection;
  assetMultiSelectManager.clear();
  assetMultiSelectManager.selectAssets([primary]);
  chooseInDialog(true);
  api.on({ getDownloadInfo: () => ({ json: { totalSize: 0, archives: [] } }) });

  await renderWithTooltips(DownloadAction, {});
  await page.getByRole('button', { name: 'download', exact: true }).click();
  await settle();

  expect(api.getDownloadInfo).toHaveBeenCalledWith({
    body: expect.objectContaining({ assetIds: [primary.id, ...memberIds] }),
  });
  expect(api.getAssetInfo).not.toHaveBeenCalled();
});

type TrashToast = { description: string; button?: (close: () => void) => { label: string; onclick: () => void } };

/** the trash toast, its options, and a click on its undo button the way @immich/ui does it */
const lastTrashToast = (primary: MockInstance<typeof toastManager.primary>) => {
  const [item, options] = primary.mock.calls.at(-1)!;
  const { description, button } = item as TrashToast;
  const clickUndo = () => {
    const close = vi.fn();
    const undo = button?.(close);
    expect(undo?.label).toBe('undo');
    undo?.onclick();
    return close;
  };
  return { description, options, hasUndo: button !== undefined, clickUndo };
};

const restoredToast = (primary: MockInstance<typeof toastManager.primary>) =>
  vi.waitFor(() => expect(primary).toHaveBeenLastCalledWith('assets_restored_count'));

test('trashes and restores the stacked items along with the selection', async ({ data, api, settle }) => {
  const { selection, selectedIds, memberIds } = await setup(data);
  const show = chooseInDialog(true);
  const primary = vi.spyOn(toastManager, 'primary');
  const onAssetDelete = vi.fn();
  const onUndoDelete = vi.fn();
  const onRestore = vi.fn();
  const unsubscribe = eventManager.on({ AssetsRestore: onRestore });
  const ids = [...selectedIds, ...memberIds];

  await renderWithTooltips(DeleteAssetsAction, { onAssetDelete, onUndoDelete });
  await page.getByRole('button', { name: 'delete', exact: true }).click();
  await settle();

  expect(show).toHaveBeenCalledExactlyOnceWith(StackSelectionModal, { stackCount: 1 });
  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids, force: false } });
  expect(onAssetDelete).toHaveBeenCalledWith(ids);
  expect(assetMultiSelectManager.selectionActive).toBe(false);

  const toast = lastTrashToast(primary);
  expect(toast.description).toBe('assets_trashed_count');
  expect(toast.options).toEqual({ timeout: UNDO_TOAST_TIMEOUT });
  const close = toast.clickUndo();
  await settle();
  await restoredToast(primary);
  unsubscribe();

  expect(close).toHaveBeenCalledOnce();
  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids } });
  // the views get back what they showed: the selection, with the stack still on its primary asset
  const restored = selection.map((asset) => ({ ...asset, isTrashed: false }));
  expect(onRestore).toHaveBeenCalledExactlyOnceWith(restored);
  expect(onUndoDelete).toHaveBeenCalledExactlyOnceWith(restored);
});

test('undoes a trash of only the top items, also in a view without an undo handler', async ({ data, api, settle }) => {
  const { selectedIds } = await setup(data);
  chooseInDialog(false);
  const primary = vi.spyOn(toastManager, 'primary');

  await renderWithTooltips(DeleteAssetsAction, { onAssetDelete: vi.fn() });
  await page.getByRole('button', { name: 'delete', exact: true }).click();
  await settle();

  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: selectedIds, force: false } });

  lastTrashToast(primary).clickUndo();
  await settle();
  await restoredToast(primary);

  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids: selectedIds } });
});

test('permanently deletes the stacked items too, without an undo', async ({ data, api, settle }) => {
  const { selectedIds, memberIds } = await setup(data);
  const show = chooseInDialog(true);
  const primary = vi.spyOn(toastManager, 'primary');
  const onAssetDelete = vi.fn();
  const ids = [...selectedIds, ...memberIds];

  await renderWithTooltips(DeleteAssetsAction, { onAssetDelete, onUndoDelete: vi.fn(), force: true });
  await page.getByRole('button', { name: 'permanently_delete', exact: true }).click();
  await settle();

  expect(show).toHaveBeenCalledWith(AssetDeleteConfirmModal, { size: ids.length });
  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids, force: true } });
  expect(onAssetDelete).toHaveBeenCalledWith(ids);

  const toast = lastTrashToast(primary);
  expect(toast.description).toBe('assets_permanently_deleted_count');
  expect(toast.hasUndo).toBe(false);
});
