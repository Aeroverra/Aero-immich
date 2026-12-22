import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import AssetPeopleModal from '#lib/modals/AssetPeopleModal.svelte';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { BulkIdErrorReason, type BulkIdResponseDto, type PersonAssetCountResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';

const unnamed = factory.person({ id: 'unnamed', name: '', thumbnailPath: '' });
const dana = factory.person({ id: 'dana', name: 'Dana', thumbnailPath: '' });
const ann = factory.person({ id: 'ann', name: 'Ann', thumbnailPath: '' });
const bob = factory.person({ id: 'bob', name: 'Bob', thumbnailPath: '' });
const assetIds = ['photo-1', 'photo-2', 'video-1'];
// Ann is on every item (on one through a detected face), Bob on one of them, Dana on none
const counts: PersonAssetCountResponseDto[] = [
  { personId: 'ann', count: 3, removableCount: 2 },
  { personId: 'bob', count: 1, removableCount: 1 },
];
// taking Ann off: her face was found on photo-2, so she stays there
const removed: BulkIdResponseDto[] = [
  { id: 'photo-1', success: true },
  { id: 'photo-2', success: false, error: BulkIdErrorReason.Validation },
  { id: 'video-1', success: true },
];

const search = () => page.getByTestId('people-search');
const person = (name: string) => page.getByTestId('people-list').getByRole('button', { name: new RegExp(`^${name}`) });
const save = () => page.getByRole('button', { name: 'save', exact: true });
const additions = () => page.getByTestId('people-changes-add');
const removals = () => page.getByTestId('people-changes-remove');

type Context = { api: Mock['api']; data: Mock['data']; settle: Mock['settle'] };

const setup = async (
  { api, data, settle }: Context,
  {
    ids = assetIds,
    assetCounts = counts,
    added = ids.map((id) => ({ id, success: true })),
  }: {
    ids?: string[];
    assetCounts?: PersonAssetCountResponseDto[];
    added?: BulkIdResponseDto[];
  } = {},
) => {
  data.addPeople([unnamed, dana, ann, bob]);
  api.on({
    getPersonAssetCounts: () => ({ json: assetCounts }),
    addPersonToAssets: () => ({ json: added }),
    removePersonFromAssets: () => ({ json: removed }),
    createPerson: ({ body }) => ({ status: 201, json: { ...data.createPerson(body), thumbnailPath: '' } }),
  });
  const onClose = vi.fn();
  await render(AssetPeopleModal, { assetIds: ids, onClose });
  await settle();
  expect(api.getPersonAssetCounts).toHaveBeenCalledWith({ body: { assetIds: ids } });
  return onClose;
};

test('shows who is on all, some or none of the items, people on the selection first', async ({ api, data, settle }) => {
  await setup({ api, data, settle });

  const names = page
    .getByTestId('people-list')
    .getByRole('button')
    .elements()
    .map((element) => element.textContent?.trim());
  expect(names).toEqual(['Ann', 'Bob', 'Dana', '']);
  await expect.element(person('Ann')).toHaveAttribute('aria-pressed', 'true');
  await expect.element(person('Bob')).toHaveAttribute('aria-pressed', 'mixed');
  await expect.element(person('Bob')).toHaveAttribute('data-partial');
  await expect.element(person('Dana')).toHaveAttribute('aria-pressed', 'false');
  await expect.element(save()).toBeDisabled();
});

test('adds checked people to every item and takes unchecked ones off', async ({ api, data, settle }) => {
  const emit = vi.spyOn(eventManager, 'emit');
  const primary = vi.spyOn(toastManager, 'primary');
  const info = vi.spyOn(toastManager, 'info');
  const onClose = await setup({ api, data, settle });

  await person('Dana').click();
  await person('Ann').click();
  await expect.element(additions()).toMatchTextContent('Dana');
  await expect.element(removals()).toMatchTextContent('Ann');
  await expect.element(page.getByText('people_stay_on_faces')).toBeVisible();
  await save().click();
  await settle();

  expect(onClose).toHaveBeenCalledWith(true);
  expect(api.addPersonToAssets).toHaveBeenCalledWith({ params: { id: 'dana' }, body: { ids: assetIds } });
  expect(api.removePersonFromAssets).toHaveBeenCalledWith({ params: { id: 'ann' }, body: { ids: assetIds } });
  expect(emit).toHaveBeenCalledWith('AssetsPeopleUpdate', ['photo-1', 'photo-2', 'video-1']);
  expect(primary).toHaveBeenCalledWith('added_people_to_assets');
  expect(primary).toHaveBeenCalledWith('removed_people_from_assets');
  expect(info).toHaveBeenCalledWith('people_kept_on_faces');
});

test('unassigns the faces found in the picture when asked to', async ({ api, data, settle }) => {
  const emit = vi.spyOn(eventManager, 'emit');
  const info = vi.spyOn(toastManager, 'info');
  const onClose = await setup({ api, data, settle });
  api.on({
    unassignFaces: ({ body }) => ({
      json: { results: body.ids.map((id) => ({ id, success: true })), personDeleted: true, unmatchableFaces: 1 },
    }),
  });

  await person('Ann').click();
  await page.getByRole('checkbox', { name: 'people_unassign_located_faces' }).click();
  await expect.element(page.getByText('people_stay_on_faces')).not.toBeInTheDocument();
  await save().click();
  await settle();

  expect(api.unassignFaces).toHaveBeenCalledWith({ params: { id: 'ann' }, body: { ids: assetIds } });
  expect(api.removePersonFromAssets).not.toHaveBeenCalled();
  expect(emit).toHaveBeenCalledWith('PersonUnassign', { id: 'ann', assetIds, personDeleted: true });
  expect(info).toHaveBeenCalledWith('unassigned_faces_person_deleted');
  expect(info).toHaveBeenCalledWith('unassigned_faces_unmatchable');
  expect(info).not.toHaveBeenCalledWith('people_kept_on_faces');
  expect(onClose).toHaveBeenCalledWith(true);
});

test('does not offer to unassign faces when a removal takes the person off everything', async ({
  api,
  data,
  settle,
}) => {
  await setup({ api, data, settle });

  // Bob is only on one item, through a mark: checking and unchecking takes him off
  await person('Bob').click();
  await person('Bob').click();

  await expect.element(removals()).toMatchTextContent('Bob');
  await expect.element(page.getByRole('checkbox', { name: 'people_unassign_located_faces' })).not.toBeInTheDocument();
});

test('adds a person only some items have to all of them', async ({ api, data, settle }) => {
  await setup({ api, data, settle });

  await person('Bob').click();

  await expect.element(person('Bob')).toHaveAttribute('aria-pressed', 'true');
  await expect.element(additions()).toMatchTextContent('Bob');
});

test('changes nothing when a person is toggled back', async ({ api, data, settle }) => {
  await setup({ api, data, settle });

  await person('Dana').click();
  await person('Dana').click();

  await expect.element(save()).toBeDisabled();
});

test('says so when nothing changed', async ({ api, data, settle }) => {
  const primary = vi.spyOn(toastManager, 'primary');
  const warning = vi.spyOn(toastManager, 'warning');
  const onClose = await setup(
    { api, data, settle },
    {
      ids: ['photo-1'],
      assetCounts: [],
      added: [{ id: 'photo-1', success: false, error: BulkIdErrorReason.Duplicate }],
    },
  );

  await person('Dana').click();
  await save().click();
  await settle();

  expect(onClose).toHaveBeenCalledWith(false);
  expect(api.addPersonToAssets).toHaveBeenCalledWith({ params: { id: 'dana' }, body: { ids: ['photo-1'] } });
  expect(warning).toHaveBeenCalledWith('people_nothing_changed');
  expect(primary).not.toHaveBeenCalled();
});

test('adds the best match with Enter instead of creating a person', async ({ api, data, settle }) => {
  await setup({ api, data, settle });

  await search().fill('da');
  await userEvent.keyboard('{Enter}');

  await expect.element(additions()).toMatchTextContent('Dana');
  await expect.element(search()).toHaveValue('');
  expect(api.createPerson).not.toHaveBeenCalled();
});

test('creates a person from the search with Enter and adds them', async ({ api, data, settle }) => {
  const onClose = await setup({ api, data, settle });

  await search().fill('Cleo');
  await expect.element(page.getByTestId('people-create')).toBeVisible();
  await userEvent.keyboard('{Enter}');
  await settle();

  await expect.element(additions()).toMatchTextContent('Cleo');
  expect(api.createPerson).toHaveBeenCalledWith({ body: { name: 'Cleo' } });
  expect(onClose).not.toHaveBeenCalled();
});
