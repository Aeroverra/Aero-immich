import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { AuthSharedLink, type ViewFilter } from 'src/database.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { PersonUserRole } from 'src/dtos/person.dto.js';
import { AlbumUserRole, Permission } from 'src/enum.js';
import { AccessRepository, type AssetAccessOptions } from 'src/repositories/access.repository.js';
import { PersonId } from 'src/repositories/person.repository.js';
import type { PrivateScope } from 'src/utils/database.js';

export type GrantedRequest = {
  requested: Permission[];
  current: Permission[];
};

export const isGranted = ({ requested, current }: GrantedRequest) => {
  if (current.includes(Permission.All)) {
    return true;
  }

  return new Set(current).isSupersetOf(new Set(requested));
};

export const areSetsEqual = <T>(setA: Set<T>, setB: Set<T>): boolean => {
  return setA.size === setB.size && setA.isSupersetOf(setB);
};

export type AccessRequest = {
  auth: AuthDto;
  permission: Permission;
  ids: Set<string> | string[];
};

export type AccessPersonRequest = {
  auth: AuthDto;
  permission: Permission;
  ids: Set<PersonId> | PersonId[];
};

type SharedLinkAccessRequest = { sharedLink: AuthSharedLink; permission: Permission; ids: Set<string> };
type OtherAccessRequest = { auth: AuthDto; permission: Permission; ids: Set<string> };

export const requireUploadAccess = (auth: AuthDto | null): AuthDto => {
  if (!auth || (auth.sharedLink && !auth.sharedLink.allowUpload)) {
    throw new UnauthorizedException();
  }
  return auth;
};

export const requireQuota = (auth: AuthDto, size: number) => {
  if (auth.user.quotaSizeInBytes !== null && auth.user.quotaSizeInBytes < auth.user.quotaUsageInBytes + size) {
    throw new BadRequestException('Quota has been exceeded!');
  }
};

/** a hidden tag does not exist while private mode is locked, so filtering by it is refused like an unknown tag */
export const requireVisibleTags = async (access: AccessRepository, auth: AuthDto, tagIds?: string[] | null) => {
  if (!tagIds || tagIds.length === 0 || isPrivateMode(auth)) {
    return;
  }

  const owned = await access.tag.checkOwnerAccess(auth.user.id, new Set(tagIds), true);
  const visible = await access.tag.checkOwnerAccess(auth.user.id, owned, false);
  if (visible.size < owned.size) {
    throw new BadRequestException(`Not found or no ${Permission.TagRead} access`);
  }
};

export const requireAccess = async (access: AccessRepository, request: AccessRequest) => {
  const allowedIds = await checkAccess(access, request);
  if (!areSetsEqual(new Set(request.ids), allowedIds)) {
    throw new BadRequestException(`Not found or no ${request.permission} access`);
  }
};

const PERSON_READ_ROLES = [PersonUserRole.Read, PersonUserRole.Write, PersonUserRole.Admin];
const PERSON_WRITE_ROLES = [PersonUserRole.Write, PersonUserRole.Admin];
const PERSON_ADMIN_ROLES = [PersonUserRole.Admin];

const asStringSet = (source: Set<PersonId>): Set<string> =>
  new Set(source.values().map((item) => `${item.personGroupId}/$${item.ownerId}`));

export const requirePersonAccess = async (access: AccessRepository, request: AccessPersonRequest) => {
  const allowedIds = await checkPersonAccess(access, request);
  if (!areSetsEqual(asStringSet(new Set(request.ids)), asStringSet(allowedIds))) {
    throw new BadRequestException(`Not found or no ${request.permission} access`);
  }
};

export const checkPersonAccess = async (
  access: AccessRepository,
  { ids, auth, permission }: AccessPersonRequest,
): Promise<Set<PersonId>> => {
  const idSet = Array.isArray(ids) ? new Set(ids) : ids;
  if (idSet.size === 0) {
    return new Set<PersonId>();
  }

  switch (permission) {
    case Permission.PersonRead: {
      return access.person.checkAccess(auth.user.id, idSet, PERSON_READ_ROLES);
    }

    case Permission.PersonUpdate: {
      return access.person.checkAccess(auth.user.id, idSet, PERSON_WRITE_ROLES);
    }

    case Permission.PersonDelete:
    case Permission.PersonMerge: {
      return access.person.checkAccess(auth.user.id, idSet, PERSON_ADMIN_ROLES);
    }

    default: {
      return new Set();
    }
  }
};

export const requireLivePhotoAccess = async (access: AccessRepository, auth: AuthDto, livePhotoVideoId: string) => {
  if (!auth.sharedLink) {
    return requireAccess(access, { auth, permission: Permission.AssetUpdate, ids: [livePhotoVideoId] });
  }

  const ids = new Set([livePhotoVideoId]);
  const [linked, owned] = await Promise.all([
    access.asset.checkSharedLinkAccess(auth.sharedLink.id, ids),
    // the shared link already bounds the asset, and links may carry private assets
    access.asset.checkOwnerAccess(auth.user.id, ids, { hasElevatedPermission: false, privateMode: true }),
  ]);
  if (!linked.intersection(owned).has(livePhotoVideoId)) {
    throw new BadRequestException(`Not found or no ${Permission.AssetUpdate} permission`);
  }
};

export const checkAccess = async (
  access: AccessRepository,
  { ids, auth, permission }: AccessRequest,
): Promise<Set<string>> => {
  const idSet = Array.isArray(ids) ? new Set(ids) : ids;
  if (idSet.size === 0) {
    return new Set<string>();
  }

  return auth.sharedLink
    ? checkSharedLinkAccess(access, { sharedLink: auth.sharedLink, permission, ids: idSet })
    : checkOtherAccess(access, { auth, permission, ids: idSet });
};

const checkSharedLinkAccess = async (
  access: AccessRepository,
  request: SharedLinkAccessRequest,
): Promise<Set<string>> => {
  const { sharedLink, permission, ids } = request;
  const sharedLinkId = sharedLink.id;

  switch (permission) {
    case Permission.AssetRead: {
      return await access.asset.checkSharedLinkAccess(sharedLinkId, ids);
    }

    case Permission.AssetView: {
      return await access.asset.checkSharedLinkAccess(sharedLinkId, ids);
    }

    case Permission.AssetDownload: {
      return sharedLink.allowDownload ? await access.asset.checkSharedLinkAccess(sharedLinkId, ids) : new Set();
    }

    case Permission.AssetUpload: {
      return sharedLink.allowUpload ? ids : new Set();
    }

    case Permission.AlbumRead: {
      return await access.album.checkSharedLinkAccess(sharedLinkId, ids);
    }

    case Permission.AlbumDownload: {
      return sharedLink.allowDownload ? await access.album.checkSharedLinkAccess(sharedLinkId, ids) : new Set();
    }

    case Permission.AlbumAssetCreate: {
      return sharedLink.allowUpload ? await access.album.checkSharedLinkAccess(sharedLinkId, ids) : new Set();
    }

    default: {
      return new Set<string>();
    }
  }
};

const toAssetAccessOptions = (auth: AuthDto): AssetAccessOptions => ({
  hasElevatedPermission: !!auth.session?.hasElevatedPermission,
  privateMode: isPrivateMode(auth),
});

/**
Reads also respect the session's view: an asset the view hides looks like it does not exist. Writes do not, so
an action on an asset that just left the view (tagging it out, undo) keeps working.
*/
const toAssetReadAccessOptions = (auth: AuthDto): AssetAccessOptions => {
  const view = getActiveView(auth);
  return { ...toAssetAccessOptions(auth), ...(view && { view }) };
};

/** the view as a trailing argument of an access check, left out entirely when the request has none */
export const viewArgs = (auth: AuthDto): [ViewFilter] | [] => {
  const view = getActiveView(auth);
  return view ? [view] : [];
};

const checkOtherAccess = async (access: AccessRepository, request: OtherAccessRequest): Promise<Set<string>> => {
  const { auth, permission, ids } = request;

  switch (permission) {
    // uses album id
    case Permission.ActivityCreate: {
      return await access.activity.checkCreateAccess(auth.user.id, ids, isPrivateMode(auth));
    }

    // uses activity id
    case Permission.ActivityDelete: {
      const isOwner = await access.activity.checkOwnerAccess(auth.user.id, ids);
      const isAlbumOwner = await access.activity.checkAlbumOwnerAccess(auth.user.id, ids.difference(isOwner));
      return isOwner.union(isAlbumOwner);
    }

    case Permission.AssetRead: {
      const isOwner = await access.asset.checkOwnerAccess(auth.user.id, ids, toAssetReadAccessOptions(auth));
      const isAlbum = await access.asset.checkAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        isPrivateMode(auth),
        ...viewArgs(auth),
      );
      const isPartner = await access.asset.checkPartnerAccess(
        auth.user.id,
        ids.difference(isOwner).difference(isAlbum),
        ...viewArgs(auth),
      );
      return isOwner.union(isAlbum).union(isPartner);
    }

    case Permission.AssetShare: {
      const isOwner = await access.asset.checkOwnerAccess(auth.user.id, ids, {
        hasElevatedPermission: false,
        privateMode: isPrivateMode(auth),
        ...(getActiveView(auth) && { view: getActiveView(auth) }),
      });
      const isAlbum = await access.asset.checkAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        isPrivateMode(auth),
        ...viewArgs(auth),
      );
      const isPartner = await access.asset.checkPartnerAccess(
        auth.user.id,
        ids.difference(isOwner).difference(isAlbum),
        ...viewArgs(auth),
      );
      return isOwner.union(isAlbum).union(isPartner);
    }

    case Permission.AssetFileDownload: {
      return access.assetFile.checkOwnerAccess(auth.user.id, ids, toAssetReadAccessOptions(auth));
    }

    case Permission.AssetView: {
      const isOwner = await access.asset.checkOwnerAccess(auth.user.id, ids, toAssetReadAccessOptions(auth));
      const isAlbum = await access.asset.checkAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        isPrivateMode(auth),
        ...viewArgs(auth),
      );
      const isPartner = await access.asset.checkPartnerAccess(
        auth.user.id,
        ids.difference(isOwner).difference(isAlbum),
        ...viewArgs(auth),
      );
      return isOwner.union(isAlbum).union(isPartner);
    }

    case Permission.AssetDownload: {
      const isOwner = await access.asset.checkOwnerAccess(auth.user.id, ids, toAssetReadAccessOptions(auth));
      const isAlbum = await access.asset.checkAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        isPrivateMode(auth),
        ...viewArgs(auth),
      );
      const isPartner = await access.asset.checkPartnerAccess(
        auth.user.id,
        ids.difference(isOwner).difference(isAlbum),
        ...viewArgs(auth),
      );
      return isOwner.union(isAlbum).union(isPartner);
    }

    case Permission.AssetUpdate: {
      return await access.asset.checkOwnerAccess(auth.user.id, ids, toAssetAccessOptions(auth));
    }

    case Permission.AssetDelete: {
      return await access.asset.checkOwnerAccess(auth.user.id, ids, toAssetAccessOptions(auth));
    }

    case Permission.AssetCopy: {
      return await access.asset.checkOwnerAccess(auth.user.id, ids, toAssetAccessOptions(auth));
    }

    case Permission.AssetEditGet: {
      return await access.asset.checkOwnerAccess(auth.user.id, ids, toAssetAccessOptions(auth));
    }

    case Permission.AssetEditCreate: {
      return await access.asset.checkOwnerAccess(auth.user.id, ids, toAssetAccessOptions(auth));
    }

    case Permission.AssetEditDelete: {
      return await access.asset.checkOwnerAccess(auth.user.id, ids, toAssetAccessOptions(auth));
    }

    case Permission.AssetFileRead: {
      return await access.assetFile.checkOwnerAccess(auth.user.id, ids, toAssetReadAccessOptions(auth));
    }

    case Permission.AssetFileDelete: {
      return await access.assetFile.checkOwnerAccess(auth.user.id, ids, toAssetAccessOptions(auth));
    }

    case Permission.AlbumRead: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids, isPrivateMode(auth), ...viewArgs(auth));
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Viewer,
        isPrivateMode(auth),
        ...viewArgs(auth),
      );
      return isOwner.union(isShared);
    }

    case Permission.AlbumAssetCreate: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids, isPrivateMode(auth));
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Editor,
        isPrivateMode(auth),
      );
      return isOwner.union(isShared);
    }

    case Permission.AlbumUpdate: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids, isPrivateMode(auth));
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Editor,
        isPrivateMode(auth),
      );
      return isOwner.union(isShared);
    }

    case Permission.AlbumDelete: {
      return await access.album.checkOwnerAccess(auth.user.id, ids, isPrivateMode(auth));
    }

    case Permission.AlbumShare: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids, isPrivateMode(auth));
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Editor,
        isPrivateMode(auth),
      );
      return isOwner.union(isShared);
    }

    case Permission.AlbumDownload: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids, isPrivateMode(auth), ...viewArgs(auth));
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Viewer,
        isPrivateMode(auth),
        ...viewArgs(auth),
      );
      return isOwner.union(isShared);
    }

    case Permission.AlbumAssetDelete: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids, isPrivateMode(auth));
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Editor,
        isPrivateMode(auth),
      );
      return isOwner.union(isShared);
    }

    case Permission.AssetUpload: {
      return ids.has(auth.user.id) ? new Set([auth.user.id]) : new Set<string>();
    }

    case Permission.ArchiveRead: {
      return ids.has(auth.user.id) ? new Set([auth.user.id]) : new Set();
    }

    case Permission.DuplicateRead:
    case Permission.DuplicateDelete: {
      return access.duplicate.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.AuthDeviceDelete: {
      return await access.authDevice.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.FaceDelete: {
      return access.person.checkFaceOwnerAccess(auth.user.id, ids);
    }

    case Permission.NotificationRead:
    case Permission.NotificationUpdate:
    case Permission.NotificationDelete: {
      return access.notification.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.TagAsset:
    case Permission.TagRead:
    case Permission.TagUpdate:
    case Permission.TagDelete: {
      // hidden tags do not exist while private mode is locked
      return await access.tag.checkOwnerAccess(auth.user.id, ids, ...(isPrivateMode(auth) ? [] : [false]));
    }

    case Permission.ViewRead:
    case Permission.ViewUpdate:
    case Permission.ViewDelete: {
      return await access.view.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.VideoBookmarkRead:
    case Permission.VideoBookmarkUpdate:
    case Permission.VideoBookmarkDelete: {
      return await access.videoBookmark.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.TimelineRead: {
      const isOwner = ids.has(auth.user.id) ? new Set([auth.user.id]) : new Set<string>();
      const isPartner = await access.timeline.checkPartnerAccess(auth.user.id, ids.difference(isOwner));
      return isOwner.union(isPartner);
    }

    case Permission.TimelineDownload: {
      return ids.has(auth.user.id) ? new Set([auth.user.id]) : new Set();
    }

    case Permission.MemoryRead: {
      return access.memory.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.MemoryUpdate: {
      return access.memory.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.MemoryDelete: {
      return access.memory.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.PersonCreate: {
      return access.person.checkFaceOwnerAccess(auth.user.id, ids);
    }

    case Permission.PersonReassign: {
      return access.person.checkFaceOwnerAccess(auth.user.id, ids);
    }

    case Permission.ClusterGroupAdmin: {
      return access.clusterGroup.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.ClusterGroupRead: {
      const isMember = await access.clusterGroup.checkOwnerAccess(auth.user.id, ids);
      const isInvited = await access.clusterGroup.checkInviteAccess(auth.user.id, ids.difference(isMember));
      return isMember.union(isInvited);
    }

    case Permission.ClusterGroupLeave:
    case Permission.ClusterGroupRequestCreate: {
      return access.clusterGroup.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.ClusterGroupRequestDelete: {
      const isOwner = await access.clusterGroupRequest.checkOwnerAccess(auth.user.id, ids);
      const isGroupMember = await access.clusterGroupRequest.checkGroupAccess(auth.user.id, ids);
      return isOwner.union(isGroupMember);
    }

    case Permission.ClusterGroupRequestRead: {
      return access.clusterGroupRequest.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.PartnerUpdate: {
      return access.partner.checkUpdateAccess(auth.user.id, ids);
    }

    case Permission.PasskeyRead:
    case Permission.PasskeyUpdate:
    case Permission.PasskeyDelete: {
      return access.passkey.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.SessionRead:
    case Permission.SessionUpdate:
    case Permission.SessionDelete:
    case Permission.SessionLock: {
      return access.session.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.StackRead: {
      return access.stack.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.StackUpdate: {
      return access.stack.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.StackDelete: {
      return access.stack.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.WorkflowRead:
    case Permission.WorkflowUpdate:
    case Permission.WorkflowDelete:
    case Permission.WorkflowLogs:
    case Permission.WorkflowRun: {
      return access.workflow.checkOwnerAccess(auth.user.id, ids);
    }

    default: {
      return new Set<string>();
    }
  }
};

export const requireElevatedPermission = (auth: AuthDto) => {
  if (!auth.session?.hasElevatedPermission) {
    throw new UnauthorizedException('Elevated permission is required');
  }
};

export const requirePrivateMode = (auth: AuthDto) => {
  if (!isPrivateMode(auth)) {
    throw new UnauthorizedException('Private mode is required');
  }
};

/**
Private mode is unlocked per session with the PIN code. An API key has no session, so it only gets the same
access when it was explicitly granted `privateMode.access`; `all` does not include it.
*/
export const isPrivateMode = (auth: AuthDto) =>
  !!auth.session?.privateMode || !!auth.apiKey?.permissions.includes(Permission.PrivateModeAccess);

/**
The view that applies to the request. Only login sessions have views: API keys and shared links always see
everything their permissions allow.
*/
export const getActiveView = (auth: AuthDto) => (auth.sharedLink || auth.apiKey ? null : (auth.session?.view ?? null));

export const toPrivateScope = (auth: AuthDto): PrivateScope => {
  const view = getActiveView(auth);
  // the view is left out when there is none, so the scope looks exactly like before views existed
  return { privateMode: isPrivateMode(auth), userId: auth.user.id, ...(view && { view }) };
};
