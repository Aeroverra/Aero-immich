import { ASSET_VISIBILITY_DEPENDENT_PATHS } from 'src/constants.js';
import {
  AlbumUserRole,
  AssetMetadataKey,
  AssetStatus,
  AssetVisibility,
  DeletedReimportMode,
  UserMetadataKey,
} from 'src/enum.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetDeletedChecksumRepository } from 'src/repositories/asset-deleted-checksum.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { Resource } from 'src/resource-paths.js';
import { getPreferences, getPreferencesPartial } from 'src/utils/preferences.js';

/** The name of the album re-uploads of previously deleted files are collected in (DeletedReimportMode.Album) */
export const DELETED_REIMPORT_ALBUM_NAME = 'Previously deleted';

/** Shared by the upload paths (multipart and resumable), like `addToSharedLink` */
export type DeletedReimportRepos = {
  album: AlbumRepository;
  asset: AssetRepository;
  assetDeletedChecksum: AssetDeletedChecksumRepository;
  event: EventRepository;
  resource: ResourceRepository;
  user: UserRepository;
};

/**
How an upload of this file is handled, or undefined when the owner never permanently deleted the same file.
Motion parts of live photos are never checked, they follow their photo.
*/
export const getDeletedReimport = async (
  repos: Pick<DeletedReimportRepos, 'assetDeletedChecksum' | 'user'>,
  userId: string,
  checksum: Buffer,
  visibility?: AssetVisibility,
) => {
  if (visibility === AssetVisibility.Hidden) {
    return;
  }

  const remembered = await repos.assetDeletedChecksum.get(userId, checksum);
  if (!remembered) {
    return;
  }

  const { deletedReimport } = getPreferences(await repos.user.getMetadata(userId));
  return { mode: deletedReimport.mode, ...remembered };
};

/** The upload was not stored (skip mode): record it, so the owner is told (coalesced by the notification job) */
export const onDeletedReimportSkipped = async (
  repos: Pick<DeletedReimportRepos, 'assetDeletedChecksum' | 'event'>,
  userId: string,
  checksum: Buffer,
) => {
  await repos.assetDeletedChecksum.markReimported(userId, checksum, DeletedReimportMode.Skip);
  await repos.event.emit('AssetDeletedReimport', { userId });
};

/** Trash the stored upload or collect it in the "Previously deleted" album, then tell the owner (coalesced by the notification job) */
export const handleDeletedReimport = async (
  repos: DeletedReimportRepos,
  { userId, assetId, checksum, mode }: { userId: string; assetId: string; checksum: Buffer; mode: DeletedReimportMode },
) => {
  await repos.asset.upsertMetadata(assetId, [
    { key: AssetMetadataKey.DeletedReimport, value: { mode, reimportedAt: new Date().toISOString() } },
  ]);

  if (mode === DeletedReimportMode.Trash) {
    await repos.asset.updateAll([assetId], { deletedAt: new Date(), status: AssetStatus.Trashed });
    repos.resource.send({ userIds: [userId], changed: [Resource.assets(), ...ASSET_VISIBILITY_DEPENDENT_PATHS] });
    await repos.event.emit('AssetTrashAll', { assetIds: [assetId], userId });
  }

  if (mode === DeletedReimportMode.Album) {
    const albumId = await getDeletedReimportAlbum(repos, userId);
    await repos.album.addAssetIds(albumId, [assetId]);
    repos.resource.send({ userIds: [userId], changed: [Resource.album({ id: albumId })] });
    await repos.event.emit('AlbumUpdate', { id: albumId, userIds: [userId], recipientIds: [] });
  }

  await repos.assetDeletedChecksum.markReimported(userId, checksum, mode);
  await repos.event.emit('AssetDeletedReimport', { userId });
};

/** The owner's "Previously deleted" album, created when it does not exist (yet or anymore) */
const getDeletedReimportAlbum = async (repos: DeletedReimportRepos, userId: string) => {
  const preferences = getPreferences(await repos.user.getMetadata(userId));
  if (preferences.deletedReimport.albumId) {
    const album = await repos.album.getById(preferences.deletedReimport.albumId);
    const isOwner = album?.albumUsers.some(({ user, role }) => user.id === userId && role === AlbumUserRole.Owner);
    if (album && isOwner) {
      return album.id;
    }
  }

  const album = await repos.album.create(
    {
      albumName: DELETED_REIMPORT_ALBUM_NAME,
      description: 'Files that were uploaded again after they had been permanently deleted',
      order: preferences.albums.defaultAssetOrder,
    },
    [],
    [{ userId, role: AlbumUserRole.Owner }],
    userId,
  );

  preferences.deletedReimport.albumId = album.id;
  await repos.user.upsertMetadata(userId, {
    key: UserMetadataKey.Preferences,
    value: getPreferencesPartial(preferences),
  });
  repos.resource.send({ userIds: [userId], changed: [Resource.albums(), Resource.myPreferences()] });

  return album.id;
};
