import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { ViewAccess } from '@immich/sdk';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import HiddenAssetViewModal from './HiddenAssetViewModal.svelte';

const all = factory.customView({ name: 'All', access: ViewAccess.Private });
const gym = factory.customView({ name: 'Gym', access: ViewAccess.Locked });

// translations are keys in unit tests, so an option is named by the view name followed by its subtitle key
const option = (name: string) => page.getByRole('button', { name: new RegExp(`^${name}`) });

test('explains that the current view hides the asset and lists the views that show it', async () => {
  await render(HiddenAssetViewModal, {
    views: [all, gym],
    allPhotos: false,
    currentViewName: 'Default',
    onClose: vi.fn(),
  });

  await expect.element(page.getByText('hidden_asset_views_description', { exact: true })).toBeVisible();
  await expect.element(page.getByText('custom_view_access_private', { exact: true })).toBeVisible();
  await expect.element(page.getByText('custom_view_access_locked', { exact: true })).toBeVisible();
  await expect.element(option('All')).toBeVisible();
  await expect.element(option('custom_view_all_photos')).not.toBeInTheDocument();
});

test('closes with the chosen view, and with no view for all photos', async () => {
  const onClose = vi.fn();
  await render(HiddenAssetViewModal, { views: [all, gym], allPhotos: true, currentViewName: 'Gym', onClose });

  await option('Gym').click();
  expect(onClose).toHaveBeenCalledExactlyOnceWith({ view: gym });

  await option('custom_view_all_photos').click();
  expect(onClose).toHaveBeenLastCalledWith({ view: null });
});

test('closes without a choice when cancelled', async () => {
  const onClose = vi.fn();
  await render(HiddenAssetViewModal, { views: [all], allPhotos: false, currentViewName: 'Default', onClose });

  await page.getByRole('button', { name: 'cancel', exact: true }).click();

  expect(onClose).toHaveBeenCalledExactlyOnceWith();
});
