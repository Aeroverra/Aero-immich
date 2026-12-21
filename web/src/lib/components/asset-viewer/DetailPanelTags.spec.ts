import DetailPanelTags from '#lib/components/asset-viewer/DetailPanelTags.svelte';
import { tagPicker, tagPickerSearch } from '#lib/components/tags/tag-picker.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import { StackSource } from '@immich/sdk';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

const search = () => page.getByLabelText('search_or_create_tags');
const row = (name: string) => page.getByRole('treeitem').filter({ hasText: name });

beforeEach(() => {
  tagPicker.isOpen.current = false;
  tagPicker.expanded.current = [];
  tagPicker.recent.current = [];
  tagPickerSearch.query = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** a Video Boost pair, a manual stack the user handles as one item, tagged Food/Dessert/Cake */
const setup = async (data: MockData) => {
  data.setPreferences(factory.preferences({ tags: { enabled: true, sidebarWeb: false } }));
  await authManager.load();

  const [food, dessert, cake, drinks, trip] = data.upsertTags([
    'Food',
    'Food/Dessert',
    'Food/Dessert/Cake',
    'Food/Drinks',
    'Trip',
  ]);
  const video = factory.asset({ tags: [cake] });
  const boosted = factory.asset();
  data.addStacks(factory.stack({ assets: [video, boosted], source: StackSource.Manual }));

  return { video, boosted, food, dessert, cake, drinks, trip };
};

test('shows tags under their parent path with short names', async ({ data }) => {
  const { video } = await setup(data);

  await renderWithTooltips(DetailPanelTags, { asset: video, isOwner: true });

  await expect.element(page.getByText('Food › Dessert')).toBeVisible();
  await expect.element(page.getByRole('link', { name: 'Cake' })).toHaveAttribute('title', 'Food/Dessert/Cake');
});

test('removes a tag from the whole manual stack', async ({ data, api, settle }) => {
  const { video, boosted, cake } = await setup(data);
  await renderWithTooltips(DetailPanelTags, { asset: video, isOwner: true });

  await page.getByRole('button', { name: 'remove_tag' }).click();
  await settle();

  expect(api.bulkUntagAssets).toHaveBeenCalledWith({ body: { assetIds: [video.id, boosted.id], tagIds: [cake.id] } });
  await expect.element(page.getByRole('link', { name: 'Cake' })).not.toBeInTheDocument();
});

test('tags the whole stack from the tree and keeps the tree as it was on the next asset', async ({
  data,
  api,
  settle,
}) => {
  const { video, boosted, food, drinks } = await setup(data);
  const { rerender } = await renderWithTooltips(DetailPanelTags, { asset: video, isOwner: true });

  await page.getByTestId('detail-panel-tags-toggle').click();
  await row('Food').getByRole('button', { name: 'expand' }).click();
  await expect.element(row('Drinks')).toBeVisible();

  await page.getByLabelText('Drinks', { exact: true }).click();
  await settle();
  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds: [video.id, boosted.id], tagIds: [drinks.id] } });
  expect(tagPicker.recent.current).toEqual([drinks.id]);

  const next = factory.asset({ tags: [] });
  data.addAssets(next);
  await rerender({ component: DetailPanelTags, componentProps: { asset: next, isOwner: true } });

  await expect.element(page.getByTestId('tag-tree-picker')).toBeVisible();
  await expect.element(row('Drinks')).toBeVisible();
  expect(tagPicker.expanded.current).toEqual([food.id]);
});

test('gives the viewer the new tags, so going back to the asset shows them', async ({ data, api, settle }) => {
  const { video, boosted, cake } = await setup(data);
  const emit = vi.spyOn(eventManager, 'emit');
  await renderWithTooltips(DetailPanelTags, { asset: video, isOwner: true });

  await page.getByRole('button', { name: 'remove_tag' }).click();
  await settle();

  expect(api.bulkUntagAssets).toHaveBeenCalledWith({ body: { assetIds: [video.id, boosted.id], tagIds: [cake.id] } });
  // the viewer and its cache of assets drop their copies of every asset of the stack
  expect(emit).toHaveBeenCalledWith('AssetsTag', [video.id, boosted.id]);
  await vi.waitFor(() =>
    expect(emit).toHaveBeenCalledWith('AssetUpdate', expect.objectContaining({ id: video.id, tags: [] })),
  );
});

test('keeps the search when the viewer closes and opens another asset', async ({ data }) => {
  const { video, boosted } = await setup(data);
  tagPicker.isOpen.current = true;
  const { unmount } = await renderWithTooltips(DetailPanelTags, { asset: video, isOwner: true });
  await search().fill('dri');
  await unmount();

  await renderWithTooltips(DetailPanelTags, { asset: boosted, isOwner: true });

  await expect.element(search()).toHaveValue('dri');
  await expect.element(row('Drinks')).toBeVisible();
});

test('Escape leaves the search without clearing it', async ({ data }) => {
  const { video } = await setup(data);
  tagPicker.isOpen.current = true;
  await renderWithTooltips(DetailPanelTags, { asset: video, isOwner: true });

  await search().fill('dri');
  await userEvent.keyboard('{Escape}');

  await expect.element(search()).not.toHaveFocus();
  await expect.element(search()).toHaveValue('dri');
});

test('applies the best match on Enter and creates a missing path', async ({ data, api, settle }) => {
  const { video, boosted, drinks } = await setup(data);
  tagPicker.isOpen.current = true;
  await renderWithTooltips(DetailPanelTags, { asset: video, isOwner: true });

  await search().fill('drinks');
  await userEvent.keyboard('{Enter}');
  await settle();
  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds: [video.id, boosted.id], tagIds: [drinks.id] } });
  await expect.element(search()).toHaveValue('');

  await search().fill('Trip / Beach');
  await userEvent.keyboard('{Enter}');
  await settle();
  expect(api.upsertTags).toHaveBeenCalledWith({ body: { tags: ['Trip/Beach'] } });
  const beach = data.tagList().find(({ value }) => value === 'Trip/Beach')!;
  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds: [video.id, boosted.id], tagIds: [beach.id] } });
  await page.getByTestId('detail-panel-tags-toggle').click();
  await expect.element(page.getByRole('link', { name: 'Beach' })).toBeVisible();
});

test('shows a tag in its own color', async ({ data }) => {
  const { video, cake, trip } = await setup(data);
  const colored = { ...trip, color: '#ff0000' };

  await renderWithTooltips(DetailPanelTags, { asset: { ...video, tags: [cake, colored] }, isOwner: true });

  const chip = (name: string) => page.getByTestId('tag-chip').filter({ hasText: name });
  await expect.element(chip('Cake')).not.toHaveAttribute('style');
  await expect.element(chip('Trip')).toHaveStyle({ backgroundColor: 'rgb(255, 0, 0)', color: 'rgb(0, 0, 0)' });
});

test('shows only the picker while editing and the tag list again when done', async ({ data }) => {
  const { video } = await setup(data);
  await renderWithTooltips(DetailPanelTags, { asset: video, isOwner: true });

  await page.getByTestId('detail-panel-tags-toggle').click();

  await expect.element(search()).toBeVisible();
  await expect.element(page.getByTestId('detail-panel-tags')).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: 'remove_tag' })).not.toBeInTheDocument();

  await page.getByTestId('detail-panel-tags-toggle').click();

  await expect.element(page.getByRole('link', { name: 'Cake' })).toBeVisible();
  await expect.element(page.getByTestId('tag-tree-picker')).not.toBeInTheDocument();
});
