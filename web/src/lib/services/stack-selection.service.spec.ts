import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import type { TimelineAsset } from '#lib/managers/timeline-manager/types.ts';
import StackSelectionModal from '#lib/modals/StackSelectionModal.svelte';
import {
  getCollapsedStackIds,
  resolveAssetStackIds,
  resolveStackSelection,
} from '#lib/services/stack-selection.service.ts';
import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { StackActionMode, StackSource, type AssetResponseDto } from '@immich/sdk';
import { modalManager } from '@immich/ui';
import { afterEach, describe, expect, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

const signIn = async (data: MockData, mode = StackActionMode.Ask) => {
  data.setPreferences(factory.preferences({ stackActions: { mode } }));
  await authManager.load();
};

/**
a stack of the given size in the mock server, and its primary asset as the timeline shows it; automatic by default,
since only automatic stacks follow the stackActions preference
*/
const addStack = (data: MockData, size: number, source = StackSource.Auto) => {
  const assets = factory.many(size, () => factory.asset());
  data.addAssets(assets);
  const stack = factory.stack({ assets, source });
  data.addStacks(stack);
  return { stack, primary: toTimelineAsset(assets[0]), memberIds: assets.slice(1).map(({ id }) => id) };
};

const choose = (choice?: { includeStacked: boolean; remember: boolean }) =>
  vi.spyOn(modalManager, 'show').mockResolvedValue(choice as never);

const ids = (assets: Array<TimelineAsset | AssetResponseDto>) => assets.map(({ id }) => id);

describe('getCollapsedStackIds', () => {
  test('lists each stack that hides assets once', () => {
    const plain = factory.timelineAsset();
    const primary = factory.timelineAsset({ stack: { id: 'stack-1', primaryAssetId: 'x', assetCount: 3 } });
    const other = factory.timelineAsset({ stack: { id: 'stack-1', primaryAssetId: 'x', assetCount: 3 } });
    const single = factory.timelineAsset({ stack: { id: 'stack-2', primaryAssetId: 'y', assetCount: 1 } });

    expect(getCollapsedStackIds([plain, primary, other, single])).toEqual(['stack-1']);
  });
});

describe('resolveStackSelection', () => {
  test('acts on the selection as is when it holds no stack', async ({ data, api }) => {
    await signIn(data);
    const show = vi.spyOn(modalManager, 'show');
    const plain = factory.timelineAsset();

    await expect(resolveStackSelection([plain])).resolves.toEqual([plain.id]);

    expect(show).not.toHaveBeenCalled();
    expect(api.getStack).not.toHaveBeenCalled();
  });

  test('asks and keeps the top items only', async ({ data, api }) => {
    await signIn(data);
    const { primary } = addStack(data, 3);
    const plain = factory.timelineAsset();
    const show = choose({ includeStacked: false, remember: false });

    await expect(resolveStackSelection([primary, plain])).resolves.toEqual([primary.id, plain.id]);

    expect(show).toHaveBeenCalledExactlyOnceWith(StackSelectionModal, { stackCount: 1 });
    expect(api.updateMyPreferences).not.toHaveBeenCalled();
  });

  test('asks and adds the stacked assets after the selection', async ({ data, api }) => {
    await signIn(data);
    const { stack, primary, memberIds } = addStack(data, 3);
    const plain = factory.timelineAsset();
    choose({ includeStacked: true, remember: false });

    await expect(resolveStackSelection([primary, plain])).resolves.toEqual([primary.id, plain.id, ...memberIds]);

    expect(api.getStack).toHaveBeenCalledWith({ params: { id: stack.id } });
  });

  test('cancels when the dialog is closed', async ({ data }) => {
    await signIn(data);
    const { primary } = addStack(data, 2);
    choose();

    await expect(resolveStackSelection([primary])).resolves.toBeUndefined();
  });

  test('remembers the choice in the user preferences', async ({ data, api, settle }) => {
    await signIn(data);
    const { primary, memberIds } = addStack(data, 2);
    choose({ includeStacked: true, remember: true });

    await expect(resolveStackSelection([primary])).resolves.toEqual([primary.id, ...memberIds]);
    await settle();

    expect(api.updateMyPreferences).toHaveBeenCalledWith({ body: { stackActions: { mode: StackActionMode.Stack } } });
    expect(authManager.preferences.stackActions.mode).toBe(StackActionMode.Stack);
  });

  test('uses a remembered top items only choice without asking', async ({ data }) => {
    await signIn(data, StackActionMode.Primary);
    const { primary } = addStack(data, 3);
    const show = vi.spyOn(modalManager, 'show');

    await expect(resolveStackSelection([primary])).resolves.toEqual([primary.id]);

    expect(show).not.toHaveBeenCalled();
  });

  test('always acts on every asset of a manual stack, without asking', async ({ data }) => {
    const show = vi.spyOn(modalManager, 'show');
    for (const mode of [StackActionMode.Ask, StackActionMode.Primary]) {
      await signIn(data, mode);
      const { primary, memberIds } = addStack(data, 3, StackSource.Manual);
      const plain = factory.timelineAsset();

      await expect(resolveStackSelection([primary, plain])).resolves.toEqual([primary.id, plain.id, ...memberIds]);
    }

    expect(show).not.toHaveBeenCalled();
  });

  test('only asks about the automatic stacks of a mixed selection', async ({ data }) => {
    await signIn(data);
    const auto = addStack(data, 3);
    const manual = addStack(data, 2, StackSource.Manual);
    const show = choose({ includeStacked: false, remember: false });

    await expect(resolveStackSelection([auto.primary, manual.primary])).resolves.toEqual([
      auto.primary.id,
      manual.primary.id,
      ...manual.memberIds,
    ]);

    expect(show).toHaveBeenCalledExactlyOnceWith(StackSelectionModal, { stackCount: 1 });
  });

  test('uses a remembered include choice without asking', async ({ data }) => {
    await signIn(data, StackActionMode.Stack);
    const { primary, memberIds } = addStack(data, 3);
    const show = vi.spyOn(modalManager, 'show');

    await expect(resolveStackSelection([primary])).resolves.toEqual([primary.id, ...memberIds]);

    expect(show).not.toHaveBeenCalled();
  });

  test('keeps the primary asset of a stack that cannot be loaded, like a partner stack', async ({ data }) => {
    await signIn(data, StackActionMode.Stack);
    const { primary, memberIds } = addStack(data, 2);
    const partner = factory.timelineAsset({
      stack: { id: crypto.randomUUID(), primaryAssetId: crypto.randomUUID(), assetCount: 2 },
    });

    await expect(resolveStackSelection([primary, partner])).resolves.toEqual([primary.id, partner.id, ...memberIds]);
  });

  test('loads many stacks with a single search', async ({ data, api }) => {
    await signIn(data, StackActionMode.Stack);
    const stacks = Array.from({ length: 25 }, () => addStack(data, 2));
    const other = addStack(data, 2);
    api.on({ searchStacks: () => ({ json: [...stacks, other].map(({ stack }) => stack) }) });

    const result = await resolveStackSelection(stacks.map(({ primary }) => primary));

    expect(api.searchStacks.calls).toHaveLength(1);
    expect(api.getStack).not.toHaveBeenCalled();
    expect(result).toHaveLength(50);
    expect(result).toEqual(expect.arrayContaining(stacks.flatMap(({ stack }) => ids(stack.assets))));
    expect(result).not.toContain(other.memberIds[0]);
  });

  test('acts on the primary assets only without a signed in user', async ({ api }) => {
    const show = vi.spyOn(modalManager, 'show');
    const primary = factory.timelineAsset({
      stack: { id: crypto.randomUUID(), primaryAssetId: crypto.randomUUID(), assetCount: 2 },
    });

    await expect(resolveStackSelection([primary])).resolves.toEqual([primary.id]);

    expect(show).not.toHaveBeenCalled();
    expect(api.getStack).not.toHaveBeenCalled();
  });
});

describe('resolveAssetStackIds', () => {
  test('acts on the asset alone outside a stack', async ({ data, api }) => {
    await signIn(data);
    const plain = factory.asset();

    await expect(resolveAssetStackIds(plain)).resolves.toEqual([plain.id]);

    expect(api.getStack).not.toHaveBeenCalled();
  });

  test('adds the other assets of a manual stack', async ({ data }) => {
    await signIn(data);
    const { stack } = addStack(data, 3, StackSource.Manual);
    const [primary, member, other] = stack.assets;

    await expect(resolveAssetStackIds({ id: member.id, stack })).resolves.toEqual([member.id, primary.id, other.id]);
  });

  test('acts on the asset alone in an automatic stack or one that cannot be loaded', async ({ data }) => {
    await signIn(data);
    const { stack, primary } = addStack(data, 2);

    await expect(resolveAssetStackIds({ id: primary.id, stack })).resolves.toEqual([primary.id]);

    const partner = factory.asset();
    await expect(resolveAssetStackIds({ id: partner.id, stack: { id: crypto.randomUUID() } })).resolves.toEqual([
      partner.id,
    ]);
  });
});
