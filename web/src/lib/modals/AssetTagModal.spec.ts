import { tagPicker } from '#lib/components/tags/tag-picker.svelte.ts';
import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { viewManager } from '#lib/managers/view-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import type { TagResponseDto, TagsForAssetsResponseDto } from '@immich/sdk';
import { modalManager } from '@immich/ui';
import { tick } from 'svelte';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import AssetTagModal from './AssetTagModal.svelte';

const simpleTag = factory.tag({ id: 'tag-id', name: 'Tag', value: 'Tag' });
const parentTag = factory.tag({ id: 'tag-id-parent', name: 'TagParent', value: 'TagParent' });
const childTag = factory.tag({
  id: 'tag-id-child',
  name: 'TagChild',
  value: 'TagParent/TagChild',
  parentId: parentTag.id,
});
const tags = [simpleTag, parentTag, childTag];
const chips = () => page.getByTestId('tag-chip');
const chipTexts = () =>
  chips()
    .elements()
    .map((element) => element.textContent?.trim());
// the chips are in path order, so removing the first one takes them in that order
const removeFirstChip = () => chips().first().getByRole('button', { name: 'remove_tag' }).click();
const rows = () =>
  page
    .getByTestId('tag-picker-row')
    .elements()
    .map((element) => (element as HTMLElement).dataset.tagValue);
// the checkbox of a tree row, by the name the row shows (the last part of the path)
const checkbox = (name: string) => page.getByLabelText(name, { exact: true });
const expand = (name: string) =>
  page.getByRole('treeitem').filter({ hasText: name }).getByRole('button', { name: 'expand' }).click();
const search = () => page.getByLabelText('search_or_create_tags');
const save = () => page.getByRole('button', { name: 'save_tags' });
const saveChanges = async () => {
  (save().element() as HTMLElement).focus();
  await tick();
  await save().click();
};

beforeEach(() => {
  tagPicker.expanded.current = [];
  tagPicker.recent.current = [];
  tagPicker.pinned.current = [];
});

afterEach(() => {
  assetMultiSelectManager.clear();
  viewManager.reset();
  vi.restoreAllMocks();
});

const setup = async (
  api: Mock['api'],
  settle: Mock['settle'],
  assetIds = ['asset-id'],
  assignments: TagsForAssetsResponseDto[] = [],
  allTags: TagResponseDto[] = tags,
) => {
  api.on({ getAllTags: () => ({ json: allTags }), queryTagsForAssets: () => ({ json: assignments }) });
  const onClose = vi.fn();
  await render(AssetTagModal, { assetIds, onClose });
  await settle();
  expect(api.queryTagsForAssets).toHaveBeenCalledWith({ body: { assetIds } });
  await expect.element(checkbox(simpleTag.name)).toBeVisible();
  return onClose;
};

test('renders the tag tree and no chips when no tags are assigned', async ({ api, settle }) => {
  await setup(api, settle);
  expect(chips().elements()).toHaveLength(0);
  expect(rows()).toEqual([simpleTag.value, parentTag.value]);
  await expand(parentTag.name);
  expect(rows()).toEqual([simpleTag.value, parentTag.value, childTag.value]);
});

test('renders existing tags checked and as chips, and unchecks a removed one', async ({ api, settle }) => {
  await setup(
    api,
    settle,
    ['asset-id'],
    [
      { tagId: simpleTag.id, assetIds: ['asset-id'] },
      { tagId: parentTag.id, assetIds: ['asset-id'] },
    ],
  );
  expect(chipTexts()).toEqual([simpleTag.value, parentTag.value]);
  await expect.element(checkbox(simpleTag.name)).toBeChecked();
  await removeFirstChip();
  expect(chipTexts()).toEqual([parentTag.value]);
  await expect.element(checkbox(simpleTag.name)).not.toBeChecked();
  await expect.element(checkbox(parentTag.name)).toBeChecked();
});

test('focuses the search field', async ({ api, settle }) => {
  await setup(api, settle);
  await expect.element(search()).toHaveFocus();
});

test('checks tags into chips grouped under their parent', async ({ api, settle }) => {
  await setup(api, settle);
  await checkbox(simpleTag.name).click();
  await expand(parentTag.name);
  await checkbox(childTag.name).click();
  expect(chipTexts()).toEqual([simpleTag.name, childTag.name]);
  await expect.element(page.getByTestId('tag-group').getByText(parentTag.value, { exact: true })).toBeVisible();
  await checkbox(simpleTag.name).click();
  expect(chipTexts()).toEqual([childTag.name]);
});

test('shows partial tags half checked and checking one puts it on all assets', async ({ api, settle }) => {
  await setup(
    api,
    settle,
    ['asset-id', 'asset-id2'],
    [
      { tagId: simpleTag.id, assetIds: ['asset-id', 'asset-id2'] },
      { tagId: parentTag.id, assetIds: ['asset-id'] },
    ],
  );
  await expect.element(checkbox(simpleTag.name)).toBeChecked();
  await expect.element(checkbox(parentTag.name)).toBePartiallyChecked();
  await expect.element(chips().nth(0)).not.toHaveAttribute('data-partial');
  await expect.element(chips().nth(1)).toHaveAttribute('data-partial');
  await checkbox(parentTag.name).click();
  await expect.element(checkbox(parentTag.name)).toBeChecked();
  await expect.element(chips().nth(1)).not.toHaveAttribute('data-partial');
});

test('filters the tree by the search, with the parents of matches', async ({ api, settle }) => {
  await setup(api, settle);
  await search().fill('child');
  expect(rows()).toEqual([parentTag.value, childTag.value]);
});

test('creates a new tag and selects it', async ({ api, settle }) => {
  const newTag = factory.tag({ id: 'new-tag-id', name: 'NewTag', value: 'NewTag' });
  const allTags = [...tags];
  await setup(api, settle, ['asset-id'], [], allTags);
  api.on({
    upsertTags: () => {
      allTags.push(newTag);
      return { json: [newTag] };
    },
  });
  await search().fill('NewTag');
  await userEvent.keyboard('{Enter}');
  await settle();
  expect(api.upsertTags).toHaveBeenCalledWith({ body: { tags: ['NewTag'] } });
  await expect.element(chips().first()).toHaveTextContent('NewTag');
  await expect.element(checkbox('NewTag')).toBeChecked();
});

for (const { count, confirmed } of [
  { count: 40, confirmed: true },
  { count: 41, confirmed: true },
  { count: 41, confirmed: false },
]) {
  test(`saves tags for ${count} assets when confirmation is ${confirmed}`, async ({ api, settle }) => {
    const showDialog = vi
      .spyOn(modalManager, 'showDialog')
      .mockReturnValueOnce(Promise.resolve(confirmed) as ReturnType<typeof modalManager.showDialog>);
    try {
      const assetIds = Array.from({ length: count }, (_, index) => `asset-id-${index}`);
      const onClose = await setup(api, settle, assetIds);
      await checkbox(simpleTag.name).click();
      await saveChanges();
      await settle();
      if (count > 40) {
        await vi.waitFor(() =>
          expect(showDialog).toHaveBeenCalledExactlyOnceWith({ prompt: 'modify_tags_confirmation' }),
        );
      } else {
        expect(showDialog).not.toHaveBeenCalled();
      }
      if (confirmed) {
        expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [simpleTag.id] } });
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith(true));
      } else {
        expect(api.bulkTagAssets).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
      }
    } finally {
      showDialog.mockRestore();
    }
  });
}

test('saves a promoted partial tag and remembers it as a recent tag', async ({ api, settle }) => {
  const assetIds = ['asset-id', 'asset-id2'];
  const onClose = await setup(api, settle, assetIds, [{ tagId: simpleTag.id, assetIds: ['asset-id'] }]);
  await checkbox(simpleTag.name).click();
  await saveChanges();
  await settle();
  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [simpleTag.id] } });
  expect(api.bulkUntagAssets).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith(true));
  expect(tagPicker.recent.current).toEqual([simpleTag.id]);
});

test('keeps the modal open when saving a promoted partial tag fails', async ({ api, settle, logger }) => {
  const assetIds = ['asset-id', 'asset-id2'];
  const onClose = await setup(api, settle, assetIds, [{ tagId: simpleTag.id, assetIds: ['asset-id'] }]);
  api.on({ bulkTagAssets: () => ({ status: 500, json: { message: 'Failed', statusCode: 500 } }) });
  await checkbox(simpleTag.name).click();
  await saveChanges();
  await settle();
  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [simpleTag.id] } });
  expect(api.bulkUntagAssets).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(logger.error).toHaveBeenCalledWith(/\[handleError\].*500/);
  expect(tagPicker.recent.current).toEqual([]);
});

test('closes without updating when full and partial tags are unchanged', async ({ api, settle }) => {
  const assetIds = ['asset-id', 'asset-id2'];
  const onClose = await setup(api, settle, assetIds, [
    { tagId: simpleTag.id, assetIds },
    { tagId: parentTag.id, assetIds: ['asset-id'] },
  ]);
  await save().click();
  expect(api.bulkTagAssets).not.toHaveBeenCalled();
  expect(api.bulkUntagAssets).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledExactlyOnceWith(false);
});

test('saves only added and removed tag ids, leaving unchanged partial tags alone', async ({ api, settle }) => {
  const addedTag1 = factory.tag({ id: 'tag-id-added1', name: 'TagAdded1', value: 'TagAdded1' });
  const addedTag2 = factory.tag({ id: 'tag-id-added2', name: 'TagAdded2', value: 'TagAdded2' });
  const assetIds = ['asset-id', 'asset-id2', 'asset-id3'];
  const onClose = await setup(
    api,
    settle,
    assetIds,
    [
      { tagId: simpleTag.id, assetIds },
      { tagId: parentTag.id, assetIds: ['asset-id', 'asset-id2'] },
      { tagId: childTag.id, assetIds: ['asset-id'] },
    ],
    [...tags, addedTag1, addedTag2],
  );
  expect(chipTexts()).toEqual([simpleTag.value, parentTag.value, childTag.name]);
  await removeFirstChip();
  await removeFirstChip();
  expect(chipTexts()).toEqual([childTag.name]);
  await checkbox(addedTag2.name).click();
  await checkbox(addedTag1.name).click();
  await saveChanges();
  await settle();
  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [addedTag2.id, addedTag1.id] } });
  expect(api.bulkUntagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [simpleTag.id, parentTag.id] } });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith(true));
});

test('keeps the modal open when untagging fails after tagging', async ({ api, settle, logger }) => {
  const addedTag = factory.tag({ id: 'tag-id-added', name: 'TagAdded', value: 'TagAdded' });
  const assetIds = ['asset-id'];
  const onClose = await setup(api, settle, assetIds, [{ tagId: simpleTag.id, assetIds }], [...tags, addedTag]);
  api.on({ bulkUntagAssets: () => ({ status: 500, json: { message: 'Failed', statusCode: 500 } }) });
  await checkbox(simpleTag.name).click();
  await checkbox(addedTag.name).click();
  await saveChanges();
  await settle();
  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [addedTag.id] } });
  expect(api.bulkUntagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [simpleTag.id] } });
  expect(onClose).not.toHaveBeenCalled();
  expect(logger.error).toHaveBeenCalledWith(/\[handleError\].*500/);
});

test('pins a tag to the selection bar from the tree and unpins it', async ({ api, settle }) => {
  await setup(api, settle);
  const pin = (name: string) =>
    page
      .getByRole('treeitem')
      .filter({ has: checkbox(name) })
      .getByTestId('tag-picker-pin');

  await expect.element(pin(simpleTag.name)).toHaveAccessibleName('tag_pin');
  await pin(simpleTag.name).click();
  expect(tagPicker.pinned.current).toEqual([simpleTag.id]);
  await expect.element(pin(simpleTag.name)).toHaveAccessibleName('tag_unpin');

  await pin(simpleTag.name).click();
  expect(tagPicker.pinned.current).toEqual([]);
  await expect.element(save()).toBeDisabled();
});

test('takes the assets a saved tag hides from the view out of the selection and reloads', async ({ api, settle }) => {
  const assetIds = ['asset-id', 'asset-id2'];
  assetMultiSelectManager.selectAssets(assetIds.map((id) => factory.timelineAsset({ id })));
  viewManager.active = {
    viewId: 'view-id',
    expiresAt: null,
    view: factory.customView({ id: 'view-id', includeAll: true, excludeTagIds: [parentTag.id] }),
  };
  const invalidate = vi.spyOn(privateModeManager, 'invalidate').mockReturnValue();
  const onClose = await setup(api, settle, assetIds);

  await expand(parentTag.name);
  await checkbox(childTag.name).click();
  await saveChanges();
  await settle();

  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [childTag.id] } });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith(true));
  expect(assetMultiSelectManager.assets).toHaveLength(0);
  expect(invalidate).toHaveBeenCalledOnce();
});

test('keeps the selection when the saved tags do not touch the view', async ({ api, settle }) => {
  const assetIds = ['asset-id', 'asset-id2'];
  assetMultiSelectManager.selectAssets(assetIds.map((id) => factory.timelineAsset({ id })));
  viewManager.active = {
    viewId: 'view-id',
    expiresAt: null,
    view: factory.customView({ id: 'view-id', includeAll: true, excludeTagIds: [parentTag.id] }),
  };
  const invalidate = vi.spyOn(privateModeManager, 'invalidate').mockReturnValue();
  const onClose = await setup(api, settle, assetIds);

  await checkbox(simpleTag.name).click();
  await saveChanges();
  await settle();

  expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds, tagIds: [simpleTag.id] } });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith(true));
  expect(assetMultiSelectManager.assets).toHaveLength(2);
  expect(invalidate).not.toHaveBeenCalled();
});
