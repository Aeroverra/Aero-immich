import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import PrivateAlbumsModal from '#lib/modals/PrivateAlbumsModal.svelte';
import { handleAlbumRemoteUpdate, handleMarkPrivateAlbums } from '#lib/services/private-mode.service.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { modalManager } from '@immich/ui';

describe('handleMarkPrivateAlbums', () => {
  const plainAlbum = factory.album({ isPrivate: false });
  const sharedAlbum = factory.album({ isPrivate: false, shared: true });
  const privateAlbum = factory.album({ isPrivate: true });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('lists the non-private albums the assets appear in and proceeds when they are kept', async ({ api }) => {
    api.on({
      getAllAlbums: ({ params }) => ({
        json: params?.assetId === 'asset-1' ? [plainAlbum, privateAlbum] : [plainAlbum, sharedAlbum],
      }),
    });
    const show = vi.spyOn(modalManager, 'show').mockResolvedValue('keep' as never);

    const result = await handleMarkPrivateAlbums(['asset-1', 'asset-2']);

    expect(result).toBe(true);
    expect(api.getAllAlbums.calls).toHaveLength(2);
    expect(show).toHaveBeenCalledExactlyOnceWith(PrivateAlbumsModal, { albums: [plainAlbum, sharedAlbum] });
    expect(api.removeAssetFromAlbum).not.toHaveBeenCalled();
  });

  test('skips the dialog when the assets are in no non-private album', async ({ api }) => {
    api.on({ getAllAlbums: () => ({ json: [privateAlbum] }) });
    const show = vi.spyOn(modalManager, 'show');

    const result = await handleMarkPrivateAlbums(['asset-1']);

    expect(result).toBe(true);
    expect(show).not.toHaveBeenCalled();
  });

  test('does not proceed when cancelled', async ({ api }) => {
    api.on({ getAllAlbums: () => ({ json: [plainAlbum] }) });
    vi.spyOn(modalManager, 'show').mockResolvedValue(undefined as never);

    const result = await handleMarkPrivateAlbums(['asset-1']);

    expect(result).toBe(false);
    expect(api.removeAssetFromAlbum).not.toHaveBeenCalled();
  });

  test('removes only the assets that are in each album before proceeding when asked to', async ({ api }) => {
    api.on({
      getAllAlbums: ({ params }) => ({
        json: params?.assetId === 'asset-1' ? [plainAlbum, sharedAlbum] : [sharedAlbum],
      }),
      removeAssetFromAlbum: () => ({ json: [] }),
    });
    vi.spyOn(modalManager, 'show').mockResolvedValue('remove' as never);

    const result = await handleMarkPrivateAlbums(['asset-1', 'asset-2']);

    expect(result).toBe(true);
    expect(api.removeAssetFromAlbum).toHaveBeenCalledWith({
      params: { id: plainAlbum.id },
      body: { ids: ['asset-1'] },
    });
    expect(api.removeAssetFromAlbum).toHaveBeenCalledWith({
      params: { id: sharedAlbum.id },
      body: { ids: ['asset-1', 'asset-2'] },
    });
  });

  test('does not proceed when a removal fails', async ({ api, logger }) => {
    api.on({
      getAllAlbums: () => ({ json: [plainAlbum] }),
      removeAssetFromAlbum: () => ({ status: 500, json: { message: 'Server error', statusCode: 500 } }),
    });
    vi.spyOn(modalManager, 'show').mockResolvedValue('remove' as never);

    const result = await handleMarkPrivateAlbums(['asset-1']);

    expect(result).toBe(false);
    expect(api.removeAssetFromAlbum).toHaveBeenCalledWith({
      params: { id: plainAlbum.id },
      body: { ids: ['asset-1'] },
    });
    expect(logger.error).toHaveBeenCalledWith(/\[handleError\].*500/);
  });
});

describe('handleAlbumRemoteUpdate', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('reloads the album', async ({ data, api }) => {
    const album = factory.album();
    data.addAlbums(album);
    const invalidate = vi.spyOn(privateModeManager, 'invalidate').mockImplementation(() => {});

    await handleAlbumRemoteUpdate(album.id);

    expect(api.getAlbumInfo).toHaveBeenCalledWith({ params: { id: album.id } });
    expect(invalidate).not.toHaveBeenCalled();
  });

  test('reloads everything private-dependent when the album is no longer visible', async ({ api }) => {
    api.on({ getAlbumInfo: () => ({ status: 400, json: { message: 'Bad Request', statusCode: 400 } }) });
    const invalidate = vi.spyOn(privateModeManager, 'invalidate').mockImplementation(() => {});

    await handleAlbumRemoteUpdate(crypto.randomUUID());

    expect(invalidate).toHaveBeenCalledOnce();
  });
});
