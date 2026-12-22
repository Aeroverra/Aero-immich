import AssetAddPeopleModal from '#lib/modals/AssetAddPeopleModal.svelte';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { BulkIdErrorReason, type BulkIdResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';

const unnamed = factory.person({ id: 'unnamed', name: '', thumbnailPath: '' });
const ann = factory.person({ id: 'ann', name: 'Ann', thumbnailPath: '' });
const bob = factory.person({ id: 'bob', name: 'Bob', thumbnailPath: '' });
const assetIds = ['video-1', 'video-2', 'photo-1'];

const search = () => page.getByTestId('add-people-search');
const selected = () => page.getByTestId('add-people-selected');
const person = (name: string) =>
  page.getByTestId('add-people-list').getByRole('button', { name: new RegExp(`^${name}`) });
const add = () => page.getByRole('button', { name: 'add', exact: true });

const setup = async (
  { api, data, settle }: { api: Mock['api']; data: Mock['data']; settle: Mock['settle'] },
  results: BulkIdResponseDto[] = [
    { id: 'video-1', success: true },
    { id: 'video-2', success: false, error: BulkIdErrorReason.Duplicate },
    { id: 'photo-1', success: false, error: BulkIdErrorReason.Validation },
  ],
  ids = assetIds,
) => {
  data.addPeople([unnamed, ann, bob]);
  api.on({
    addPersonToAssets: () => ({ json: results }),
    createPerson: ({ body }) => ({ status: 201, json: { ...data.createPerson(body), thumbnailPath: '' } }),
  });
  const onClose = vi.fn();
  await render(AssetAddPeopleModal, { assetIds: ids, onClose });
  await settle();
  return onClose;
};

test('lists named people first and filters them by name', async ({ api, data, settle }) => {
  await setup({ api, data, settle });

  const names = page
    .getByTestId('add-people-list')
    .getByRole('button')
    .elements()
    .map((element) => element.textContent?.trim());
  expect(names).toEqual(['Ann', 'Bob', '']);
  await expect.element(add()).toBeDisabled();

  await search().fill('bo');
  await expect.element(person('Ann')).not.toBeInTheDocument();
  await expect.element(person('Bob')).toBeVisible();
});

test('adds every picked person to the videos and reports skipped photos', async ({ api, data, settle }) => {
  const primary = vi.spyOn(toastManager, 'primary');
  const info = vi.spyOn(toastManager, 'info');
  const onClose = await setup({ api, data, settle });

  await person('Ann').click();
  await person('Bob').click();
  await expect.element(selected()).toMatchTextContent('Ann');
  await expect.element(selected()).toMatchTextContent('Bob');
  await add().click();
  await settle();

  expect(onClose).toHaveBeenCalledWith(true);
  expect(api.addPersonToAssets).toHaveBeenCalledWith({ params: { id: 'ann' }, body: { ids: assetIds } });
  expect(api.addPersonToAssets).toHaveBeenCalledWith({ params: { id: 'bob' }, body: { ids: assetIds } });
  expect(primary).toHaveBeenCalledWith('added_people_to_videos');
  expect(info).toHaveBeenCalledWith('add_people_to_videos_photos_skipped');
});

test('says so when every video already had the people', async ({ api, data, settle }) => {
  const primary = vi.spyOn(toastManager, 'primary');
  const warning = vi.spyOn(toastManager, 'warning');
  const onClose = await setup(
    { api, data, settle },
    [{ id: 'video-1', success: false, error: BulkIdErrorReason.Duplicate }],
    ['video-1'],
  );

  await person('Ann').click();
  await add().click();
  await settle();

  expect(onClose).toHaveBeenCalledWith(false);
  expect(api.addPersonToAssets).toHaveBeenCalledWith({ params: { id: 'ann' }, body: { ids: ['video-1'] } });
  expect(warning).toHaveBeenCalledWith('add_people_to_videos_none_added');
  expect(primary).not.toHaveBeenCalled();
});

test('creates a person from the search with Enter and picks them', async ({ api, data, settle }) => {
  const onClose = await setup({ api, data, settle });

  await search().fill('Cleo');
  await expect.element(page.getByTestId('add-people-create')).toBeVisible();
  await userEvent.keyboard('{Enter}');
  await settle();

  await expect.element(selected()).toMatchTextContent('Cleo');
  expect(api.createPerson).toHaveBeenCalledWith({ body: { name: 'Cleo' } });
  expect(api.addPersonToAssets).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test('picks the best match with Enter instead of creating a person', async ({ api, data, settle }) => {
  data.addPeople(factory.person({ id: 'dana', name: 'Dana', thumbnailPath: '' }));
  await setup({ api, data, settle });

  await search().fill('an');
  await userEvent.keyboard('{Enter}');

  await expect.element(selected()).toMatchTextContent('Ann');
  await expect.element(selected()).not.toMatchTextContent('Dana');
  await expect.element(search()).toHaveValue('');
  expect(api.createPerson).not.toHaveBeenCalled();

  await search().fill('an');
  await userEvent.keyboard('{Enter}');
  expect(selected().element().textContent?.match(/Ann/g)).toHaveLength(1);
});
