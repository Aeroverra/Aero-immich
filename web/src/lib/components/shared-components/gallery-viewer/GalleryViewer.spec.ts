import GalleryViewer from '#lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
import { AssetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import { toastManager, type ToastButton } from '@immich/ui';
import { afterEach, expect, vi } from 'vitest';
import { userEvent } from 'vitest/browser';

afterEach(() => {
  vi.restoreAllMocks();
});

const viewport = { width: 1200, height: 900 };

const setup = async (data: MockData, count: number, props: { onReload?: () => void } = {}) => {
  const assets = factory.many(count, () => factory.asset({ isTrashed: false }));
  data.addAssets(assets);
  await featureFlagsManager.init();
  const assetInteraction = new AssetMultiSelectManager();
  const primary = vi.spyOn(toastManager, 'primary');
  const screen = await renderWithTooltips(GalleryViewer, { assets, assetInteraction, viewport, ...props });
  const shownIds = () =>
    [...screen.container.querySelectorAll<HTMLElement>('[data-asset]')].map((element) => element.dataset.asset);
  const clickUndo = () => {
    const [item] = primary.mock.calls.at(-1)!;
    const button = (item as { button: (close: () => void) => ToastButton }).button(vi.fn());
    void button.onclick();
  };
  return { assets, assetInteraction, shownIds, clickUndo };
};

test('puts trashed assets back in their places when the trash is undone', async ({ data, api, settle }) => {
  const { assets, assetInteraction, shownIds, clickUndo } = await setup(data, 4);
  const ids = assets.map(({ id }) => id);
  await vi.waitFor(() => expect(shownIds()).toEqual(ids));

  assetInteraction.selectAssets([assets[1], assets[3]].map((asset) => toTimelineAsset(asset)));
  await userEvent.keyboard('{Delete}');

  await vi.waitFor(() => expect(shownIds()).toEqual([ids[0], ids[2]]));
  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [ids[1], ids[3]], force: false } });

  clickUndo();
  await settle();

  await vi.waitFor(() => expect(shownIds()).toEqual(ids));
  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids: [ids[1], ids[3]] } });
});

test('lets the page reload instead when it knows how', async ({ data, api, settle }) => {
  const onReload = vi.fn();
  const { assets, assetInteraction, shownIds, clickUndo } = await setup(data, 2, { onReload });
  const ids = assets.map(({ id }) => id);
  await vi.waitFor(() => expect(shownIds()).toEqual(ids));

  assetInteraction.selectAssets([toTimelineAsset(assets[0])]);
  await userEvent.keyboard('{Delete}');
  await vi.waitFor(() => expect(shownIds()).toEqual([ids[1]]));

  clickUndo();
  await settle();

  await vi.waitFor(() => expect(onReload).toHaveBeenCalledOnce());
  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [ids[0]], force: false } });
  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids: [ids[0]] } });
});

test('ignores assets returning from other views', async ({ data }) => {
  const { assets, shownIds } = await setup(data, 2);
  const ids = assets.map(({ id }) => id);
  await vi.waitFor(() => expect(shownIds()).toEqual(ids));

  assetViewerManager.emit('AssetReturn', factory.asset());

  await expect.poll(shownIds).toEqual(ids);
});
