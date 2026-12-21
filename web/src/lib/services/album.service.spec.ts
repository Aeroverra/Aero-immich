import { Route } from '#lib/route.ts';
import {
  handleAddAssetsToAlbums,
  handleAddUsersToAlbum,
  handleAlbumPrivateModeChange,
} from '#lib/services/album.service.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { modalManager } from '@immich/ui';
import { mdiLockOutline } from '@mdi/js';
import { afterEach, describe, expect, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('handleAddUsersToAlbum', () => {
  const users = factory.many(2, () => factory.user());
  const albumUsers = users.map(({ id }) => ({ userId: id }));

  test('adds users to a non-private album without asking', async ({ api }) => {
    const album = factory.album({ isPrivate: false });
    api.on({ addUsersToAlbum: () => ({ json: album }) });
    const showDialog = vi.spyOn(modalManager, 'showDialog');

    await handleAddUsersToAlbum(album, users);

    expect(showDialog).not.toHaveBeenCalled();
    expect(api.addUsersToAlbum).toHaveBeenCalledWith({ params: { id: album.id }, body: { albumUsers } });
  });

  test('asks for confirmation and forwards confirmPrivate for a private album', async ({ api }) => {
    const album = factory.album({ isPrivate: true });
    api.on({ addUsersToAlbum: () => ({ json: album }) });
    const showDialog = vi
      .spyOn(modalManager, 'showDialog')
      .mockReturnValue(Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>);

    await handleAddUsersToAlbum(album, users);

    expect(showDialog).toHaveBeenCalledExactlyOnceWith({
      title: 'private_mode',
      prompt: 'share_private_album_confirmation',
      confirmText: 'share',
    });
    expect(api.addUsersToAlbum).toHaveBeenCalledWith({
      params: { id: album.id },
      body: { albumUsers, confirmPrivate: true },
    });
  });

  test('does nothing when sharing a private album is cancelled', async ({ api }) => {
    const album = factory.album({ isPrivate: true });
    vi.spyOn(modalManager, 'showDialog').mockReturnValue(
      Promise.resolve(false) as ReturnType<typeof modalManager.showDialog>,
    );

    const result = await handleAddUsersToAlbum(album, users);

    expect(result).toBeUndefined();
    expect(api.addUsersToAlbum).not.toHaveBeenCalled();
  });
});

describe('handleAddAssetsToAlbums', () => {
  const assetIds = [crypto.randomUUID(), crypto.randomUUID()];
  const publicAlbum = factory.album({ albumName: 'Trip', isPrivate: false, assetCount: 3 });
  const sharedPublicAlbum = factory.album({ albumName: 'Party', isPrivate: false, assetCount: 3, shared: true });
  const sharedPrivateAlbum = factory.album({ isPrivate: true, assetCount: 3, hasSharedLink: true });

  test('asks before a private asset turns a public album private', async ({ data, api }) => {
    data.addAlbums(publicAlbum);
    const showDialog = vi
      .spyOn(modalManager, 'showDialog')
      .mockReturnValue(Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>);

    await handleAddAssetsToAlbums([publicAlbum.id], assetIds, { hasPrivate: true, albums: [publicAlbum] });

    expect(showDialog).toHaveBeenCalledExactlyOnceWith({
      title: 'private_mode',
      prompt: 'add_to_album_private_prompt',
      confirmText: 'add_to_album_private_confirm',
      confirmColor: 'primary',
      icon: mdiLockOutline,
    });
    expect(api.addAssetsToAlbum).toHaveBeenCalledWith({
      params: { id: publicAlbum.id },
      body: { ids: assetIds, confirmPrivate: true },
    });
  });

  test('does not ask when only public assets go into a public album', async ({ data, api }) => {
    data.addAlbums(publicAlbum);
    const showDialog = vi.spyOn(modalManager, 'showDialog');

    await handleAddAssetsToAlbums([publicAlbum.id], assetIds, { hasPrivate: false, albums: [publicAlbum] });

    expect(showDialog).not.toHaveBeenCalled();
    expect(api.addAssetsToAlbum).toHaveBeenCalledWith({ params: { id: publicAlbum.id }, body: { ids: assetIds } });
  });

  test('folds the shared warning into the same dialog for a shared public album', async ({ data, api }) => {
    data.addAlbums(sharedPublicAlbum);
    const showDialog = vi
      .spyOn(modalManager, 'showDialog')
      .mockReturnValue(Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>);

    await handleAddAssetsToAlbums([sharedPublicAlbum.id], assetIds, { hasPrivate: true, albums: [sharedPublicAlbum] });

    expect(showDialog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ prompt: 'add_to_album_private_prompt add_to_album_shared_private_prompt' }),
    );
    expect(api.addAssetsToAlbum).toHaveBeenCalledWith({
      params: { id: sharedPublicAlbum.id },
      body: { ids: assetIds, confirmPrivate: true },
    });
  });

  test('only warns about sharing for an album that is already private', async ({ data, api }) => {
    data.addAlbums(sharedPrivateAlbum);
    const showDialog = vi
      .spyOn(modalManager, 'showDialog')
      .mockReturnValue(Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>);

    await handleAddAssetsToAlbums([sharedPrivateAlbum.id], assetIds, {
      hasPrivate: true,
      albums: [sharedPrivateAlbum],
    });

    expect(showDialog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ prompt: 'add_to_album_shared_private_prompt' }),
    );
    expect(api.addAssetsToAlbum).toHaveBeenCalledWith({
      params: { id: sharedPrivateAlbum.id },
      body: { ids: assetIds, confirmPrivate: true },
    });
  });

  test('does not ask for an empty album, which is private from the start', async ({ data, api }) => {
    const newAlbum = factory.album({ isPrivate: false, assetCount: 0 });
    data.addAlbums(newAlbum);
    const showDialog = vi.spyOn(modalManager, 'showDialog');

    await handleAddAssetsToAlbums([newAlbum.id], assetIds, { hasPrivate: true, albums: [newAlbum] });

    expect(showDialog).not.toHaveBeenCalled();
    expect(api.addAssetsToAlbum).toHaveBeenCalledWith({ params: { id: newAlbum.id }, body: { ids: assetIds } });
  });

  test('forwards confirmPrivate to the multi-album request as well', async ({ data, api }) => {
    data.addAlbums([publicAlbum, sharedPublicAlbum]);
    api.on({ addAssetsToAlbums: () => ({ json: { success: true } }) });
    const showDialog = vi
      .spyOn(modalManager, 'showDialog')
      .mockReturnValue(Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>);

    await handleAddAssetsToAlbums([publicAlbum.id, sharedPublicAlbum.id], assetIds, {
      hasPrivate: true,
      albums: [publicAlbum, sharedPublicAlbum],
    });

    expect(showDialog).toHaveBeenCalledOnce();
    expect(api.addAssetsToAlbums).toHaveBeenCalledWith({
      body: { albumIds: [publicAlbum.id, sharedPublicAlbum.id], assetIds, confirmPrivate: true },
    });
  });

  test('adds nothing when cancelled', async ({ data, api }) => {
    data.addAlbums(publicAlbum);
    vi.spyOn(modalManager, 'showDialog').mockReturnValue(
      Promise.resolve(false) as ReturnType<typeof modalManager.showDialog>,
    );
    const onSuccess = vi.fn();

    await handleAddAssetsToAlbums([publicAlbum.id], assetIds, { hasPrivate: true, albums: [publicAlbum], onSuccess });

    expect(api.addAssetsToAlbum).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });
});

describe('handleAlbumPrivateModeChange', () => {
  test('navigates to the albums list when the mode turns off on a private album', async ({ router }) => {
    const result = await handleAlbumPrivateModeChange(factory.album({ isPrivate: true }), false);

    expect(result).toBe(true);
    expect(router.url.pathname).toBe(Route.albums());
  });

  test('stays on a non-private album', async ({ router }) => {
    const result = await handleAlbumPrivateModeChange(factory.album({ isPrivate: false }), false);

    expect(result).toBe(false);
    expect(router.history).toHaveLength(0);
  });

  test('stays on a private album when the mode turns on', async ({ router }) => {
    const result = await handleAlbumPrivateModeChange(factory.album({ isPrivate: true }), true);

    expect(result).toBe(false);
    expect(router.history).toHaveLength(0);
  });
});
