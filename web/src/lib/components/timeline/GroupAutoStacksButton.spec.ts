import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { expect } from 'vitest';
import { page } from 'vitest/browser';
import GroupAutoStacksButton from './GroupAutoStacksButton.svelte';

const setup = async (data: Mock['data'], { groupAuto = true, stackSource = true } = {}) => {
  data.setPreferences(factory.preferences({ stacks: { groupAuto } }));
  data.serverFeatures.stackSource = stackSource || undefined;
  // the feature flags were loaded before the test changed them (the query is never fresh)
  await featureFlagsManager.init();
  await authManager.load();
  // the button has a tooltip, which needs the provider the app layout normally sets up
  await renderWithTooltips(GroupAutoStacksButton, {});
};

const toggle = () => page.getByRole('button', { name: 'group_automatic_stacks', exact: true });

test('reflects the preference', async ({ data }) => {
  await setup(data, { groupAuto: false });

  await expect.element(toggle()).toHaveAttribute('aria-pressed', 'false');
});

test('saves the opposite value right away', async ({ data, api, settle }) => {
  await setup(data, { groupAuto: true });
  await expect.element(toggle()).toHaveAttribute('aria-pressed', 'true');

  await toggle().click();
  await settle();

  expect(api.updateMyPreferences).toHaveBeenCalledWith({ body: { stacks: { groupAuto: false } } });
  await expect.element(toggle()).toHaveAttribute('aria-pressed', 'false');
  expect(authManager.preferences.stacks.groupAuto).toBe(false);
});

test('is hidden when the server does not know the stack source', async ({ data }) => {
  await setup(data, { stackSource: false });

  await expect.element(toggle()).not.toBeInTheDocument();
});
