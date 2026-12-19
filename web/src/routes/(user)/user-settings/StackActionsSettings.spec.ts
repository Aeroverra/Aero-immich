import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { StackActionMode } from '@immich/sdk';
import { expect } from 'vitest';
import { page } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

const renderSettings = async (router: Mock['router'], render: Mock['render']) => {
  await router.goto(`${Route.userSettings()}?isOpen=stack-actions`);
  await render(Page, load);
};

test('shows the setting with its description', async ({ router, render }) => {
  await renderSettings(router, render);

  await expect.element(page.getByText('stack_actions_mode', { exact: true })).toBeVisible();
  await expect.element(page.getByText('stack_actions_mode_description', { exact: true })).toBeVisible();
});

test('saves the current choice as a preference', async ({ data, router, render, settle, api, app }) => {
  data.setPreferences(factory.preferences({ stackActions: { mode: StackActionMode.Primary } }));

  await renderSettings(router, render);

  await app.settings.saveButton.click();
  await settle();

  expect(api.updateMyPreferences).toHaveBeenCalledWith({ body: { stackActions: { mode: StackActionMode.Primary } } });
});
