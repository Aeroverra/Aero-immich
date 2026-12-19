import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import FeatureSettings from './FeatureSettings.svelte';

const renderSettings = async (router: Mock['router']) => {
  // every accordion that matters here open, so the private mode fields are rendered
  await router.goto('/user-settings?isOpen=privateMode');
  await authManager.load();
  await queryClient.query(getUserConfigQuery());
  await render(FeatureSettings);
};

const memoriesSwitch = () => page.getByRole('switch', { name: 'private_memories', exact: true });

test('saves the private memories preference with the other private mode settings', async ({
  data,
  router,
  settle,
  api,
}) => {
  data.setPreferences(
    factory.preferences({ privateMode: { sidebarWeb: true, timeoutMinutes: 45, includeInMemories: false } }),
  );
  await renderSettings(router);

  await expect.element(memoriesSwitch()).toHaveAttribute('aria-checked', 'false');
  await memoriesSwitch().click();
  await expect.element(memoriesSwitch()).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('button', { name: 'save', exact: true }).click();
  await settle();

  expect(api.updateMyPreferences).toHaveBeenCalledWith({
    body: expect.objectContaining({
      privateMode: { sidebarWeb: true, timeoutMinutes: 45, includeInMemories: true },
    }),
  });
});

test('reads the current private memories preference', async ({ data, router }) => {
  data.setPreferences(
    factory.preferences({ privateMode: { sidebarWeb: true, timeoutMinutes: 30, includeInMemories: true } }),
  );

  await renderSettings(router);

  await expect.element(memoriesSwitch()).toHaveAttribute('aria-checked', 'true');
});
