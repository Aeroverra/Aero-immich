import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { DeletedReimportMode } from '@immich/sdk';
import { expect } from 'vitest';
import { page } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

const forgetButton = () => page.getByRole('button', { name: 'previously_deleted_forget_all', exact: true });

const renderSettings = async (router: Mock['router'], render: Mock['render']) => {
  await router.goto(`${Route.userSettings()}?isOpen=previously-deleted`);
  await render(Page, load);
};

test('shows how many files are remembered', async ({ data, router, render }) => {
  data.setDeletedChecksumCount(3);

  await renderSettings(router, render);

  await expect.element(page.getByText('previously_deleted_remembered_files', { exact: true })).toBeVisible();
  await expect.element(forgetButton()).toBeEnabled();
});

test('disables the forget button when nothing is remembered', async ({ router, render }) => {
  await renderSettings(router, render);

  await expect.element(forgetButton()).toBeDisabled();
});

test('saves the current mode as a preference', async ({ data, router, render, settle, api, app }) => {
  data.setPreferences(factory.preferences({ deletedReimport: { mode: DeletedReimportMode.Album, albumId: null } }));

  await renderSettings(router, render);

  await app.settings.saveButton.click();
  await settle();

  expect(api.updateMyPreferences).toHaveBeenCalledWith({
    body: { deletedReimport: { mode: DeletedReimportMode.Album } },
  });
});

test('forgets every remembered file only after confirmation', async ({ data, router, render, settle, api, app }) => {
  data.setDeletedChecksumCount(3);

  await renderSettings(router, render);

  await forgetButton().click();
  await app.cancelButton.click();
  await settle();

  expect(api.deleteMyDeletedChecksums).not.toHaveBeenCalled();
  await expect.element(forgetButton()).toBeEnabled();

  await forgetButton().click();
  await app.confirmButton.click();
  await settle();

  expect(api.deleteMyDeletedChecksums).toHaveBeenCalled();
  await expect.element(forgetButton()).toBeDisabled();
});
