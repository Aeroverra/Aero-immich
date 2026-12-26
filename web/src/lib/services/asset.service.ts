import { tagPicker, tagPickerFocus } from '#lib/components/tags/tag-picker.svelte.ts';
import { ProjectionType } from '#lib/constants.ts';
import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import type { TimelineAsset } from '#lib/managers/timeline-manager/types.ts';
import { videoTranscriptManager } from '#lib/managers/video-transcript-manager.svelte.ts';
import AssetAddToAlbumModal from '#lib/modals/AssetAddToAlbumModal.svelte';
import AssetDeleteConfirmModal from '#lib/modals/AssetDeleteConfirmModal.svelte';
import AssetPeopleModal from '#lib/modals/AssetPeopleModal.svelte';
import AssetSelectionChangeDateModal from '#lib/modals/AssetSelectionChangeDateModal.svelte';
import AssetTagModal from '#lib/modals/AssetTagModal.svelte';
import AssetUpdateDescriptionConfirmModal from '#lib/modals/AssetUpdateDescriptionConfirmModal.svelte';
import GeolocationPointPickerModal from '#lib/modals/GeolocationPointPickerModal.svelte';
import ProfileImageCropperModal from '#lib/modals/ProfileImageCropperModal.svelte';
import SharedLinkCreateModal from '#lib/modals/SharedLinkCreateModal.svelte';
import { removeAssetFromAlbumMutation } from '#lib/queries/album.query.ts';
import {
  deleteAssetsMutation,
  getAssetInfoQuery,
  runAssetJobsMutation,
  updateAssetMutation,
  updateAssetsMutation,
} from '#lib/queries/asset.query.ts';
import { executeMutation, queryClient, readPreloadedQuery, type ConfirmOptions } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { restoreAssetsMutation } from '#lib/queries/trash.query.ts';
import { Route } from '#lib/route.ts';
import { handleMarkPrivateAlbums } from '#lib/services/private-mode.service.ts';
import {
  resolveAssetStackIds,
  resolveStackSelection,
  resolveStackedAssetIds,
} from '#lib/services/stack-selection.service.ts';
import { showDeleteModal } from '#lib/stores/preferences.store.ts';
import { SlideshowState, slideshowStore } from '#lib/stores/slideshow.store.ts';
import type { LatLng } from '#lib/types.ts';
import { downloadUrl, getAssetMediaUrl, getSharedLink } from '#lib/utils.ts';
import { UNDO_TOAST_TIMEOUT, undoDeleteAssets } from '#lib/utils/actions.ts';
import { delay, getOwnedAssetsWithWarning } from '#lib/utils/asset-utils.ts';
import { handleError } from '#lib/utils/handle-error.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { fromTimelinePlainDateTime, toTimelineAsset } from '#lib/utils/timeline-util.ts';
import {
  AssetJobName,
  AssetTypeEnum,
  AssetVisibility,
  type AlbumResponseDto,
  type AssetJobsDto,
  type AssetResponseDto,
} from '@immich/sdk';
import { modalManager, toastManager, type ActionItem } from '@immich/ui';
import {
  mdiAccountCircleOutline,
  mdiAccountMultipleOutline,
  mdiAlertOutline,
  mdiArchiveArrowDownOutline,
  mdiArchiveArrowUpOutline,
  mdiCalendarEditOutline,
  mdiCogRefreshOutline,
  mdiCompare,
  mdiContentCopy,
  mdiDatabaseRefreshOutline,
  mdiDeleteForeverOutline,
  mdiDeleteOutline,
  mdiDownload,
  mdiDownloadBox,
  mdiFaceRecognition,
  mdiHeadSyncOutline,
  mdiHeart,
  mdiHeartMinusOutline,
  mdiHeartOutline,
  mdiHistory,
  mdiImageRefreshOutline,
  mdiImageRemoveOutline,
  mdiImageSearch,
  mdiInformationOutline,
  mdiLockOpenVariantOutline,
  mdiLockOutline,
  mdiMagnifyMinusOutline,
  mdiMagnifyPlusOutline,
  mdiMapMarkerMultipleOutline,
  mdiMotionPauseOutline,
  mdiMotionPlayOutline,
  mdiPaw,
  mdiPlus,
  mdiPresentationPlay,
  mdiShareVariantOutline,
  mdiSubtitlesOutline,
  mdiTagMultipleOutline,
  mdiTagPlusOutline,
  mdiText,
  mdiTune,
} from '@mdi/js';
import { DateTime } from 'luxon';
import { type MessageFormatter } from 'svelte-i18n';
import { get } from 'svelte/store';

export const getAssetBulkActions = ($t: MessageFormatter, album?: AlbumResponseDto) => {
  const ownedAssets = assetMultiSelectManager.ownedAssets;
  const hasPrivate = assetMultiSelectManager.assets.some((asset) => asset.isPrivate);
  const isAlbumOwner = album?.albumUsers[0].user.id === authManager.user.id;

  const onAction = async (name: AssetJobName) => {
    await handleRunAssetJob({ name, assetIds: ownedAssets.map(({ id }) => id) });
    assetMultiSelectManager.clear();
  };

  // the owned assets of the selection (with a warning about the others), and the assets stacked below them if wanted
  const resolveOwnedStackSelection = () => {
    const ownedIds = new Set(getOwnedAssetsWithWarning(assetMultiSelectManager.assets, authManager.user));
    return resolveStackSelection(assetMultiSelectManager.assets.filter(({ id }) => ownedIds.has(id)));
  };

  // people without a face box to draw (videos, close-ups) are added to and taken off the selection
  const AddPeople: ActionItem = {
    title: $t('people_edit_assets'),
    icon: mdiAccountMultipleOutline,
    $if: () => authManager.preferences.people.enabled && ownedAssets.length > 0,
    onAction: async () => {
      const ids = await resolveStackSelection(ownedAssets);
      if (ids && (await modalManager.show(AssetPeopleModal, { assetIds: ids }))) {
        assetMultiSelectManager.clear();
      }
    },
  };

  const AddToAlbum: ActionItem = {
    title: $t('add_to_album'),
    icon: mdiPlus,
    shortcuts: [{ key: 'l' }],
    onAction: async () => {
      const ids = await resolveStackSelection(assetMultiSelectManager.assets);
      if (ids) {
        await modalManager.show(AssetAddToAlbumModal, { assetIds: ids, hasPrivate });
      }
    },
  };

  const Archive: ActionItem = {
    title: $t('to_archive'),
    icon: mdiArchiveArrowDownOutline,
    shortcuts: [{ key: 'a', shift: true }],
    $if: () => assetMultiSelectManager.isAllUserOwned && !assetMultiSelectManager.isAllArchived,
    onAction: () =>
      handleSetVisibility(
        ownedAssets.filter((asset) => asset.visibility !== AssetVisibility.Archive),
        AssetVisibility.Archive,
      ),
  };

  const ChangeDate: ActionItem = {
    title: $t('change_date'),
    icon: mdiCalendarEditOutline,
    onAction: async () => {
      const ids = await resolveStackSelection(ownedAssets);
      if (!ids) {
        return;
      }

      const initialDate =
        ownedAssets.length === 1 ? fromTimelinePlainDateTime(ownedAssets[0].localDateTime) : DateTime.now();
      if (await modalManager.show(AssetSelectionChangeDateModal, { initialDate, assets: ownedAssets, assetIds: ids })) {
        assetMultiSelectManager.clear();
      }
    },
  };

  const ChangeDescription: ActionItem = {
    title: $t('change_description'),
    icon: mdiText,
    onAction: async () => {
      const ids = await resolveOwnedStackSelection();
      if (!ids) {
        return;
      }

      const description = (await modalManager.show(AssetUpdateDescriptionConfirmModal, {})) as string | undefined;
      if (!description) {
        return;
      }

      await executeMutation(
        () => updateAssetsMutation({ error: { toast: 'errors.unable_to_change_description' } }),
        [{ assetBulkUpdateDto: { ids, description } }],
        { onSuccess: () => assetMultiSelectManager.clear() },
      );
    },
  };

  const ChangeLocation: ActionItem = {
    title: $t('change_location'),
    icon: mdiMapMarkerMultipleOutline,
    onAction: async () => {
      const ids = await resolveOwnedStackSelection();
      if (!ids) {
        return;
      }

      const point = (await modalManager.show(GeolocationPointPickerModal, {})) as LatLng | undefined;
      if (!point) {
        return;
      }

      await executeMutation(
        () => updateAssetsMutation({ success: { toast: true }, error: { toast: 'errors.unable_to_update_location' } }),
        [{ assetBulkUpdateDto: { ids, latitude: point.lat, longitude: point.lng } }],
        { onSuccess: () => assetMultiSelectManager.clear() },
      );
    },
  };

  const CreateSharedLink: ActionItem = {
    title: $t('share'),
    icon: mdiShareVariantOutline,
    onAction: async () => {
      const ids = await resolveStackSelection(assetMultiSelectManager.assets);
      if (ids) {
        await modalManager.show(SharedLinkCreateModal, { assetIds: ids, hasPrivate });
      }
    },
  };

  const Favorite: ActionItem = {
    title: $t('to_favorite'),
    icon: mdiHeartOutline,
    $if: () => assetMultiSelectManager.isAllUserOwned && !assetMultiSelectManager.isAllFavorite,
    onAction: () => handleFavoriteAssets(ownedAssets, true),
  };

  // both can show at once for a mixed selection; unmarking only makes sense while private assets are visible
  const MarkPrivate: ActionItem = {
    title: $t('mark_private'),
    icon: mdiLockOutline,
    $if: () => assetMultiSelectManager.hasNonPrivate,
    onAction: () => handleSetPrivateAssets(ownedAssets, true),
  };

  const UnmarkPrivate: ActionItem = {
    title: $t('unmark_private'),
    icon: mdiLockOpenVariantOutline,
    $if: () => privateModeManager.enabled && assetMultiSelectManager.hasPrivate,
    onAction: () => handleSetPrivateAssets(ownedAssets, false),
  };

  const RemoveFromAlbum: ActionItem = {
    title: $t('remove_from_album'),
    icon: mdiImageRemoveOutline,
    shortcuts: [{ key: 'l', shift: true }],
    $if: () => !!album && (isAlbumOwner || assetMultiSelectManager.isAllUserOwned),
    onAction: async () => {
      const ids = await resolveStackSelection(assetMultiSelectManager.assets);
      if (ids) {
        await handleBulkRemoveAssetsFromAlbum(ids, album!);
      }
    },
  };

  const Tag: ActionItem = {
    title: $t('tag_add_edit'),
    icon: mdiTagMultipleOutline,
    $if: () => authManager.preferences.tags.enabled && assetMultiSelectManager.isAllUserOwned,
    onAction: async () => {
      const ids = await resolveStackSelection(assetMultiSelectManager.assets);
      if (ids && (await modalManager.show(AssetTagModal, { assetIds: ids }))) {
        assetMultiSelectManager.clear();
      }
    },
    shortcuts: { key: 't' },
  };

  const Unarchive: ActionItem = {
    title: $t('unarchive'),
    icon: mdiArchiveArrowUpOutline,
    shortcuts: [{ key: 'a', shift: true }],
    $if: () => assetMultiSelectManager.isAllUserOwned && assetMultiSelectManager.isAllArchived,
    onAction: () => handleSetVisibility(ownedAssets, AssetVisibility.Timeline),
  };

  const Unfavorite: ActionItem = {
    title: $t('remove_from_favorites'),
    icon: mdiHeartMinusOutline,
    $if: () => assetMultiSelectManager.isAllUserOwned && assetMultiSelectManager.isAllFavorite,
    onAction: () => handleFavoriteAssets(ownedAssets, false),
  };

  const RefreshFacesJob: ActionItem = {
    title: $t('refresh_faces'),
    icon: mdiHeadSyncOutline,
    onAction: () => onAction(AssetJobName.RefreshFaces),
  };

  const RefreshMetadataJob: ActionItem = {
    title: $t('refresh_metadata'),
    icon: mdiDatabaseRefreshOutline,
    onAction: () => onAction(AssetJobName.RefreshMetadata),
  };

  const RegenerateThumbnailJob: ActionItem = {
    title: $t('refresh_thumbnails'),
    icon: mdiImageRefreshOutline,
    onAction: () => onAction(AssetJobName.RegenerateThumbnail),
  };

  const TranscodeVideoJob: ActionItem = {
    title: $t('refresh_encoded_videos'),
    icon: mdiCogRefreshOutline,
    onAction: () => onAction(AssetJobName.TranscodeVideo),
    $if: () => ownedAssets.every((asset) => asset.isVideo),
  };

  const TranscribeVideoJob: ActionItem = {
    title: $t('transcribe_videos'),
    icon: mdiSubtitlesOutline,
    onAction: () => onAction(AssetJobName.TranscribeVideo),
    $if: () => !!featureFlagsManager.value.videoTranscription && ownedAssets.every((asset) => asset.isVideo),
  };

  return {
    AddPeople,
    AddToAlbum,
    Archive,
    ChangeDate,
    ChangeDescription,
    ChangeLocation,
    CreateSharedLink,
    Favorite,
    MarkPrivate,
    UnmarkPrivate,
    RemoveFromAlbum,
    Tag,
    Unarchive,
    Unfavorite,
    RefreshFacesJob,
    RefreshMetadataJob,
    RegenerateThumbnailJob,
    TranscodeVideoJob,
    TranscribeVideoJob,
  };
};

export const getAssetActions = (
  $t: MessageFormatter,
  asset: AssetResponseDto & { stackPrimaryAssetId?: string },
  album?: AlbumResponseDto,
) => {
  const sharedLink = getSharedLink();
  const authUser = authManager.authenticated ? authManager.user : undefined;
  const isOwner = !!(authUser && authUser.id === asset.ownerId);
  const isAlbumOwner = !!(authUser && authUser.id === album?.albumUsers.at(0)?.user.id);
  const smartSearchEnabled = !!authUser && readPreloadedQuery(getUserConfigQuery()).machineLearning.clip.enabled;
  const isLocked = asset.visibility === AssetVisibility.Locked;
  const isDeletePermanent = asset.isTrashed || !featureFlagsManager.value.trash;

  const Share: ActionItem = {
    title: $t('share'),
    icon: mdiShareVariantOutline,
    $if: () => !!(authUser && !asset.isTrashed && asset.visibility !== AssetVisibility.Locked),
    onAction: () => modalManager.show(SharedLinkCreateModal, { assetIds: [asset.id], hasPrivate: asset.isPrivate }),
  };

  const Download: ActionItem = {
    title: $t('download'),
    icon: mdiDownload,
    shortcuts: { key: 'd', shift: true },
    $if: () => !!authUser,
    onAction: () => handleDownloadAsset(asset, { edited: true }),
  };

  const DownloadOriginal: ActionItem = {
    title: $t('download_original'),
    icon: mdiDownloadBox,
    $if: () => !!authUser && asset.isEdited,
    onAction: () => handleDownloadAsset(asset, { edited: false }),
  };

  const SharedLinkDownload: ActionItem = {
    ...Download,
    $if: () => isOwner || !!sharedLink?.allowDownload,
  };

  const PlayMotionPhoto: ActionItem = {
    title: $t('play_motion_photo'),
    icon: mdiMotionPlayOutline,
    $if: () => !!asset.livePhotoVideoId && !assetViewerManager.isPlayingMotionPhoto,
    onAction: () => {
      assetViewerManager.isPlayingMotionPhoto = true;
    },
  };

  const StopMotionPhoto: ActionItem = {
    title: $t('stop_motion_photo'),
    icon: mdiMotionPauseOutline,
    $if: () => !!asset.livePhotoVideoId && assetViewerManager.isPlayingMotionPhoto,
    onAction: () => {
      assetViewerManager.isPlayingMotionPhoto = false;
    },
  };

  const PlaySlideshow: ActionItem = {
    title: $t('slideshow'),
    icon: mdiPresentationPlay,
    $if: () => asset.visibility !== AssetVisibility.Locked,
    onAction: () => slideshowStore.slideshowState.set(SlideshowState.PlaySlideshow),
  };

  const Favorite: ActionItem = {
    title: $t('to_favorite'),
    icon: mdiHeartOutline,
    $if: () => isOwner && !asset.isFavorite,
    onAction: () => handleFavorite(asset),
    shortcuts: [{ key: 'f' }],
  };

  const Unfavorite: ActionItem = {
    title: $t('unfavorite'),
    icon: mdiHeart,
    $if: () => isOwner && asset.isFavorite,
    onAction: () => handleUnfavorite(asset),
    shortcuts: [{ key: 'f' }],
  };

  const Rate: ActionItem = {
    title: $t('rate_asset'),
    description: $t('rate_asset_description'),
    $if: () => isOwner && authManager.preferences.ratings.enabled,
    onAction: ({ event }) => handleRate(asset, event instanceof KeyboardEvent ? Number(event.key) : NaN),
    shortcuts: [0, 1, 2, 3, 4, 5].map((key) => ({ key: String(key) })),
  };

  const AddToAlbum: ActionItem = {
    title: $t('add_to_album'),
    icon: mdiPlus,
    shortcuts: [{ key: 'l' }],
    $if: () => asset.visibility !== AssetVisibility.Locked && !asset.isTrashed,
    onAction: async () =>
      modalManager.show(AssetAddToAlbumModal, {
        assetIds: await resolveAssetStackIds(asset),
        hasPrivate: asset.isPrivate,
      }),
  };

  const RemoveFromAlbum: ActionItem = {
    title: $t('remove_from_album'),
    icon: mdiImageRemoveOutline,
    shortcuts: [{ key: 'l', shift: true }],
    $if: () => !!album && (isOwner || isAlbumOwner),
    onAction: () => handleRemoveAssetsFromAlbum([asset.id], album!),
  };

  const Offline: ActionItem = {
    title: $t('asset_offline'),
    icon: mdiAlertOutline,
    color: 'danger',
    $if: () => asset.isOffline,
    onAction: () => assetViewerManager.toggleDetailPanel(),
  };

  const ZoomIn: ActionItem = {
    title: $t('zoom_image'),
    icon: mdiMagnifyPlusOutline,
    $if: () => assetViewerManager.canZoomIn(),
    onAction: () => assetViewerManager.emit('Zoom'),
  };

  const ZoomOut: ActionItem = {
    title: $t('zoom_image'),
    icon: mdiMagnifyMinusOutline,
    $if: () => assetViewerManager.canZoomOut(),
    onAction: () => assetViewerManager.emit('Zoom'),
  };

  const Copy: ActionItem = {
    title: $t('copy_image'),
    icon: mdiContentCopy,
    $if: () => assetViewerManager.canCopyImage(),
    onAction: () => assetViewerManager.emit('Copy'),
  };

  const Info: ActionItem = {
    title: $t('info'),
    icon: mdiInformationOutline,
    $if: () => asset.hasMetadata,
    onAction: () => assetViewerManager.toggleDetailPanel(),
    shortcuts: { key: 'i' },
  };

  const Tag: ActionItem = {
    title: $t('add_tag'),
    icon: mdiTagPlusOutline,
    $if: () => authManager.authenticated && authManager.preferences.tags.enabled,
    onAction: async () => {
      // the picker in the detail panel stays open from one asset to the next, the dialog is for the other cases
      const canUsePanel =
        isOwner &&
        asset.hasMetadata &&
        !authManager.isSharedLink &&
        !assetViewerManager.isShowEditor &&
        !assetViewerManager.isEditFacesPanelOpen &&
        get(slideshowStore.slideshowState) === SlideshowState.None;
      if (canUsePanel) {
        assetViewerManager.openDetailPanel();
        tagPicker.isOpen.current = true;
        tagPickerFocus.requestedAt = Date.now();
        return;
      }
      await modalManager.show(AssetTagModal, { assetIds: await resolveAssetStackIds(asset) });
    },
    shortcuts: { key: 't' },
  };

  const TagPeople: ActionItem = {
    title: $t('tag_people'),
    icon: mdiFaceRecognition,
    $if: () => isOwner && asset.type === AssetTypeEnum.Image && !asset.isTrashed,
    onAction: () => assetViewerManager.toggleFaceEditMode(),
    shortcuts: { key: 'p' },
  };

  const Edit: ActionItem = {
    title: $t('editor'),
    icon: mdiTune,
    $if: () =>
      !sharedLink &&
      isOwner &&
      asset.type === AssetTypeEnum.Image &&
      !asset.livePhotoVideoId &&
      asset.exifInfo?.projectionType !== ProjectionType.EQUIRECTANGULAR &&
      !asset.originalPath.toLowerCase().endsWith('.insp') &&
      !asset.originalPath.toLowerCase().endsWith('.gif') &&
      !asset.originalPath.toLowerCase().endsWith('.svg'),
    onAction: () => assetViewerManager.openEditor(),
    shortcuts: [{ key: 'e' }],
  };

  const Trash: ActionItem = {
    title: $t('delete'),
    icon: mdiDeleteOutline,
    $if: () => isOwner && !isDeletePermanent,
    onAction: ({ event }) => (isShiftDelete(event) ? handlePermanentlyDelete(asset) : handleTrash(asset)),
    shortcuts: [{ key: 'Delete' }, { key: 'Delete', shift: true }],
  };

  const PermanentlyDelete: ActionItem = {
    title: $t('permanently_delete'),
    icon: mdiDeleteForeverOutline,
    $if: () => isOwner && isDeletePermanent,
    onAction: () => handlePermanentlyDelete(asset),
    shortcuts: [{ key: 'Delete' }, { key: 'Delete', shift: true }],
  };

  const Restore: ActionItem = {
    title: $t('restore'),
    icon: mdiHistory,
    $if: () => !sharedLink && !isLocked && asset.isTrashed,
    onAction: () => handleRestore(asset),
  };

  const Archive: ActionItem = {
    title: $t('to_archive'),
    icon: mdiArchiveArrowDownOutline,
    $if: () => !sharedLink && isOwner && !isLocked && !asset.isArchived,
    onAction: () => handleArchive(asset),
    shortcuts: [{ key: 'a', shift: true }],
  };

  const Unarchive: ActionItem = {
    title: $t('unarchive'),
    icon: mdiArchiveArrowUpOutline,
    $if: () => !sharedLink && isOwner && !isLocked && asset.isArchived,
    onAction: () => handleUnarchive(asset),
    shortcuts: [{ key: 'a', shift: true }],
  };

  const MarkPrivate: ActionItem = {
    title: $t('mark_private'),
    icon: mdiLockOutline,
    $if: () => !sharedLink && isOwner && !asset.isPrivate,
    onAction: () => handleSetPrivate(asset, true),
  };

  const UnmarkPrivate: ActionItem = {
    title: $t('unmark_private'),
    icon: mdiLockOpenVariantOutline,
    $if: () => !sharedLink && isOwner && asset.isPrivate,
    onAction: () => handleSetPrivate(asset, false),
  };

  const Lock: ActionItem = {
    title: $t('move_to_locked_folder'),
    icon: mdiLockOutline,
    $if: () => !sharedLink && isOwner && !asset.isTrashed && !isLocked,
    onAction: () => handleToggleLocked(asset),
  };

  const Unlock: ActionItem = {
    title: $t('move_off_locked_folder'),
    icon: mdiLockOpenVariantOutline,
    $if: () => !sharedLink && isOwner && !asset.isTrashed && isLocked,
    onAction: () => handleToggleLocked(asset),
  };

  const SetProfilePicture: ActionItem = {
    title: $t('set_as_profile_picture'),
    icon: mdiAccountCircleOutline,
    $if: () => asset.type === AssetTypeEnum.Image && asset.visibility !== AssetVisibility.Locked,
    onAction: () => modalManager.show(ProfileImageCropperModal, { asset }),
  };

  const ViewInTimeline: ActionItem = {
    title: $t('view_in_timeline'),
    icon: mdiImageSearch,
    $if: () => isOwner && asset.visibility !== AssetVisibility.Locked && !asset.isArchived && !asset.isTrashed,
    href: Route.photos({ at: asset.stackPrimaryAssetId ?? asset.id }),
  };

  const ViewSimilar: ActionItem = {
    title: $t('view_similar_photos'),
    icon: mdiCompare,
    $if: () =>
      asset.visibility !== AssetVisibility.Locked && !asset.isArchived && !asset.isTrashed && smartSearchEnabled,
    href: Route.search({ queryAssetId: asset.stackPrimaryAssetId ?? asset.id }),
  };

  const RefreshFacesJob: ActionItem = {
    title: $t('refresh_faces'),
    icon: mdiHeadSyncOutline,
    onAction: () => handleRunAssetJob({ name: AssetJobName.RefreshFaces, assetIds: [asset.id] }),
  };

  const RefreshPetsJob: ActionItem = {
    title: $t('refresh_pets'),
    icon: mdiPaw,
    onAction: () => handleRunAssetJob({ name: AssetJobName.RefreshPets, assetIds: [asset.id] }),
    $if: () => !!featureFlagsManager.value.petRecognition,
  };

  const RefreshMetadataJob: ActionItem = {
    title: $t('refresh_metadata'),
    icon: mdiDatabaseRefreshOutline,
    onAction: () => handleRunAssetJob({ name: AssetJobName.RefreshMetadata, assetIds: [asset.id] }),
  };

  const RegenerateThumbnailJob: ActionItem = {
    title: $t('refresh_thumbnails'),
    icon: mdiImageRefreshOutline,
    onAction: () => handleRunAssetJob({ name: AssetJobName.RegenerateThumbnail, assetIds: [asset.id] }),
  };

  const TranscodeVideoJob: ActionItem = {
    title: $t('refresh_encoded_videos'),
    icon: mdiCogRefreshOutline,
    onAction: () => handleRunAssetJob({ name: AssetJobName.TranscodeVideo, assetIds: [asset.id] }),
    $if: () => asset.type === AssetTypeEnum.Video,
  };

  const hasTranscript = videoTranscriptManager.assetId === asset.id && videoTranscriptManager.segments.length > 0;
  const TranscribeVideoJob: ActionItem = {
    title: hasTranscript ? $t('refresh_transcript') : $t('transcribe_video'),
    icon: mdiSubtitlesOutline,
    onAction: () => handleRunAssetJob({ name: AssetJobName.TranscribeVideo, assetIds: [asset.id] }),
    $if: () => !!featureFlagsManager.value.videoTranscription && asset.type === AssetTypeEnum.Video,
  };

  return {
    Share,
    Download,
    DownloadOriginal,
    SharedLinkDownload,
    Offline,
    Info,
    Favorite,
    Unfavorite,
    Rate,
    PlayMotionPhoto,
    StopMotionPhoto,
    PlaySlideshow,
    AddToAlbum,
    RemoveFromAlbum,
    ZoomIn,
    ZoomOut,
    Copy,
    Tag,
    TagPeople,
    Edit,
    Trash,
    PermanentlyDelete,
    Restore,
    Archive,
    Unarchive,
    MarkPrivate,
    UnmarkPrivate,
    Lock,
    Unlock,
    SetProfilePicture,
    ViewInTimeline,
    ViewSimilar,
    RefreshFacesJob,
    RefreshPetsJob,
    RefreshMetadataJob,
    RegenerateThumbnailJob,
    TranscodeVideoJob,
    TranscribeVideoJob,
  };
};

export const handleDownloadAsset = async (asset: AssetResponseDto, { edited }: { edited: boolean }) => {
  const $t = await getFormatter();

  const assets = [
    {
      filename: asset.originalFileName,
      id: asset.id,
      cacheKey: asset.thumbhash,
    },
  ];

  const isAndroidMotionVideo = (asset: AssetResponseDto) => {
    return asset.originalPath.includes('encoded-video');
  };

  if (asset.livePhotoVideoId) {
    const motionAsset = await queryClient.query(
      getAssetInfoQuery({ ...authManager.params, id: asset.livePhotoVideoId }),
    );
    if (
      !isAndroidMotionVideo(motionAsset) ||
      (authManager.authenticated && authManager.preferences.download.includeEmbeddedVideos)
    ) {
      const motionFilename = motionAsset.originalFileName;
      const lastDotIndex = motionFilename.lastIndexOf('.');
      const motionDownloadFilename =
        lastDotIndex > 0
          ? `${motionFilename.slice(0, lastDotIndex)}-motion${motionFilename.slice(lastDotIndex)}`
          : `${motionFilename}-motion`;
      assets.push({
        filename: motionDownloadFilename,
        id: asset.livePhotoVideoId,
        cacheKey: motionAsset.thumbhash,
      });
    }
  }

  for (const [i, { filename, id, cacheKey }] of assets.entries()) {
    if (i !== 0) {
      // play nice with Safari
      await delay(500);
    }

    try {
      toastManager.primary($t('downloading_asset_filename', { values: { filename } }));
      downloadUrl(getAssetMediaUrl({ id, size: 'original', edited, cacheKey }), filename);
    } catch (error) {
      handleError(error, $t('errors.error_downloading', { values: { filename } }));
    }
  }
};

const handleFavorite = (asset: AssetResponseDto) =>
  executeMutation(
    () =>
      updateAssetMutation({
        success: { toast: 'added_to_favorites' },
        error: { toast: 'errors.unable_to_add_remove_favorites', values: { favorite: asset.isFavorite } },
      }),
    [{ id: asset.id, updateAssetDto: { isFavorite: true } }],
  );

const handleUnfavorite = (asset: AssetResponseDto) =>
  executeMutation(
    () =>
      updateAssetMutation({
        success: { toast: 'removed_from_favorites' },
        error: { toast: 'errors.unable_to_add_remove_favorites', values: { favorite: asset.isFavorite } },
      }),
    [{ id: asset.id, updateAssetDto: { isFavorite: false } }],
  );

const isShiftDelete = (event: Event) => event instanceof KeyboardEvent && event.key === 'Delete' && event.shiftKey;

const handleTrash = async (asset: AssetResponseDto) => {
  assetViewerManager.emit('AssetLeave', { asset, reason: 'trash' });
  const $t = await getFormatter();

  await executeMutation(deleteAssetsMutation, [{ assetBulkDeleteDto: { ids: [asset.id], force: false } }], {
    onSuccess: () =>
      toastManager.primary(
        {
          description: $t('assets_trashed_count', { values: { count: 1 } }),
          button: (close) => ({
            label: $t('undo'),
            color: 'secondary',
            onclick: () => {
              close();
              void handleUndoTrash(asset);
            },
          }),
        },
        { timeout: UNDO_TOAST_TIMEOUT },
      ),
  });
};

const handleUndoTrash = (asset: AssetResponseDto) =>
  undoDeleteAssets([toTimelineAsset(asset)], [], () => assetViewerManager.emit('AssetReturn', asset));

const handlePermanentlyDelete = async (asset: AssetResponseDto) => {
  if (get(showDeleteModal) && !(await modalManager.show(AssetDeleteConfirmModal, { size: 1 }))) {
    return;
  }

  assetViewerManager.emit('AssetLeave', { asset, reason: 'delete' });
  await executeMutation(
    () =>
      deleteAssetsMutation({
        success: { toast: 'permanently_deleted_asset' },
        error: { toast: 'errors.unable_to_delete_asset' },
      }),
    [{ assetBulkDeleteDto: { ids: [asset.id], force: true } }],
  );
};

const handleRestore = async (asset: AssetResponseDto) => {
  const $t = await getFormatter();

  await executeMutation(restoreAssetsMutation, [{ bulkIdsDto: { ids: [asset.id] } }], {
    onSuccess: () => {
      eventManager.emit('AssetsRestore', [toTimelineAsset({ ...asset, isTrashed: false })]);
      toastManager.primary($t('restored_asset'));
    },
  });
};

const handleArchive = async (asset: AssetResponseDto) => {
  assetViewerManager.emit('AssetLeave', { asset, reason: 'archive' });
  const $t = await getFormatter();

  await executeMutation(
    () => updateAssetMutation({ error: { toast: 'errors.unable_to_add_remove_archive', values: { archived: false } } }),
    [{ id: asset.id, updateAssetDto: { visibility: AssetVisibility.Archive } }],
    {
      onSuccess: (response) => {
        toastManager.primary({
          description: $t('added_to_archive'),
          button: (close) => ({
            label: $t('undo'),
            onclick: () => {
              close();
              void undoArchiveAssets([toTimelineAsset(response)]);
            },
          }),
        });
        eventManager.emit('AssetsArchive', [asset.id]);
      },
    },
  );
};

const handleUnarchive = (asset: AssetResponseDto) =>
  executeMutation(
    () =>
      updateAssetMutation({
        success: { toast: 'removed_from_archive' },
        error: { toast: 'errors.unable_to_add_remove_archive', values: { archived: true } },
      }),
    [{ id: asset.id, updateAssetDto: { visibility: AssetVisibility.Timeline } }],
  );

const handleToggleLocked = async (asset: AssetResponseDto) => {
  const $t = await getFormatter();
  const isLocked = asset.visibility === AssetVisibility.Locked;

  const isConfirmed = await modalManager.showDialog({
    title: isLocked ? $t('remove_from_locked_folder') : $t('move_to_locked_folder'),
    prompt: isLocked ? $t('remove_from_locked_folder_confirmation') : $t('move_to_locked_folder_confirmation'),
    confirmText: $t('move'),
    confirmColor: isLocked ? 'danger' : 'primary',
    icon: isLocked ? mdiLockOpenVariantOutline : mdiLockOutline,
  });
  if (!isConfirmed) {
    return;
  }

  const visibility = isLocked ? AssetVisibility.Timeline : AssetVisibility.Locked;
  assetViewerManager.emit('AssetLeave', { asset, reason: isLocked ? 'unlock' : 'lock' });
  await executeMutation(
    () => updateAssetsMutation({ error: { toast: 'errors.unable_to_save_settings' } }),
    [{ assetBulkUpdateDto: { ids: [asset.id], visibility } }],
  );
};

const handleSetPrivate = async (asset: AssetResponseDto, isPrivate: boolean) => {
  // the albums holding this asset turn private with it, the user decides what happens to them first
  if (isPrivate && !(await handleMarkPrivateAlbums([asset.id]))) {
    return;
  }

  // while the mode is off the asset disappears from the view, so move on to the next one first
  // (same flow as moving an asset to the locked folder)
  if (isPrivate && !privateModeManager.enabled) {
    assetViewerManager.emit('AssetLeave', { asset, reason: 'private' });
  }

  const $t = await getFormatter();
  await executeMutation(
    () => updateAssetMutation({ error: { toast: 'errors.unable_to_update_private', values: { private: isPrivate } } }),
    [{ id: asset.id, updateAssetDto: { isPrivate } }],
    {
      onSuccess: () =>
        toastManager.primary(
          isPrivate ? $t('marked_private', { values: { count: 1 } }) : $t('unmarked_private', { values: { count: 1 } }),
        ),
    },
  );
};

export const handleSetPrivateAssets = async (selectedAssets: TimelineAsset[], isPrivate: boolean) => {
  const assets = selectedAssets.filter((asset) => asset.isPrivate !== isPrivate);
  const ids = assets.map((asset) => asset.id);
  if (ids.length === 0) {
    assetMultiSelectManager.clear();
    return;
  }

  // the albums holding these assets turn private with them, the user decides what happens to them first
  if (isPrivate && !(await handleMarkPrivateAlbums(ids))) {
    return;
  }

  const $t = await getFormatter();
  // the timeline drops the assets (marked while the mode is off) or updates them through the AssetsUpdate event
  await executeMutation(
    () => updateAssetsMutation({ error: { toast: 'errors.unable_to_update_private', values: { private: isPrivate } } }),
    [{ assetBulkUpdateDto: { ids, isPrivate } }],
    {
      onSuccess: () => {
        for (const asset of assets) {
          asset.isPrivate = isPrivate;
        }
        assetMultiSelectManager.clear();
        toastManager.primary(
          isPrivate
            ? $t('marked_private', { values: { count: ids.length } })
            : $t('unmarked_private', { values: { count: ids.length } }),
        );
      },
    },
  );
};

export const handleFavoriteAssets = async (selectedAssets: TimelineAsset[], isFavorite: boolean) => {
  const $t = await getFormatter();
  const assets = selectedAssets.filter((asset) => asset.isFavorite !== isFavorite);
  const ids = await resolveStackSelection(assets);
  if (!ids || ids.length === 0) {
    return;
  }

  await executeMutation(
    () =>
      updateAssetsMutation({
        error: { toast: 'errors.unable_to_add_remove_favorites', values: { favorite: isFavorite } },
      }),
    [{ assetBulkUpdateDto: { ids, isFavorite } }],
    {
      onSuccess: () => {
        for (const asset of assets) {
          asset.isFavorite = isFavorite;
        }
        assetMultiSelectManager.clear();
        toastManager.primary(
          isFavorite
            ? $t('added_to_favorites_count', { values: { count: ids.length } })
            : $t('removed_from_favorites_count', { values: { count: ids.length } }),
        );
      },
    },
  );
};

const handleRate = async (asset: AssetResponseDto, rating: number) => {
  const $t = await getFormatter();

  if (Number.isNaN(rating)) {
    toastManager.info($t('rate_asset_description'));
    return;
  }

  const newRating = rating === 0 ? null : rating;
  if (asset.exifInfo && asset.exifInfo.rating === newRating) {
    return;
  }

  await executeMutation(
    () => updateAssetMutation({ error: { toast: 'errors.unable_to_set_rating' } }),
    [{ id: asset.id, updateAssetDto: { rating: newRating } }],
  );
};

const handleSetVisibility = async (assets: TimelineAsset[], visibility: AssetVisibility) => {
  // the assets stacked below the selected ones are not in the timeline, they are archived and restored along with them
  const stackedAssetIds = await resolveStackedAssetIds(assets);
  if (!stackedAssetIds) {
    return;
  }

  const $t = await getFormatter();
  const ids = [...assets.map((asset) => asset.id), ...stackedAssetIds];
  const archived = visibility === AssetVisibility.Archive;

  await executeMutation(
    () => updateAssetsMutation({ error: { toast: 'errors.unable_to_archive_unarchive', values: { archived } } }),
    [{ assetBulkUpdateDto: { ids, visibility } }],
    {
      onSuccess: () => {
        assetMultiSelectManager.clear();
        if (!archived) {
          toastManager.primary($t('unarchived_count', { values: { count: ids.length } }));
          eventManager.emit('AssetsUnarchive', assets);
          return;
        }

        toastManager.primary({
          description: $t('archived_count', { values: { count: ids.length } }),
          button: (close) => ({
            label: $t('undo'),
            onclick: () => {
              close();
              void undoArchiveAssets(assets, stackedAssetIds);
            },
          }),
        });
        eventManager.emit('AssetsArchive', ids);
      },
    },
  );
};

const undoArchiveAssets = async (assets: TimelineAsset[], stackedAssetIds: string[] = []) => {
  const $t = await getFormatter();
  const ids = [...assets.map((a) => a.id), ...stackedAssetIds];

  await executeMutation(
    () => updateAssetsMutation({ error: { toast: 'errors.unable_to_archive_unarchive', values: { archived: false } } }),
    [{ assetBulkUpdateDto: { ids, visibility: AssetVisibility.Timeline } }],
    {
      onSuccess: () => {
        for (const asset of assets) {
          asset.visibility = AssetVisibility.Timeline;
        }
        toastManager.success($t('unarchived_count', { values: { count: ids.length } }));
        eventManager.emit('AssetsUnarchive', assets);
        eventManager.emit('AssetsUndoArchive', assets);
      },
    },
  );
};

const handleBulkRemoveAssetsFromAlbum = async (assetIds: string[], album: AlbumResponseDto) => {
  const $t = await getFormatter();

  await handleRemoveAssetsFromAlbum(assetIds, album, {
    confirm: { prompt: $t('remove_assets_album_confirmation', { values: { count: assetIds.length } }) },
    onSettled: () => assetMultiSelectManager.clear(),
  });
};

const handleRemoveAssetsFromAlbum = async (
  assetIds: string[],
  album: AlbumResponseDto,
  options: { confirm?: ConfirmOptions | false; onSettled?: () => void } = {},
) => {
  const $t = await getFormatter();

  await executeMutation(removeAssetFromAlbumMutation, [{ id: album.id, bulkIdsDto: { ids: assetIds } }], {
    ...options,
    onSuccess: (results) => {
      const count = results.filter(({ success }) => success).length;
      toastManager.primary($t('assets_removed_count', { values: { count } }));
      eventManager.emit('AlbumRemoveAssets', { assetIds, albumIds: [album.id] });
    },
  });
};

const getAssetJobMessage = ($t: MessageFormatter, job: AssetJobName) => {
  const messages: Record<AssetJobName, string> = {
    [AssetJobName.RefreshFaces]: $t('refreshing_faces'),
    [AssetJobName.RefreshMetadata]: $t('refreshing_metadata'),
    [AssetJobName.RefreshPets]: $t('refreshing_pets'),
    [AssetJobName.RegenerateThumbnail]: $t('regenerating_thumbnails'),
    [AssetJobName.TranscodeVideo]: $t('refreshing_encoded_video'),
    [AssetJobName.TranscribeVideo]: $t('transcription_queued'),
  };

  return messages[job];
};

const handleRunAssetJob = async (dto: AssetJobsDto) => {
  const $t = await getFormatter();

  await executeMutation(runAssetJobsMutation, [{ assetJobsDto: dto }], {
    onSuccess: () => toastManager.primary(getAssetJobMessage($t, dto.name)),
  });
};
