import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import PersonUnassignFacesModal from '#lib/modals/PersonUnassignFacesModal.svelte';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { toastManager } from '@immich/ui';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const person = factory.person({ id: 'ann', name: 'Ann' });
const many = Array.from({ length: 2500 }, (_, index) => `asset-${index}`);
const confirm = () => page.getByRole('button', { name: 'unassign_faces', exact: true });
const done = (ids: string[], overrides: { personDeleted?: boolean; unmatchableFaces?: number } = {}) => ({
  json: {
    results: ids.map((id) => ({ id, success: true })),
    personDeleted: false,
    unmatchableFaces: 0,
    ...overrides,
  },
});

test('says what happens to the faces and warns when it is everything', async ({ api }) => {
  await render(PersonUnassignFacesModal, { person, assetIds: ['one'], isEverything: true, onClose: vi.fn() });

  await expect.element(page.getByText('unassign_faces_description')).toBeVisible();
  await expect.element(page.getByText('unassign_faces_deletes_named_person')).toBeVisible();
  expect(api.unassignFaces).not.toHaveBeenCalled();
});

test('unassigns a large selection in parts', async ({ api, settle }) => {
  const emit = vi.spyOn(eventManager, 'emit');
  const info = vi.spyOn(toastManager, 'info');
  api.on({
    unassignFaces: ({ body }) =>
      done(body.ids, { personDeleted: body.ids.includes('asset-2499'), unmatchableFaces: 2 }),
  });
  const onClose = vi.fn();
  await render(PersonUnassignFacesModal, { person, assetIds: many, isEverything: true, onClose });

  await confirm().click();
  await settle();

  expect(api.unassignFaces.calls).toHaveLength(3);
  for (const ids of [many.slice(0, 1000), many.slice(1000, 2000), many.slice(2000)]) {
    expect(api.unassignFaces).toHaveBeenCalledWith({ params: { id: 'ann' }, body: { ids } });
  }
  expect(emit).toHaveBeenCalledWith('PersonUnassign', { id: 'ann', assetIds: many, personDeleted: true });
  expect(info).toHaveBeenCalledWith('unassigned_faces_person_deleted');
  expect(info).toHaveBeenCalledWith('unassigned_faces_unmatchable');
  expect(onClose).toHaveBeenCalledWith(true);
});

test('stops at a part that fails and tells about the parts that were done', async ({ api, settle, logger }) => {
  const emit = vi.spyOn(eventManager, 'emit');
  const primary = vi.spyOn(toastManager, 'primary');
  api.on({
    unassignFaces: ({ body }) =>
      body.ids.includes('asset-1000')
        ? { status: 500, json: { message: 'Server error', statusCode: 500 } }
        : done(body.ids),
  });
  const onClose = vi.fn();
  await render(PersonUnassignFacesModal, { person, assetIds: many, isEverything: true, onClose });

  await confirm().click();
  await settle();

  expect(api.unassignFaces.calls).toHaveLength(2);
  expect(api.unassignFaces).toHaveBeenCalledWith({ params: { id: 'ann' }, body: { ids: many.slice(0, 1000) } });
  expect(api.unassignFaces).toHaveBeenCalledWith({ params: { id: 'ann' }, body: { ids: many.slice(1000, 2000) } });
  expect(emit).toHaveBeenCalledWith('PersonUnassign', {
    id: 'ann',
    assetIds: many.slice(0, 1000),
    personDeleted: false,
  });
  expect(primary).toHaveBeenCalledWith('unassigned_faces_from_items');
  expect(logger.error).toHaveBeenCalledWith(/handleError/);
  expect(onClose).toHaveBeenCalledWith(false);
});

test('says why a person was kept although everything shown was unassigned', async ({ api, settle }) => {
  const info = vi.spyOn(toastManager, 'info');
  api.on({ unassignFaces: ({ body }) => done(body.ids) });
  await render(PersonUnassignFacesModal, { person, assetIds: ['one'], isEverything: true, onClose: vi.fn() });

  await confirm().click();
  await settle();

  expect(api.unassignFaces).toHaveBeenCalledWith({ params: { id: 'ann' }, body: { ids: ['one'] } });
  expect(info).toHaveBeenCalledWith('unassigned_faces_person_kept');
});

test('stops after the current part when it is cancelled', async ({ api, settle }) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  api.on({
    unassignFaces: async ({ body }) => {
      await promise;
      return done(body.ids);
    },
  });
  const onClose = vi.fn();
  await render(PersonUnassignFacesModal, { person, assetIds: many, onClose });

  await confirm().click();
  await expect.element(page.getByText('unassign_faces_progress')).toBeVisible();
  await page.getByRole('button', { name: 'cancel', exact: true }).click();
  await expect.element(page.getByText('unassign_faces_stopping')).toBeVisible();
  expect(onClose).not.toHaveBeenCalled();
  resolve();
  await settle();

  expect(api.unassignFaces.calls).toHaveLength(1);
  expect(api.unassignFaces).toHaveBeenCalledWith({ params: { id: 'ann' }, body: { ids: many.slice(0, 1000) } });
  expect(onClose).toHaveBeenCalledWith(false);
});
