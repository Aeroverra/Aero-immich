import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { StackSource } from '@immich/sdk';
import { canCopyImageToClipboard, isGroupingAutoStacks, isStackGrouped, withoutShownStacks } from './asset-utils';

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

describe('withoutShownStacks', () => {
  const boost = { id: 'boost', source: StackSource.Manual };
  const burst = { id: 'burst', source: StackSource.Auto };
  const asset = (id: string, stack?: { id: string; source: StackSource }) => ({ id, stack });

  test('keeps the first asset of each stack, across pages', () => {
    const page1 = withoutShownStacks([asset('video', boost), asset('plain'), asset('burst-1', burst)], []);
    const page2 = withoutShownStacks([asset('boosted', boost), asset('burst-2', burst), asset('other')], page1);

    expect(page1.map(({ id }) => id)).toEqual(['video', 'plain', 'burst-1']);
    expect(page2.map(({ id }) => id)).toEqual(['other']);
  });

  test('keeps every photo of an automatic stack while those are not grouped', async ({ data }) => {
    data.setPreferences(factory.preferences({ stacks: { groupAuto: false } }));
    await authManager.load();

    const results = withoutShownStacks(
      [asset('video', boost), asset('boosted', boost), asset('burst-1', burst), asset('burst-2', burst)],
      [],
    );

    expect(results.map(({ id }) => id)).toEqual(['video', 'burst-1', 'burst-2']);
  });
});
