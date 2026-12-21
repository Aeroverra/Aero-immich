import { AssetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { factory } from '#test/unit/factories.ts';
import { AssetVisibility } from '@immich/sdk';

describe('AssetMultiSelectManager', () => {
  let sut: AssetMultiSelectManager;

  beforeEach(() => {
    sut = new AssetMultiSelectManager();
  });

  it('calculates derived values from selection', () => {
    sut.selectAsset(factory.timelineAsset({ isFavorite: true, visibility: AssetVisibility.Archive, isTrashed: true }));
    sut.selectAsset(
      factory.timelineAsset({ isFavorite: true, visibility: AssetVisibility.Timeline, isTrashed: false }),
    );

    expect(sut.selectionActive).toBe(true);
    expect(sut.isAllTrashed).toBe(false);
    expect(sut.isAllArchived).toBe(false);
    expect(sut.isAllFavorite).toBe(true);
  });

  it('tracks private and non-private assets separately so mixed selections can go both ways', () => {
    sut.selectAsset(factory.timelineAsset({ isPrivate: true }));
    expect(sut.isAllPrivate).toBe(true);
    expect(sut.hasPrivate).toBe(true);
    expect(sut.hasNonPrivate).toBe(false);

    sut.selectAsset(factory.timelineAsset({ isPrivate: false }));
    expect(sut.isAllPrivate).toBe(false);
    expect(sut.hasPrivate).toBe(true);
    expect(sut.hasNonPrivate).toBe(true);
  });

  it('only counts owned assets for hasPrivate and hasNonPrivate', () => {
    const [user, partner] = factory.many(2, () => factory.user());
    sut.selectAsset(factory.timelineAsset({ ownerId: user.id, isPrivate: false }));
    sut.selectAsset(factory.timelineAsset({ ownerId: partner.id, isPrivate: true }));

    const cleanup = $effect.root(() => {
      authManager.setUser(user);
      authManager.setPreferences(factory.preferences());
      expect(sut.hasNonPrivate).toBe(true);
      expect(sut.hasPrivate).toBe(false);
    });

    cleanup();
    queryClient.clear();
  });

  it('updates isAllUserOwned when the active user changes', () => {
    const [user1, user2] = factory.many(2, () => factory.user());
    sut.selectAsset(factory.timelineAsset({ ownerId: user1.id }));

    const cleanup = $effect.root(() => {
      expect(sut.isAllUserOwned).toBe(false);

      authManager.setUser(user1);
      authManager.setPreferences(factory.preferences());
      expect(sut.isAllUserOwned).toBe(true);

      authManager.setUser(user2);
      expect(sut.isAllUserOwned).toBe(false);
    });

    cleanup();
    queryClient.clear();
  });
});
