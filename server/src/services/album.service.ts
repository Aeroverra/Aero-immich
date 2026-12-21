import { BadRequestException, Injectable } from '@nestjs/common';
import {
  AddUsersDto,
  AlbumAddAssetsDto,
  AlbumForAssetsResponseDto,
  AlbumResponseDto,
  AlbumStatisticsResponseDto,
  AlbumsAddAssetsDto,
  AlbumsAddAssetsResponseDto,
  AlbumsForAssetsDto,
  CreateAlbumDto,
  GetAlbumsDto,
  MapAlbumDto,
  UpdateAlbumDto,
  UpdateAlbumUserDto,
  mapAlbum,
} from 'src/dtos/album.dto.js';
import { BulkIdErrorReason, BulkIdResponseDto, BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import { AuthDto, isMetadataHidden } from 'src/dtos/auth.dto.js';
import { MapMarkerResponseDto } from 'src/dtos/map.dto.js';
import { AlbumUserRole, Permission } from 'src/enum.js';
import { AlbumAssetCount } from 'src/repositories/album.repository.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import { isPrivateMode, requirePrivateMode, toPrivateScope } from 'src/utils/access.js';
import { addAssets, removeAssets } from 'src/utils/asset.util.js';
import { isViewUnrestricted, type PrivateScope } from 'src/utils/database.js';
import { asDateTimeString } from 'src/utils/date.js';
import { findOrFail } from 'src/utils/misc.js';
import { getPreferences } from 'src/utils/preferences.js';

const getUserIds = (album: { albumUsers: { user: { id: string } }[] }) => album.albumUsers.map(({ user }) => user.id);

// Shared-link viewers see everything the owner put behind the link, private assets included.
const toAlbumScope = (auth: AuthDto): PrivateScope =>
  auth.sharedLink ? { privateMode: true, userId: auth.user.id } : toPrivateScope(auth);

type AlbumViewMetadata = {
  metadata?: AlbumAssetCount;
  /** the active view hides every asset of this non-empty album */
  isHidden: boolean;
  albumThumbnailAssetId: string | null;
  hiddenByViewCount?: number;
};

// an album whose contents reach someone other than the owner: other album users or a shared link
const isAlbumShared = (album: { albumUsers: unknown[]; sharedLinks: unknown[] }) =>
  album.albumUsers.length > 1 || album.sharedLinks.length > 0;

const mapAlbumMetadata = (metadata?: AlbumAssetCount) => ({
  startDate: asDateTimeString(metadata?.startDate ?? undefined),
  endDate: asDateTimeString(metadata?.endDate ?? undefined),
  assetCount: metadata?.assetCount ?? 0,
  // lastModifiedAssetTimestamp is only used in mobile app, please remove if not need
  lastModifiedAssetTimestamp: asDateTimeString(metadata?.lastModifiedAssetTimestamp ?? undefined),
});

@Injectable()
export class AlbumService extends BaseService {
  async getStatistics(auth: AuthDto): Promise<AlbumStatisticsResponseDto> {
    const privateMode = isPrivateMode(auth);
    const [owned, shared, notShared] = await Promise.all([
      this.albumRepository.getAll(auth.user.id, { isOwned: true, privateMode }),
      this.albumRepository.getAll(auth.user.id, { isShared: true, privateMode }),
      this.albumRepository.getAll(auth.user.id, { isOwned: true, isShared: false, privateMode }),
    ]);

    const scope = toAlbumScope(auth);
    const countVisible = async (albums: { id: string; albumThumbnailAssetId: string | null }[]) => {
      if (isViewUnrestricted(scope.view) || albums.length === 0) {
        return albums.length;
      }
      const metadata = await this.getViewMetadata(auth, albums, scope);
      return albums.filter((album) => !metadata.get(album.id)?.isHidden).length;
    };

    return {
      owned: await countVisible(owned),
      shared: await countVisible(shared),
      notShared: await countVisible(notShared),
    };
  }

  async getAll(auth: AuthDto, { assetId, ...rest }: GetAlbumsDto): Promise<AlbumResponseDto[]> {
    const ownerId = auth.user.id;
    await this.albumRepository.updateThumbnails();

    const scope = toAlbumScope(auth);
    const albums = assetId
      ? await this.albumRepository.getByAssetId(ownerId, assetId, scope)
      : await this.albumRepository.getAll(ownerId, { ...rest, privateMode: scope.privateMode });

    return this.mapAlbumList(auth, albums, scope);
  }

  async getAllForAssets(auth: AuthDto, { assetIds }: AlbumsForAssetsDto): Promise<AlbumForAssetsResponseDto[]> {
    if (assetIds.length === 0) {
      return [];
    }

    await this.albumRepository.updateThumbnails();

    const scope = toAlbumScope(auth);
    const albums = await this.albumRepository.getForAssetIds(auth.user.id, assetIds, scope);
    const assetIdsByAlbum = new Map(albums.map((album) => [album.id, album.assetIds]));
    const mapped = await this.mapAlbumList(auth, albums, scope);

    return mapped.map((album) => ({ album, assetIds: assetIdsByAlbum.get(album.id)! }));
  }

  /** Albums for a listing: asset count, dates and cover follow the active view, albums it hides entirely are dropped */
  private async mapAlbumList(
    auth: AuthDto,
    albums: Parameters<typeof mapAlbum>[0][],
    scope: PrivateScope,
  ): Promise<AlbumResponseDto[]> {
    if (albums.length === 0) {
      return [];
    }

    const albumMetadata = await this.getViewMetadata(auth, albums, scope);

    return albums
      .filter((album) => !albumMetadata.get(album.id)?.isHidden)
      .map((album) => {
        const { metadata, albumThumbnailAssetId, hiddenByViewCount } = albumMetadata.get(album.id)!;
        return {
          ...mapAlbum(album),
          albumThumbnailAssetId,
          sharedLinks: undefined,
          ...mapAlbumMetadata(metadata),
          hiddenByViewCount,
        };
      });
  }

  async get(auth: AuthDto, id: string): Promise<AlbumResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [id] });
    await this.albumRepository.updateThumbnails();
    const album = await this.findOrFail(id, auth.user.id);

    const hasSharedUsers = album.albumUsers && album.albumUsers.length > 1;
    const hasSharedLink = album.sharedLinks && album.sharedLinks.length > 0;
    const isShared = hasSharedUsers || hasSharedLink;
    const scope = toAlbumScope(auth);

    return {
      ...(await this.mapWithMetadata(album, scope, auth)),
      contributorCounts:
        isShared && !auth.sharedLink ? await this.albumRepository.getContributorCounts(album.id, scope) : undefined,
    };
  }

  /**
  Album counts, dates and covers follow the active view: they are computed from the assets that pass it, a cover
  the view hides is replaced by the newest visible asset, and a non-empty album whose assets are all hidden is
  hidden itself. The number of hidden assets is reported only while private mode is unlocked.
  */
  private async getViewMetadata(
    auth: AuthDto | undefined,
    albums: { id: string; albumThumbnailAssetId: string | null }[],
    scope: PrivateScope,
  ): Promise<Map<string, AlbumViewMetadata>> {
    const ids = albums.map((album) => album.id);
    const visibleMetadata = await this.albumRepository.getMetadataForIds(ids, scope);
    const visible = new Map(visibleMetadata.map((metadata) => [metadata.albumId, metadata]));

    const totalMetadata = isViewUnrestricted(scope.view)
      ? undefined
      : await this.albumRepository.getMetadataForIds(ids, { ...scope, view: null });
    const total = totalMetadata && new Map(totalMetadata.map((metadata) => [metadata.albumId, metadata.assetCount]));

    const result = new Map<string, AlbumViewMetadata>();
    for (const album of albums) {
      const metadata = visible.get(album.id);
      if (!total) {
        result.set(album.id, { metadata, isHidden: false, albumThumbnailAssetId: album.albumThumbnailAssetId });
        continue;
      }

      const visibleCount = metadata?.assetCount ?? 0;
      const hiddenCount = (total.get(album.id) ?? 0) - visibleCount;
      result.set(album.id, {
        metadata,
        isHidden: visibleCount === 0 && hiddenCount > 0,
        albumThumbnailAssetId: metadata?.hasThumbnail ? album.albumThumbnailAssetId : (metadata?.firstAssetId ?? null),
        hiddenByViewCount: auth && isPrivateMode(auth) && hiddenCount > 0 ? hiddenCount : undefined,
      });
    }

    return result;
  }

  async getMapMarkers(auth: AuthDto, id: string): Promise<MapMarkerResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [id] });

    if (isMetadataHidden(auth)) {
      return [];
    }

    return this.mapRepository.getAlbumMapMarkers(id, toAlbumScope(auth));
  }

  async create(auth: AuthDto, dto: CreateAlbumDto): Promise<AlbumResponseDto> {
    const albumUsers = (dto.albumUsers || []).filter(({ userId }) => userId !== auth.user.id);

    for (const { userId } of albumUsers) {
      const exists = await this.userRepository.get(userId, {});
      if (!exists) {
        this.logger.debug('Album creation failed: user not found');
        throw new BadRequestException('Invalid user');
      }
    }

    const allowedAssetIdsSet = await this.checkAccess({
      auth,
      permission: Permission.AssetShare,
      ids: dto.assetIds || [],
    });
    const assetIds = [...allowedAssetIdsSet].map((id) => id);

    // creating a shared album with private assets shares them with the other users
    if (albumUsers.length > 0 && !dto.confirmPrivate && (await this.sharedLinkRepository.hasPrivateAssets(assetIds))) {
      throw new BadRequestException('Album contains private assets, confirmPrivate is required');
    }

    const userMetadata = await this.userRepository.getMetadata(auth.user.id);

    const album = await this.albumRepository.create(
      {
        albumName: dto.albumName,
        description: dto.description,
        albumThumbnailAssetId: assetIds[0] || null,
        order: getPreferences(userMetadata).albums.defaultAssetOrder,
      },
      assetIds,
      [{ userId: auth.user.id, role: AlbumUserRole.Owner }, ...albumUsers],
      auth.user.id,
    );
    this.resourceRepository.send({
      userIds: [auth.user.id, ...albumUsers.map(({ userId }) => userId)],
      changed: [Resource.albums()],
    });

    for (const { userId } of albumUsers) {
      await this.eventRepository.emit('AlbumInvite', { id: album.id, userId, senderName: auth.user.name });
    }

    // the album_asset trigger derives isPrivate after the insert, so re-read the flag
    const created = assetIds.length > 0 ? await this.albumRepository.getById(album.id, auth.user.id) : null;

    return this.mapWithMetadata({ ...album, isPrivate: created?.isPrivate ?? album.isPrivate }, toAlbumScope(auth));
  }

  async update(auth: AuthDto, id: string, dto: UpdateAlbumDto): Promise<AlbumResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AlbumUpdate, ids: [id] });

    const album = await this.findOrFail(id, auth.user.id);

    if (dto.albumThumbnailAssetId) {
      const results = await this.albumRepository.getAssetIds(id, [dto.albumThumbnailAssetId]);
      if (results.size === 0) {
        throw new BadRequestException('Invalid album thumbnail');
      }
    }
    const updatedAlbum = await this.albumRepository.update(
      album.id,
      {
        id: album.id,
        albumName: dto.albumName,
        description: dto.description,
        albumThumbnailAssetId: dto.albumThumbnailAssetId,
        isActivityEnabled: dto.isActivityEnabled,
        isPinned: dto.isPinned,
        order: dto.order,
      },
      auth.user.id,
    );
    this.resourceRepository.send({ userIds: getUserIds(album), changed: [Resource.album({ id })] });

    return this.mapWithMetadata(updatedAlbum, toAlbumScope(auth));
  }

  async delete(auth: AuthDto, id: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.AlbumDelete, ids: [id] });
    const album = await this.findOrFail(id, auth.user.id);

    await this.albumRepository.delete(id);
    this.resourceRepository.send({
      userIds: getUserIds(album),
      changed: [Resource.albumStatistics()],
      deleted: [Resource.album({ id })],
    });
    for (const [userId, sharedLinks] of Map.groupBy(album.sharedLinks, ({ userId }) => userId)) {
      this.resourceRepository.send({
        userIds: [userId],
        deleted: sharedLinks.map((link) => Resource.sharedLink(link)),
      });
    }
  }

  async addAssets(auth: AuthDto, id: string, dto: AlbumAddAssetsDto): Promise<BulkIdResponseDto[]> {
    const album = await this.findOrFail(id, auth.user.id);
    await this.requireAccess({ auth, permission: Permission.AlbumAssetCreate, ids: [id] });

    // adding into a private album makes the new assets private, which needs an unlocked session
    if (album.isPrivate) {
      requirePrivateMode(auth);
    }

    // adding private assets to a shared album shares them with the other users and link viewers
    if (!dto.confirmPrivate && isAlbumShared(album)) {
      const shareable = await this.checkAccess({ auth, permission: Permission.AssetShare, ids: dto.ids });
      if (await this.sharedLinkRepository.hasPrivateAssets([...shareable])) {
        throw new BadRequestException('Album contains private assets, confirmPrivate is required');
      }
    }

    const results = await addAssets(
      auth,
      { access: this.accessRepository, bulk: this.albumRepository },
      { parentId: id, assetIds: dto.ids, permission: Permission.AssetShare },
    );

    const { id: firstNewAssetId } = results.find(({ success }) => success) || {};
    if (firstNewAssetId) {
      await this.albumRepository.update(
        id,
        {
          id,
          updatedAt: new Date(),
          albumThumbnailAssetId: album.albumThumbnailAssetId ?? firstNewAssetId,
        },
        auth.user.id,
      );

      const userIds = getUserIds(album);
      this.resourceRepository.send({ userIds, changed: [Resource.album({ id })] });
      const recipientIds = userIds.filter((userId) => userId !== auth.user.id);
      await this.eventRepository.emit('AlbumUpdate', { id, userIds, recipientIds });
    }

    return results;
  }

  async addAssetsToAlbums(auth: AuthDto, dto: AlbumsAddAssetsDto): Promise<AlbumsAddAssetsResponseDto> {
    const results: AlbumsAddAssetsResponseDto = {
      success: false,
      error: BulkIdErrorReason.DUPLICATE,
    };

    const allowedAlbumIds = await this.checkAccess({
      auth,
      permission: Permission.AlbumAssetCreate,
      ids: dto.albumIds,
    });
    if (allowedAlbumIds.size === 0) {
      results.error = BulkIdErrorReason.NO_PERMISSION;
      return results;
    }

    const allowedAssetIds = await this.checkAccess({ auth, permission: Permission.AssetShare, ids: dto.assetIds });
    if (allowedAssetIds.size === 0) {
      results.error = BulkIdErrorReason.NO_PERMISSION;
      return results;
    }

    // every album is checked before anything is written, so a refused album leaves the others untouched
    let hasPrivateAssets: boolean | undefined;
    const pending: { albumId: string; albumThumbnailAssetId: string; albumUsers: { user: { id: string } }[] }[] = [];
    const albumAssetValues: { albumId: string; assetId: string }[] = [];
    for (const albumId of allowedAlbumIds) {
      const existingAssetIds = await this.albumRepository.getAssetIds(albumId, [...allowedAssetIds]);
      const notPresentAssetIds = [...allowedAssetIds.difference(existingAssetIds)];
      if (notPresentAssetIds.length === 0) {
        continue;
      }
      const album = await this.findOrFail(albumId, auth.user.id);
      // adding into a private album makes the new assets private, which needs an unlocked session
      if (album.isPrivate) {
        requirePrivateMode(auth);
      }
      // adding private assets to a shared album shares them with the other users and link viewers
      if (!dto.confirmPrivate && isAlbumShared(album)) {
        hasPrivateAssets ??= await this.sharedLinkRepository.hasPrivateAssets([...allowedAssetIds]);
        if (hasPrivateAssets) {
          throw new BadRequestException('Album contains private assets, confirmPrivate is required');
        }
      }

      for (const assetId of notPresentAssetIds) {
        albumAssetValues.push({ albumId, assetId });
      }
      pending.push({
        albumId,
        albumThumbnailAssetId: album.albumThumbnailAssetId ?? notPresentAssetIds[0],
        albumUsers: album.albumUsers,
      });
    }

    const events: { id: string; userIds: string[]; recipientIds: string[] }[] = [];
    for (const { albumId, albumThumbnailAssetId, albumUsers } of pending) {
      results.error = undefined;
      results.success = true;
      await this.albumRepository.update(
        albumId,
        { id: albumId, updatedAt: new Date(), albumThumbnailAssetId },
        auth.user.id,
      );
      const userIds = getUserIds({ albumUsers });
      const recipientIds = userIds.filter((userId) => userId !== auth.user.id);
      events.push({ id: albumId, userIds, recipientIds });
    }

    await this.albumRepository.addAssetIdsToAlbums(albumAssetValues);
    for (const event of events) {
      this.resourceRepository.send({ userIds: event.userIds, changed: [Resource.album(event)] });
      await this.eventRepository.emit('AlbumUpdate', event);
    }

    return results;
  }

  async removeAssets(auth: AuthDto, id: string, dto: BulkIdsDto): Promise<BulkIdResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AlbumAssetDelete, ids: [id] });

    const album = await this.findOrFail(id, auth.user.id);
    const results = await removeAssets(
      auth,
      { access: this.accessRepository, bulk: this.albumRepository },
      { parentId: id, assetIds: dto.ids, canAlwaysRemove: Permission.AlbumDelete },
    );

    const removedIds = results.filter(({ success }) => success).map(({ id }) => id);
    if (removedIds.length > 0) {
      if (album.albumThumbnailAssetId && removedIds.includes(album.albumThumbnailAssetId)) {
        await this.albumRepository.updateThumbnails();
      }

      const userIds = getUserIds(album);
      this.resourceRepository.send({ userIds, changed: [Resource.album({ id })] });
      await this.eventRepository.emit('AlbumUpdate', { id, userIds, recipientIds: [] });

      // removing a file from the owner's "Previously deleted" album keeps it: forget its checksum
      const owner = album.albumUsers.find(({ role }) => role === AlbumUserRole.Owner);
      if (owner) {
        const { deletedReimport } = getPreferences(await this.userRepository.getMetadata(owner.user.id));
        if (deletedReimport.albumId === id) {
          await this.assetDeletedChecksumRepository.forgetAssets(removedIds);
        }
      }
    }

    return results;
  }

  async addUsers(auth: AuthDto, id: string, { albumUsers, confirmPrivate }: AddUsersDto): Promise<AlbumResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AlbumShare, ids: [id] });

    const album = await this.findOrFail(id, auth.user.id);

    if (album.isPrivate && !confirmPrivate) {
      throw new BadRequestException('Album contains private assets, confirmPrivate is required');
    }
    const addedUserIds: string[] = [];

    for (const { userId, role } of albumUsers) {
      if (role === AlbumUserRole.Owner) {
        throw new BadRequestException('Cannot add another owner');
      }

      const exists = album.albumUsers.some(({ user: { id } }) => id === userId);
      if (exists) {
        continue;
      }

      const user = await this.userRepository.get(userId, {});
      if (!user) {
        this.logger.debug('Adding user to album failed: user not found');
        throw new BadRequestException('Invalid user');
      }

      await this.albumUserRepository.create({ userId, albumId: id, role });
      addedUserIds.push(userId);
      await this.eventRepository.emit('AlbumInvite', { id, userId, senderName: auth.user.name });
    }

    if (addedUserIds.length > 0) {
      this.resourceRepository.send({
        userIds: [...getUserIds(album), ...addedUserIds],
        changed: [Resource.album({ id }), Resource.albumStatistics()],
      });
    }

    return this.mapWithMetadata(await this.findOrFail(id, auth.user.id), toAlbumScope(auth));
  }

  async removeUser(auth: AuthDto, id: string, userId: string): Promise<void> {
    const album = await this.findOrFail(id, auth.user.id);

    const exists = album.albumUsers.find(({ user: { id } }) => id === userId);
    if (!exists) {
      throw new BadRequestException('Album not shared with user');
    }

    if (
      exists.role === AlbumUserRole.Owner &&
      album.albumUsers.filter(({ role }) => role === AlbumUserRole.Owner).length === 1
    ) {
      throw new BadRequestException('Cannot remove the last album owner');
    }

    // non-admin can remove themselves
    if (auth.user.id !== userId) {
      await this.requireAccess({ auth, permission: Permission.AlbumShare, ids: [id] });
    }

    await this.albumUserRepository.delete({ albumId: id, userId });
    this.resourceRepository.send({
      userIds: getUserIds(album),
      changed: [Resource.album({ id }), Resource.albumStatistics()],
    });
  }

  async updateUser(auth: AuthDto, id: string, userId: string, dto: UpdateAlbumUserDto): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.AlbumShare, ids: [id] });

    const album = await this.findOrFail(id, userId);
    const owner = album.albumUsers[0];

    if (owner.user.id === userId) {
      throw new BadRequestException('User is owner');
    }

    await this.albumUserRepository.update({ albumId: id, userId }, { role: dto.role });
    this.resourceRepository.send({ userIds: getUserIds(album), changed: [Resource.album({ id })] });
  }

  private findOrFail(id: string, authUserId: string) {
    return findOrFail(() => this.albumRepository.getById(id, authUserId), 'Album');
  }

  private async mapWithMetadata(album: MapAlbumDto, scope: PrivateScope, auth?: AuthDto): Promise<AlbumResponseDto> {
    const albumMetadata = await this.getViewMetadata(auth, [album], scope);
    const { metadata, albumThumbnailAssetId, hiddenByViewCount } = albumMetadata.get(album.id)!;
    return {
      ...mapAlbum(album, { auth }),
      ...mapAlbumMetadata(metadata),
      albumThumbnailAssetId,
      hiddenByViewCount,
    };
  }
}
