import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { StackSource } from '@immich/sdk';
import { canCopyImageToClipboard, isGroupingAutoStacks, isStackGrouped } from './asset-utils';

describe('copy image to clipboard', () => {
  // This test is dubious, as it totally on the environment where the test is run which is mocked.
  it('should allow copy image to clipboard', () => {
    expect(canCopyImageToClipboard()).toEqual(true);
  });
});

describe('automatic stack grouping', () => {
  test('groups automatic stacks when nobody is signed in', () => {
    expect(isGroupingAutoStacks()).toBe(true);
    expect(isStackGrouped({ source: StackSource.Auto })).toBe(true);
  });

  test('follows the preference for automatic stacks only', async ({ data }) => {
    data.setPreferences(factory.preferences({ stacks: { groupAuto: false } }));
    await authManager.load();

    expect(isGroupingAutoStacks()).toBe(false);
    expect(isStackGrouped({ source: StackSource.Auto })).toBe(false);
    expect(isStackGrouped({ source: StackSource.Manual })).toBe(true);
    expect(isStackGrouped({})).toBe(true);
  });

  test('groups every stack while the preference is on', async ({ data }) => {
    data.setPreferences(factory.preferences({ stacks: { groupAuto: true } }));
    await authManager.load();

    expect(isStackGrouped({ source: StackSource.Auto })).toBe(true);
    expect(isStackGrouped({ source: StackSource.Manual })).toBe(true);
  });
});
