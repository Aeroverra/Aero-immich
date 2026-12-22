import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import type { TimelineAsset } from '#lib/managers/timeline-manager/types.ts';
import AddUsersModal from '#lib/modals/AddUsersModal.svelte';
import AlbumEditModal from '#lib/modals/AlbumEditModal.svelte';
import AlbumOptionsModal from '#lib/modals/AlbumOptionsModal.svelte';
import SharedLinkCreateModal from '#lib/modals/SharedLinkCreateModal.svelte';
import {
  addAssetsToAlbumsMutation,
  addUsersToAlbumMutation,
  deleteAlbumMutation,
  removeUserFromAlbumMutation,
  updateAlbumInfoMutation,
  updateAlbumUserMutation,
} from '#lib/queries/album.query.ts';
import { executeMutation } from '#lib/queries/client.ts';
import { Route } from '#lib/route.ts';
import { confirmAddPrivateAssets } from '#lib/services/private-mode.service.ts';
import { createAlbumAndRedirect } from '#lib/utils/album-utils.ts';
import { downloadArchive } from '#lib/utils/asset-utils.ts';
import { openFileUploadDialog } from '#lib/utils/file-uploader.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { AlbumUserRole, type AlbumResponseDto, type UserResponseDto } from '@immich/sdk';
import { modalManager, type ActionItem } from '@immich/ui';
import {
  mdiCogOutline,
  mdiDownload,
  mdiExitToApp,
  mdiImageOutline,
  mdiLink,
  mdiPin,
  mdiPinOutline,
  mdiPlus,
  mdiPlusBoxOutline,
  mdiRenameOutline,
  mdiShareVariantOutline,
  mdiTrashCanOutline,
  mdiUpload,
} from '@mdi/js';
import { type MessageFormatter } from 'svelte-i18n';
import { goto } from '$app/navigation';
import { page } from '$app/state';

export const isAlbumOwner = (album: AlbumResponseDto) => album.albumUsers[0].user.id === authManager.user.id;
export const isAlbumEditor = (album: AlbumResponseDto) =>
  isAlbumOwner(album) ||
  album.albumUsers.find(({ user: { id } }) => id === authManager.user.id)?.role === AlbumUserRole.Editor;

export const getAlbumsActions = ($t: MessageFormatter) => {
  const Create: ActionItem = {
    title: $t('create_album'),
    icon: mdiPlusBoxOutline,
    onAction: () => createAlbumAndRedirect(),
  };

  return { Create };
};

export const getAlbumActions = ($t: MessageFormatter, album: AlbumResponseDto) => {
  const isOwned = isAlbumOwner(album);
  const isEditor = isAlbumEditor(album);

  const AddUsers: ActionItem = {
    title: $t('add_user'),
    icon: mdiPlus,
    color: 'primary',
    onAction: () =>
      modalManager.show(AddUsersModal, {
        excludedUserIds: album.albumUsers.map(({ user: { id } }) => id),
        // TODO that explicit UserResponseDto[] shouldn't be necessary, but svelte's types seem to be messed up right now and AlbumAddUsersModal has a bad type
        onAddUsers: async (users: UserResponseDto[]) => !!(await handleAddUsersToAlbum(album, users)),
      }),
  };

  const CreateSharedLink: ActionItem = {
    title: $t('create_link'),
    icon: mdiLink,
    color: 'primary',
    onAction: () => modalManager.show(SharedLinkCreateModal, { albumId: album.id, hasPrivate: album.isPrivate }),
  };

  const Delete: ActionItem = {
    title: $t('delete_album'),
    icon: mdiTrashCanOutline,
    $if: () => isOwned,
    onAction: () => handleDeleteAlbum(album),
  };

  const Download: ActionItem = {
    title: $t('download'),
    icon: mdiDownload,
    $if: () => album.assetCount > 0,
    onAction: () => handleDownloadAlbum(album),
  };

  const Edit: ActionItem = {
    title: $t('edit_album'),
    icon: mdiRenameOutline,
    $if: () => isEditor,
    onAction: () => modalManager.show(AlbumEditModal, { album }),
  };

  const Leave: ActionItem = {
    title: $t('leave_album'),
    icon: mdiExitToApp,
    $if: () => !isOwned,
    onAction: () => handleLeaveAlbum(album),
  };

  const Options: ActionItem = {
    title: $t('options'),
    icon: mdiCogOutline,
    $if: () => album.assetCount > 0,
    onAction: () => modalManager.show(AlbumOptionsModal, { album, readOnly: !isOwned }),
  };

  const Share: ActionItem = {
    title: $t('share'),
    icon: mdiShareVariantOutline,
    $if: () => isOwned,
    onAction: () => modalManager.show(AlbumOptionsModal, { album }),
  };

  const Pin: ActionItem = {
    title: album.isPinned ? $t('unpin_album') : $t('pin_album'),
    icon: album.isPinned ? mdiPin : mdiPinOutline,
    $if: () => isOwned,
    onAction: () => handleToggleAlbumPin(album),
  };

  return { AddUsers, CreateSharedLink, Delete, Download, Edit, Leave, Options, Share, Pin };
};

export const getAlbumAssetActions = ($t: MessageFormatter, album: AlbumResponseDto, asset: { id: string }) => {
  const SetCover: ActionItem = {
    title: $t('set_as_album_cover'),
    icon: mdiImageOutline,
    onAction: () => handleUpdateThumbnail(album, asset.id),
  };

  return { SetCover };
};

export const getAlbumAssetsActions = ($t: MessageFormatter, album: AlbumResponseDto, assets: TimelineAsset[]) => {
  const AddAssets: ActionItem = {
    title: $t('add_assets'),
    color: 'primary',
    icon: mdiPlusBoxOutline,
    $if: () => assets.length > 0,
    onAction: () =>
      handleAddAssetsToAlbums(
        [album.id],
        assets.map(({ id }) => id),
        { hasPrivate: assets.some((asset) => asset.isPrivate), albums: [album] },
      ),
  };

  const Upload: ActionItem = {
    title: $t('select_from_computer'),
    description: $t('album_upload_assets'),
    icon: mdiUpload,
    onAction: () => void openFileUploadDialog({ albumId: album.id }),
  };

  return { AddAssets, Upload };
};

/**
Adds assets to albums. Private assets turn a non-private album private and are exposed in a shared one, so the user
acknowledges that first (unless the caller already did).
*/
export const handleAddAssetsToAlbums = async (
  albumIds: string[],
  assetIds: string[],
  {
    hasPrivate = false,
    albums = [],
    onSuccess,
  }: {
    /** whether any of the assets is private */
    hasPrivate?: boolean;
    /** the target albums, when known: a non-private one turns private, a shared one exposes the assets */
    albums?: AlbumResponseDto[];
    onSuccess?: () => void;
  } = {},
) => {
  const confirmPrivate = hasPrivate ? await confirmAddPrivateAssets(albums) : undefined;
  if (confirmPrivate === false) {
    return;
  }

  await executeMutation(addAssetsToAlbumsMutation, { albumIds, assetIds, confirmPrivate }, { onSuccess });
};

const leaveAlbumPage = (album: AlbumResponseDto) => {
  if (page.params.albumId === album.id) {
    void goto(Route.albums());
  }
};

export const handleUpdateUserAlbumRole = ({
  albumId,
  userId,
  role,
}: {
  albumId: string;
  userId: string;
  role: AlbumUserRole;
}) => executeMutation(updateAlbumUserMutation, [{ id: albumId, userId, updateAlbumUserDto: { role } }]);

export const handleAddUsersToAlbum = async (
  album: AlbumResponseDto,
  users: UserResponseDto[],
  onSuccess?: () => void,
) => {
  const $t = await getFormatter();

  // sharing a private album exposes its private assets to the new users
  return executeMutation(
    addUsersToAlbumMutation,
    [
      {
        id: album.id,
        addUsersDto: {
          albumUsers: users.map(({ id }) => ({ userId: id })),
          confirmPrivate: album.isPrivate || undefined,
        },
      },
    ],
    {
      confirm: album.isPrivate && {
        title: $t('private_mode'),
        prompt: $t('share_private_album_confirmation'),
        confirmText: $t('share'),
      },
      onSuccess,
    },
  );
};

export const handleRemoveUserFromAlbum = async (album: AlbumResponseDto, albumUser: UserResponseDto) => {
  const $t = await getFormatter();

  await executeMutation(removeUserFromAlbumMutation, [{ id: album.id, userId: albumUser.id }], {
    confirm: {
      title: $t('album_remove_user'),
      prompt: $t('album_remove_user_confirmation', { values: { user: albumUser.name } }),
      confirmText: $t('remove_user'),
    },
  });
};

const handleLeaveAlbum = async (album: AlbumResponseDto) => {
  const $t = await getFormatter();

  await executeMutation(removeUserFromAlbumMutation, [{ id: album.id, userId: authManager.user.id }], {
    confirm: { title: $t('leave_album'), prompt: $t('are_you_sure_to_do_this'), confirmText: $t('leave') },
    onSuccess: () => leaveAlbumPage(album),
  });
};

const handleUpdateThumbnail = (album: AlbumResponseDto, assetId: string) =>
  executeMutation(
    () =>
      updateAlbumInfoMutation({
        success: { toast: 'album_cover_updated' },
        error: { toast: 'errors.unable_to_update_album_cover' },
      }),
    [{ id: album.id, updateAlbumDto: { albumThumbnailAssetId: assetId } }],
  );

const handleToggleAlbumPin = (album: AlbumResponseDto) =>
  executeMutation(() => updateAlbumInfoMutation(), [{ id: album.id, updateAlbumDto: { isPinned: !album.isPinned } }]);

export const handleDeleteAlbum = async (album: AlbumResponseDto, options?: { prompt?: boolean; notify?: boolean }) => {
  const $t = await getFormatter();
  const { prompt = true, notify = true } = options ?? {};

  const confirmation =
    album.albumName.length > 0
      ? $t('album_delete_confirmation', { values: { album: album.albumName } })
      : $t('unnamed_album_delete_confirmation');
  const description = $t('album_delete_confirmation_description');

  await executeMutation(
    () =>
      deleteAlbumMutation(
        notify ? { success: { toast: true }, error: { toast: 'errors.unable_to_delete_album' } } : {},
      ),
    [{ id: album.id }],
    {
      confirm: prompt && { prompt: `${confirmation} ${description}` },
      onSuccess: () => leaveAlbumPage(album),
    },
  );
};

export const handleDownloadAlbum = async (album: AlbumResponseDto) => {
  await downloadArchive(album.albumName, { albumId: album.id });
};

/**
A private album is hidden as a whole while private mode is off, so its page cannot stay open.
Returns true when the user was sent back to the albums list.
*/
export const handleAlbumPrivateModeChange = async (album: AlbumResponseDto, enabled: boolean) => {
  if (enabled || !album.isPrivate) {
    return false;
  }

  await goto(Route.albums());
  return true;
};
