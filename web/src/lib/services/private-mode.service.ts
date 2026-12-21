import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import PrivateAlbumsModal from '#lib/modals/PrivateAlbumsModal.svelte';
import {
  getAlbumInfoQuery,
  getAlbumsByAssetQuery,
  invalidateAlbums,
  removeAssetFromAlbumMutation,
} from '#lib/queries/album.query.ts';
import { executeMutation, queryClient } from '#lib/queries/client.ts';
import { handleError } from '#lib/utils/handle-error.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { type AlbumResponseDto } from '@immich/sdk';
import { modalManager } from '@immich/ui';
import { mdiLockOutline } from '@mdi/js';

export type PrivateAlbumsChoice = 'keep' | 'remove';

/**
Marking assets private also makes every non-private album they appear in private, which hides those albums
while the mode is off. Lists them and lets the user keep them as they are, pull the selected assets out of them
first (so the albums stay visible), or cancel. Resolves to true when marking may go ahead.
*/
export const handleMarkPrivateAlbums = async (assetIds: string[]) => {
  const albums = new Map<string, { album: AlbumResponseDto; assetIds: string[] }>();
  try {
    for (const assetId of assetIds) {
      // always ask the server, a stale membership list would turn an album private without a warning
      for (const album of await queryClient.query({ ...getAlbumsByAssetQuery(assetId), staleTime: 0 })) {
        if (album.isPrivate) {
          continue;
        }
        const entry = albums.get(album.id) ?? { album, assetIds: [] };
        entry.assetIds.push(assetId);
        albums.set(album.id, entry);
      }
    }
  } catch (error) {
    const $t = await getFormatter();
    handleError(error, $t('error_loading_albums'));
    return false;
  }

  if (albums.size === 0) {
    return true;
  }

  const choice = await modalManager.show(PrivateAlbumsModal, {
    albums: [...albums.values()].map(({ album }) => album),
  });
  if (!choice) {
    return false;
  }

  if (choice === 'remove') {
    for (const { album, assetIds: ids } of albums.values()) {
      const results = await executeMutation(removeAssetFromAlbumMutation, [{ id: album.id, bulkIdsDto: { ids } }]);
      if (!results) {
        return false;
      }
      eventManager.emit('AlbumRemoveAssets', { assetIds: ids, albumIds: [album.id] });
    }
  }

  return true;
};

/**
Adding private assets to an album turns a non-private album private (hiding it while the mode is off) and exposes
them to everyone a shared album is shared with. Asks the user to acknowledge that. Resolves to undefined when there
is nothing to acknowledge, true when the user went ahead and false when they cancelled.
*/
export const confirmAddPrivateAssets = async (albums: AlbumResponseDto[]): Promise<boolean | undefined> => {
  const $t = await getFormatter();

  // an empty album (e.g. one created for this selection) is private from the start, nothing gets hidden
  const becomingPrivate = albums.filter((album) => !album.isPrivate && album.assetCount > 0);
  const shared = albums.filter((album) => album.shared || album.hasSharedLink);
  const sentences = [];
  if (becomingPrivate.length > 0) {
    sentences.push(
      $t('add_to_album_private_prompt', {
        values: { album: becomingPrivate.map(({ albumName }) => albumName).join(', ') },
      }),
    );
  }
  if (shared.length > 0) {
    sentences.push($t('add_to_album_shared_private_prompt', { values: { count: shared.length } }));
  }

  if (sentences.length === 0) {
    return;
  }

  return modalManager.showDialog({
    title: $t('private_mode'),
    prompt: sentences.join(' '),
    confirmText: $t('add_to_album_private_confirm'),
    confirmColor: 'primary',
    icon: mdiLockOutline,
  });
};

/** Everything uploaded into a private album becomes private through the album, so the whole batch is confirmed once. */
export const confirmUploadToPrivateAlbum = async (album: AlbumResponseDto): Promise<boolean> => {
  const $t = await getFormatter();

  const sentences = [$t('upload_to_private_album_prompt', { values: { album: album.albumName } })];
  if (album.shared || album.hasSharedLink) {
    sentences.push($t('add_to_album_shared_private_prompt', { values: { count: 1 } }));
  }

  return modalManager.showDialog({
    title: $t('private_mode'),
    prompt: sentences.join(' '),
    confirmText: $t('upload_to_private_album_confirm'),
    confirmColor: 'primary',
    icon: mdiLockOutline,
  });
};

/**
The server announced that an album changed (on_album_update): another user edited it, or one of its assets
turned private and took the album with it. Reloading it updates the album page, the lists and the recent
albums in place; when it is no longer visible to this user (a private album while the mode is off answers 400,
an unshared one 404) everything derived from the private flag reloads instead, which drops it from every
list and sends its page back to the albums list.
*/
export const handleAlbumRemoteUpdate = async (id: string) => {
  try {
    await queryClient.query({ ...getAlbumInfoQuery(id), staleTime: 0 });
  } catch {
    privateModeManager.invalidate();
    return;
  }

  // the album page reads the refreshed album from the cache; the lists refetch, which also adds one that became
  // visible again
  await invalidateAlbums();
};
