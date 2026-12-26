import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import { AssetTypeEnum, PetSpecies } from '@immich/sdk';
import { expect } from 'vitest';
import { page } from 'vitest/browser';
import PersonSidePanel from './PersonSidePanel.svelte';

const props = (assetId: string) => ({
  assetId,
  assetType: AssetTypeEnum.Image,
  onClose: () => {},
  onRefresh: () => {},
});
const text = (value: string) => page.getByText(value, { exact: true });

test('offers only pets for a detected pet nobody was assigned to', async ({ data, settle, api }) => {
  const asset = factory.asset();
  const face = factory.face({ species: PetSpecies.Cat });
  data
    .addPeople([factory.person({ name: 'Alice' }), factory.person({ name: 'Mia', species: PetSpecies.Cat })])
    .addFaces(asset.id, face);
  await renderWithTooltips(PersonSidePanel, props(asset.id));
  await settle();

  await expect.element(text('unnamed_cat')).toBeVisible();
  await expect.element(page.getByTestId('pet-badge')).toBeVisible();

  await page.getByRole('button', { name: 'select_new_face', exact: true }).click();
  await settle();

  expect(api.getAllPeople).toHaveBeenCalledWith({ params: { withHidden: true, isPet: true, closestAssetId: face.id } });
  await expect.element(text('Mia')).toBeVisible();
  await expect.element(text('Alice')).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: 'create_new_pet', exact: true })).toBeVisible();
});

test('offers everyone for the face of a person', async ({ data, settle, api }) => {
  const asset = factory.asset();
  const face = factory.face();
  data
    .addPeople([factory.person({ name: 'Alice' }), factory.person({ name: '', species: PetSpecies.Dog })])
    .addFaces(asset.id, face);
  await renderWithTooltips(PersonSidePanel, props(asset.id));
  await settle();

  await expect.element(text('face_unassigned')).toBeVisible();
  await expect.element(page.getByTestId('pet-badge')).not.toBeInTheDocument();

  await page.getByRole('button', { name: 'select_new_face', exact: true }).click();
  await settle();

  expect(api.getAllPeople).toHaveBeenCalledWith({ params: { withHidden: true, closestAssetId: face.id } });
  await expect.element(text('Alice')).toBeVisible();
  await expect.element(text('unnamed_dog')).toBeVisible();
});
