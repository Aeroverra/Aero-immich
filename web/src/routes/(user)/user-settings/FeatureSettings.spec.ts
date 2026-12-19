import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { LockTrigger } from '@immich/sdk';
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
    factory.preferences({
      privateMode: {
        sidebarWeb: true,
        timeoutMinutes: 45,
        includeInMemories: false,
        lockTrigger: LockTrigger.AppPause,
      },
    }),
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
    factory.preferences({
      privateMode: {
        sidebarWeb: true,
        timeoutMinutes: 30,
        includeInMemories: true,
        lockTrigger: LockTrigger.AppPause,
      },
    }),
  );

  await renderSettings(router);

  await expect.element(memoriesSwitch()).toHaveAttribute('aria-checked', 'true');
});

test('saves the automatic stacks grouping preference', async ({ data, router, settle, api }) => {
  data.setPreferences(factory.preferences({ stacks: { groupAuto: true } }));
  await router.goto('/user-settings?isOpen=stacks');
  await authManager.load();
  await queryClient.query(getUserConfigQuery());
  await render(FeatureSettings);

  const toggle = page.getByRole('switch', { name: 'group_automatic_stacks', exact: true });
  await expect.element(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect.element(toggle).toHaveAttribute('aria-checked', 'false');

  await page.getByRole('button', { name: 'save', exact: true }).click();
  await settle();

  expect(api.updateMyPreferences).toHaveBeenCalledWith({
    body: expect.objectContaining({ stacks: { groupAuto: false } }),
  });
  expect(authManager.preferences.stacks.groupAuto).toBe(false);
});

test('saves the automatic stacks preference', async ({ data, router, settle, api }) => {
  data.setPreferences(factory.preferences({ autoStack: { enabled: false } }));
  await router.goto('/user-settings?isOpen=stacks');
  await authManager.load();
  await queryClient.query(getUserConfigQuery());
  await render(FeatureSettings);

  const toggle = page.getByRole('switch', { name: 'stack_similar_photos_automatically', exact: true });
  await expect.element(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect.element(toggle).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('button', { name: 'save', exact: true }).click();
  await settle();

  expect(api.updateMyPreferences).toHaveBeenCalledWith({
    body: expect.objectContaining({ autoStack: { enabled: true } }),
  });
  expect(authManager.preferences.autoStack.enabled).toBe(true);
});

const renderStacks = async (router: Mock['router']) => {
  await router.goto('/user-settings?isOpen=stacks');
  await authManager.load();
  await queryClient.query(getUserConfigQuery());
  await render(FeatureSettings);
};

test('saves the camera shot preferences with the tag lists split at commas', async ({ data, router, settle, api }) => {
  data.setPreferences(factory.preferences());
  await renderStacks(router);

  await expect
    .element(page.getByRole('switch', { name: 'stack_camera_shots', exact: true }))
    .toHaveAttribute('aria-checked', 'true');
  const reviewTags = page.getByRole('textbox', { name: 'camera_shot_review_tags', exact: true });
  await expect.element(reviewTags).toHaveValue('Unreviewed');
  await reviewTags.fill('Unreviewed,  To check ,');
  await page.getByRole('switch', { name: 'camera_shot_same_tags', exact: true }).click();

  await page.getByRole('button', { name: 'save', exact: true }).click();
  await settle();

  expect(api.updateMyPreferences).toHaveBeenCalledWith({
    body: expect.objectContaining({
      cameraGroups: {
        enabled: true,
        copyTags: false,
        keepTags: ['{immich-go}/*', 'Source/*', 'Takeout', 'takeout-*'],
        reviewTags: ['Unreviewed', 'To check'],
      },
    }),
  });
});

test('hides the tag settings while camera shots are not stacked', async ({ data, router }) => {
  data.setPreferences(
    factory.preferences({ cameraGroups: { enabled: false, copyTags: true, keepTags: [], reviewTags: [] } }),
  );
  await renderStacks(router);

  await expect
    .element(page.getByRole('switch', { name: 'stack_camera_shots', exact: true }))
    .toHaveAttribute('aria-checked', 'false');
  await expect
    .element(page.getByRole('switch', { name: 'camera_shot_same_tags', exact: true }))
    .not.toBeInTheDocument();
});
