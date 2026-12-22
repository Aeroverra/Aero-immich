import type { TimelineAsset } from '#lib/managers/timeline-manager/types.ts';
import { BaseEventManager } from '#lib/utils/base-event-manager.svelte.ts';
import type {
  AssetBulkUpdateDto,
  AssetResponseDto,
  LoginResponseDto,
  ReleaseEventV1,
  StackResponseDto,
  UserAdminResponseDto,
} from '@immich/sdk';

export type Events = {
  AppInit: [];
  AppNavigate: [];

  AuthLogin: [LoginResponseDto];
  AuthLogout: [];
  AuthUserLoaded: [UserAdminResponseDto];

  LanguageChange: [{ name: string; code: string; rtl?: boolean }];

  AssetUpdate: [AssetResponseDto];
  AssetsUpdate: [AssetBulkUpdateDto];
  AssetsArchive: [string[]];
  AssetsUnarchive: [TimelineAsset[]];
  AssetsUndoArchive: [TimelineAsset[]];
  AssetsDelete: [string[]];
  AssetsRestore: [TimelineAsset[]];
  AssetEditsApplied: [string];
  AssetsTag: [string[]];

  AlbumAddAssets: [{ assetIds: string[]; albumIds: string[] }];
  AlbumRemoveAssets: [{ assetIds: string[]; albumIds: string[] }];

  PersonThumbnailReady: [{ id: string }];
  PersonAssetDelete: [{ id: string; assetId: string }];
  AssetsPeopleUpdate: [string[]];
  /** The person was taken off their faces on the assets, and deleted when no face was left */
  PersonUnassign: [{ id: string; assetIds: string[]; personDeleted: boolean }];

  BackupUpload: [{ progress: number; isComplete: boolean }];

  StackCreate: [StackResponseDto];
  /** Unstacked, with assets to handle */
  StackDelete: [{ id: string; assets: AssetResponseDto[] }];
  /** Contains the new stack. If any assets are removed, AssetUpdate events are emitted for each. */
  StackUpdate: [StackResponseDto];

  UserAdminDeleted: [{ id: string }];

  SessionLocked: [];
  SessionDelete: [];

  PrivateModeChange: [boolean];

  ReleaseEvent: [ReleaseEventV1];

  WebsocketConnect: [];
};

export const eventManager = new BaseEventManager<Events>();
