import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { UNDO_TOAST_TIMEOUT, deleteAssets } from '#lib/utils/actions.ts';
import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { toastManager, type ToastButton } from '@immich/ui';
import { afterEach, expect, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

type ToastItem = { description: string; button?: ToastButton | ((close: () => void) => ToastButton) };

const addAssets = (data: MockData, count: number) => {
  const assets = factory.many(count, () => factory.asset({ isTrashed: false }));
  data.addAssets(assets);
  return assets.map((asset) => toTimelineAsset(asset));
};

const spyOnToasts = () => {
  const primary = vi.spyOn(toastManager, 'primary');
  const lastToast = () => {
    const [item, options] = primary.mock.calls.at(-1)!;
    return { item: item as ToastItem, options };
  };
  return { primary, lastToast };
};

/** clicks the toast's button the way @immich/ui does, returning whether the toast asked to close */
const clickUndo = (item: ToastItem) => {
  const close = vi.fn();
  const button = typeof item.button === 'function' ? item.button(close) : item.button;
  expect(button?.label).toBe('undo');
  void button?.onclick();
  return close;
};

test('offers an undo for every trash, even when the view passes no undo handler', async ({ data, api, settle }) => {
  const assets = addAssets(data, 2);
  const ids = assets.map(({ id }) => id);
  const onAssetDelete = vi.fn();
  const { primary, lastToast } = spyOnToasts();

  await deleteAssets(false, onAssetDelete, assets);

  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids, force: false } });
  expect(onAssetDelete).toHaveBeenCalledWith(ids);

  const { item, options } = lastToast();
  expect(item.description).toBe('assets_trashed_count');
  expect(options).toEqual({ timeout: UNDO_TOAST_TIMEOUT });

  const close = clickUndo(item);
  await settle();

  expect(close).toHaveBeenCalledOnce();
  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids } });
  await vi.waitFor(() => expect(primary).toHaveBeenLastCalledWith('assets_restored_count'));
});

test('restores the stacked items too and hands the restored assets back to the view', async ({ data, api, settle }) => {
  const [asset, ...members] = addAssets(data, 3);
  const memberIds = members.map(({ id }) => id);
  const onUndoDelete = vi.fn();
  const onRestore = vi.fn();
  const unsubscribe = eventManager.on({ AssetsRestore: onRestore });
  const { primary, lastToast } = spyOnToasts();

  await deleteAssets(false, vi.fn(), [asset], onUndoDelete, memberIds);
  clickUndo(lastToast().item);
  await settle();
  await vi.waitFor(() => expect(primary).toHaveBeenLastCalledWith('assets_restored_count'));
  unsubscribe();

  const ids = [asset.id, ...memberIds];
  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids, force: false } });
  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids } });
  const restored = [{ ...asset, isTrashed: false }];
  expect(onRestore).toHaveBeenCalledExactlyOnceWith(restored);
  expect(onUndoDelete).toHaveBeenCalledExactlyOnceWith(restored);
});

test('has no undo for a permanent delete', async ({ data, api }) => {
  const assets = addAssets(data, 1);
  const { lastToast } = spyOnToasts();

  await deleteAssets(true, vi.fn(), assets, vi.fn());

  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [assets[0].id], force: true } });
  const { item } = lastToast();
  expect(item.description).toBe('assets_permanently_deleted_count');
  expect(item.button).toBeUndefined();
});

test('does not touch the trash when nobody clicks undo', async ({ data, api, settle }) => {
  const assets = addAssets(data, 1);
  const { lastToast } = spyOnToasts();

  await deleteAssets(false, vi.fn(), assets, vi.fn());
  await settle();

  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [assets[0].id], force: false } });
  expect(lastToast().item.button).toBeDefined();
  expect(api.restoreAssets).not.toHaveBeenCalled();
});

test('reports a failed restore and leaves the view alone', async ({ data, api, logger, settle }) => {
  api.on({ restoreAssets: () => ({ status: 500, json: { message: 'Failed', statusCode: 500 } }) });
  const assets = addAssets(data, 1);
  const ids = [assets[0].id];
  const onUndoDelete = vi.fn();
  const onRestore = vi.fn();
  const unsubscribe = eventManager.on({ AssetsRestore: onRestore });
  const danger = vi.spyOn(toastManager, 'danger');
  const { lastToast } = spyOnToasts();

  await deleteAssets(false, vi.fn(), assets, onUndoDelete);
  clickUndo(lastToast().item);
  await settle();
  await vi.waitFor(() => expect(danger).toHaveBeenCalled());
  unsubscribe();

  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids, force: false } });
  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids } });
  expect(logger.error).toHaveBeenCalledWith(/\[handleError\].*500/);
  expect(onUndoDelete).not.toHaveBeenCalled();
  expect(onRestore).not.toHaveBeenCalled();
});
