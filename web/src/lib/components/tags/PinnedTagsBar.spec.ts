import PinnedTagsBar from '#lib/components/tags/PinnedTagsBar.svelte';
import { tagPicker } from '#lib/components/tags/tag-picker.svelte.ts';
import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { viewManager } from '#lib/managers/view-manager.svelte.ts';
import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import type { CustomViewResponseDto } from '@immich/sdk';
import { modalManager, toastManager } from '@immich/ui';
import { afterEach, expect, vi } from 'vitest';
import { page } from 'vitest/browser';

const tagValues = ['Food', 'Food/Dessert', 'Food/Dessert/Cake', 'Food/Fruit', 'Travel'];
const tags = Object.fromEntries(
  tagValues.map((value) => [value, factory.tag({ id: crypto.randomUUID(), value, name: value.split('/').at(-1) })]),
);
const { Food: food, 'Food/Dessert/Cake': cake, 'Food/Fruit': fruit, Travel: travel } = tags;

const chipButton = (value: string) => page.getByTitle(value, { exact: true });
const chip = (value: string) => page.getByTestId('pinned-tag').filter({ has: chipButton(value) });
const unpin = (value: string) => chip(value).getByRole('button', { name: 'tag_unpin' });
const save = () => page.getByTestId('pinned-tags-save');

afterEach(() => {
  assetMultiSelectManager.clear();
  viewManager.reset();
  vi.restoreAllMocks();
});

/**
the assets a, b and c, selected: all carry Cake, one carries Fruit, none carries Travel. Cake, Fruit and Travel are
pinned, and so is a tag that was deleted
*/
const setup = async (data: MockData, count = 3) => {
  data.setPreferences(factory.preferences({ tags: { enabled: true, sidebarWeb: false } }));
  await authManager.load();
  data.addTags(Object.values(tags));
  const assets = Array.from({ length: count }, (_, index) => factory.asset({ id: `asset-${index}` }));
  data.addAssets(assets);
  const assetIds = assets.map(({ id }) => id);
  data.tagAssets(assetIds, [cake.id]);
  data.tagAssets([assetIds[0]], [fruit.id]);
  tagPicker.recent.current = [];
  tagPicker.pinned.current = [cake.id, fruit.id, travel.id, 'deleted'];
  assetMultiSelectManager.selectAssets(assets.map((asset) => toTimelineAsset(asset)));
  await renderWithTooltips(PinnedTagsBar, {});
  await expect.element(chip(cake.value)).toHaveAttribute('data-coverage', 'all');
  return { assets, assetIds };
};

const setView = (view: Partial<CustomViewResponseDto>) => {
  viewManager.active = { viewId: 'view-id', expiresAt: null, view: factory.customView({ id: 'view-id', ...view }) };
  return vi.spyOn(privateModeManager, 'invalidate').mockReturnValue();
};

test('shows the pinned tags by name with whether all, some or none of the selection carry them', async ({
  api,
  data,
}) => {
  const { assetIds } = await setup(data);

  await expect.element(chip(fruit.value)).toHaveAttribute('data-coverage', 'some');
  await expect.element(chip(travel.value)).toHaveAttribute('data-coverage', 'none');
  await expect.element(chipButton(cake.value)).toHaveTextContent('Cake');
  await expect.element(chipButton(fruit.value)).toHaveAccessibleName('tag_pinned_some');
  expect(api.queryTagsForAssets).toHaveBeenCalledWith({ body: { assetIds } });
  // the pin of a deleted tag is forgotten
  expect(tagPicker.pinned.current).toEqual([cake.id, fruit.id, travel.id]);
  await expect.element(save()).not.toBeInTheDocument();
});

test('stages changes on several chips and saves them all at once', async ({ api, data, settle }) => {
  const { assetIds } = await setup(data);

  await chipButton(cake.value).click();
  await chipButton(travel.value).click();
  await chipButton(fruit.value).click();
  await expect.element(chip(cake.value)).toHaveAttribute('data-change', 'remove');
  await expect.element(chip(travel.value)).toHaveAttribute('data-change', 'add');
  await expect.element(chip(fruit.value)).toHaveAttribute('data-change', 'add');
  expect(api.bulkTagAssets).not.toHaveBeenCalled();

  const onAssetsTag = vi.fn();
  const unsubscribe = eventManager.on({ AssetsTag: onAssetsTag });
  await save().click();
  await settle();
  unsubscribe();

  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [travel.id, fruit.id] } });
  expect(api.bulkUntagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [cake.id] } });
  expect(onAssetsTag).toHaveBeenCalledWith(assetIds);
  expect(tagPicker.recent.current).toEqual([travel.id, fruit.id]);
  // the selection is cleared, which closes the selection bar, and the staged changes are gone
  expect(assetMultiSelectManager.assets).toHaveLength(0);
  await expect.element(save()).not.toBeInTheDocument();
  await expect.element(chip(travel.value)).not.toHaveAttribute('data-change');
});

test('cycles a tag some assets carry through add, take off and unchanged', async ({ data }) => {
  await setup(data);
  await expect.element(chip(fruit.value)).toHaveAttribute('data-coverage', 'some');

  await chipButton(fruit.value).click();
  await expect.element(chip(fruit.value)).toHaveAttribute('data-change', 'add');
  await chipButton(fruit.value).click();
  await expect.element(chip(fruit.value)).toHaveAttribute('data-change', 'remove');
  await chipButton(fruit.value).click();
  await expect.element(chip(fruit.value)).not.toHaveAttribute('data-change');
  await expect.element(save()).not.toBeInTheDocument();
});

test('discards the staged changes', async ({ api, data }) => {
  await setup(data);

  await chipButton(travel.value).click();
  await page.getByRole('button', { name: 'tag_pinned_discard' }).click();

  await expect.element(chip(travel.value)).not.toHaveAttribute('data-change');
  expect(api.bulkTagAssets).not.toHaveBeenCalled();
});

test('keeps the staged changes when the selection changes and counts the new selection', async ({ api, data }) => {
  const { assetIds } = await setup(data);
  await chipButton(travel.value).click();

  const added = factory.asset({ id: 'asset-added' });
  data.addAssets(added);
  assetMultiSelectManager.selectAsset(toTimelineAsset(added));

  await expect.element(chip(cake.value)).toHaveAttribute('data-coverage', 'some');
  expect(api.queryTagsForAssets).toHaveBeenCalledWith({ body: { assetIds: [...assetIds, added.id] } });
  await expect.element(chip(travel.value)).toHaveAttribute('data-change', 'add');
});

test('unpins a tag from the bar', async ({ data }) => {
  await setup(data);

  await unpin(travel.value).click();

  expect(tagPicker.pinned.current).toEqual([cake.id, fruit.id]);
  expect(page.getByTestId('pinned-tag').elements()).toHaveLength(2);
});

test('shows nothing without pinned tags', async ({ api, data, settle }) => {
  data.setPreferences(factory.preferences({ tags: { enabled: true, sidebarWeb: false } }));
  await authManager.load();
  data.addTags(Object.values(tags));
  tagPicker.pinned.current = [];
  assetMultiSelectManager.selectAssets([factory.timelineAsset({ id: 'asset-id' })]);
  await renderWithTooltips(PinnedTagsBar, {});
  await settle();

  expect(api.getAllTags).toHaveBeenCalled();
  await expect.element(page.getByTestId('pinned-tags-bar')).not.toBeInTheDocument();
  expect(api.queryTagsForAssets).not.toHaveBeenCalled();
});

test('keeps the chips usable without an error when the counts fail', async ({ api, data }) => {
  data.setPreferences(factory.preferences({ tags: { enabled: true, sidebarWeb: false } }));
  await authManager.load();
  data.addTags(Object.values(tags));
  api.on({ queryTagsForAssets: () => ({ status: 500, json: { message: 'Failed', statusCode: 500 } }) });
  tagPicker.pinned.current = [travel.id];
  assetMultiSelectManager.selectAssets([factory.timelineAsset({ id: 'asset-id' })]);
  const danger = vi.spyOn(toastManager, 'danger');
  await renderWithTooltips(PinnedTagsBar, {});

  await vi.waitFor(() => expect(api.queryTagsForAssets).toHaveBeenCalled());
  await expect.element(chipButton(travel.value)).toBeEnabled();
  expect(danger).not.toHaveBeenCalled();
});

test('asks before changing the tags of many assets, and keeps the changes when declined', async ({ api, data }) => {
  const showDialog = vi
    .spyOn(modalManager, 'showDialog')
    .mockReturnValueOnce(Promise.resolve(false) as ReturnType<typeof modalManager.showDialog>);
  await setup(data, 41);

  await chipButton(travel.value).click();
  await save().click();

  await vi.waitFor(() => expect(showDialog).toHaveBeenCalledExactlyOnceWith({ prompt: 'modify_tags_confirmation' }));
  expect(api.bulkTagAssets).not.toHaveBeenCalled();
  await expect.element(chip(travel.value)).toHaveAttribute('data-change', 'add');
  expect(assetMultiSelectManager.assets).toHaveLength(41);
});

test('takes the assets a saved tag moved out of the view off the selection and reloads the page', async ({
  api,
  data,
  settle,
}) => {
  const invalidate = setView({ includeAll: true, excludeTagIds: [food.id] });
  const { assetIds } = await setup(data);

  await chipButton(travel.value).click();
  await chipButton(fruit.value).click();
  await save().click();
  await settle();

  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [travel.id, fruit.id] } });
  expect(assetMultiSelectManager.assets).toHaveLength(0);
  expect(invalidate).toHaveBeenCalledOnce();
  expect(api.getAssetInfo).not.toHaveBeenCalled();
});

test('looks up which assets left a view that only shows a tag that was taken off', async ({ api, data, settle }) => {
  const invalidate = setView({ includeAll: false, includeTagIds: [food.id] });
  const { assetIds } = await setup(data);
  // only the first asset still carries a tag below Food once Cake is taken off
  api.on({
    getAssetInfo: ({ params }) =>
      params.id === assetIds[0]
        ? { json: data.getAsset(params.id)! }
        : { status: 400, json: { message: 'Not found or no asset.read access', statusCode: 400 } },
  });

  await chipButton(cake.value).click();
  await save().click();
  await settle();

  expect(api.bulkUntagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [cake.id] } });
  for (const id of assetIds) {
    expect(api.getAssetInfo).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ id }) }));
  }
  expect(invalidate).toHaveBeenCalledOnce();
  expect(assetMultiSelectManager.assets).toHaveLength(0);
});

test('clears the selection after saving without a reload when the saved tags do not touch the view', async ({
  api,
  data,
  settle,
}) => {
  const invalidate = setView({ includeAll: true, excludeTagIds: [food.id] });
  const { assetIds } = await setup(data);

  await chipButton(travel.value).click();
  await save().click();
  await settle();

  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [travel.id] } });
  expect(assetMultiSelectManager.assets).toHaveLength(0);
  expect(invalidate).not.toHaveBeenCalled();
  expect(api.getAssetInfo).not.toHaveBeenCalled();
});
