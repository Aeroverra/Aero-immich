import { createZodDto } from '@immich/nestjs-standard-schema/zod';
import z from 'zod';
import {
  AssetOrderSchema,
  DeletedReimportModeSchema,
  LockTriggerSchema,
  PersonUpdateStrategySchema,
  StackActionModeSchema,
  UserAvatarColorSchema,
} from 'src/enum.js';
import type { UserPreferences } from 'src/types.js';

const AlbumsUpdateSchema = z
  .object({
    defaultAssetOrder: AssetOrderSchema.optional(),
  })
  .optional()
  .describe('Album preferences')
  .meta({ id: 'AlbumsUpdate' });

const AvatarUpdateSchema = z
  .object({
    color: UserAvatarColorSchema.optional(),
  })
  .optional()
  .meta({ id: 'AvatarUpdate' });

const MemoriesUpdateSchema = z
  .object({
    enabled: z.boolean().optional().describe('Whether memories are enabled'),
    duration: z.int().min(1).optional().describe('Memory duration in seconds'),
    sidebarWeb: z.boolean().optional().describe('Whether memories appear in web sidebar'),
  })
  .optional()
  .meta({ id: 'MemoriesUpdate' });

const RatingsUpdateSchema = z
  .object({
    enabled: z.boolean().optional().describe('Whether ratings are enabled'),
  })
  .optional()
  .meta({ id: 'RatingsUpdate' });

const FoldersUpdateSchema = z
  .object({
    enabled: z.boolean().optional().describe('Whether folders are enabled'),
    sidebarWeb: z.boolean().optional().describe('Whether folders appear in web sidebar'),
  })
  .optional()
  .meta({ id: 'FoldersUpdate' });

const PeopleUpdateSchema = z
  .object({
    enabled: z.boolean().optional().describe('Whether people are enabled'),
    sidebarWeb: z.boolean().optional().describe('Whether people appear in web sidebar'),
    minimumFaces: z.int().min(1).optional().describe('People face threshold'),
    updateStrategy: PersonUpdateStrategySchema.optional(),
  })
  .optional()
  .meta({ id: 'PeopleUpdate' });

const SharedLinksUpdateSchema = z
  .object({
    enabled: z.boolean().optional().describe('Whether shared links are enabled'),
    sidebarWeb: z.boolean().optional().describe('Whether shared links appear in web sidebar'),
  })
  .optional()
  .meta({ id: 'SharedLinksUpdate' });

const TagsUpdateSchema = z
  .object({
    enabled: z.boolean().optional().describe('Whether tags are enabled'),
    sidebarWeb: z.boolean().optional().describe('Whether tags appear in web sidebar'),
  })
  .optional()
  .meta({ id: 'TagsUpdate' });

const EmailNotificationsUpdateSchema = z
  .object({
    enabled: z.boolean().optional().describe('Whether email notifications are enabled'),
    albumInvite: z.boolean().optional().describe('Whether to receive email notifications for album invites'),
    albumUpdate: z.boolean().optional().describe('Whether to receive email notifications for album updates'),
  })
  .optional()
  .meta({ id: 'EmailNotificationsUpdate' });

const appriseTagRegex = /^([\dA-Za-z][\w-]*)?$/;

const AppriseNotificationsUpdateSchema = z
  .object({
    enabled: z.boolean().optional().describe('Whether Apprise notifications are enabled'),
    albumInvite: z.boolean().optional().describe('Whether to receive Apprise notifications for album invites'),
    albumUpdate: z.boolean().optional().describe('Whether to receive Apprise notifications for album updates'),
    urls: z.array(z.string().min(1)).optional().describe('Apprise URLs to notify'),
    useServerConfig: z
      .boolean()
      .optional()
      .describe('Whether to notify through the Apprise configuration set by the administrator instead of the URLs'),
    tag: z
      .string()
      .regex(appriseTagRegex)
      .refine((tag) => tag.toLowerCase() !== 'all', { error: 'Tag cannot be "all"' })
      .optional()
      .describe('Tag to notify in that configuration'),
  })
  .optional()
  .meta({ id: 'AppriseNotificationsUpdate' });

const DownloadUpdateSchema = z
  .object({
    archiveSize: z.int().min(1).optional().describe('Maximum archive size in bytes'),
    includeEmbeddedVideos: z.boolean().optional().describe('Whether to include embedded videos in downloads'),
  })
  .optional()
  .meta({ id: 'DownloadUpdate' });

const PurchaseUpdateSchema = z
  .object({
    showSupportBadge: z.boolean().optional().describe('Whether to show support badge'),
    hideBuyButtonUntil: z.string().optional().describe('Date until which to hide buy button'),
  })
  .optional()
  .meta({ id: 'PurchaseUpdate' });

const CastUpdateSchema = z
  .object({
    gCastEnabled: z.boolean().optional().describe('Whether Google Cast is enabled'),
  })
  .optional()
  .meta({ id: 'CastUpdate' });

const RecentlyAddedUpdateSchema = z
  .object({
    sidebarWeb: z.boolean().optional().describe('Whether the recently added page appears in the web sidebar'),
  })
  .optional()
  .meta({ id: 'RecentlyAddedUpdate' });

const StacksUpdateSchema = z
  .object({
    groupAuto: z
      .boolean()
      .optional()
      .describe('Whether stacks created automatically are shown grouped in the timeline, like manual stacks'),
  })
  .optional()
  .meta({ id: 'StacksUpdate' });

const PrivateModeUpdateSchema = z
  .object({
    timeoutMinutes: z.int().min(1).max(1440).optional().describe('Minutes of inactivity before private mode turns off'),
    sidebarWeb: z.boolean().optional().describe('Whether the private page appears in the web sidebar'),
    includeInMemories: z.boolean().optional().describe('Whether private assets are included in generated memories'),
    lockTrigger: LockTriggerSchema.optional(),
  })
  .optional()
  .meta({ id: 'PrivateModeUpdate' });

const CustomViewsUpdateSchema = z
  .object({
    lockTrigger: LockTriggerSchema.optional(),
  })
  .optional()
  .meta({ id: 'CustomViewsUpdate' });

const AutoStackUpdateSchema = z
  .object({
    enabled: z.boolean().optional().describe('Whether similar photos taken close together are stacked automatically'),
  })
  .optional()
  .meta({ id: 'AutoStackUpdate' });

const DeletedReimportUpdateSchema = z
  .object({
    mode: DeletedReimportModeSchema.optional(),
  })
  .optional()
  .meta({ id: 'DeletedReimportUpdate' });

const StackActionsUpdateSchema = z
  .object({
    mode: StackActionModeSchema.optional(),
  })
  .optional()
  .meta({ id: 'StackActionsUpdate' });

const CameraGroupTagPatternsSchema = z
  .array(z.string().trim().min(1).max(255))
  .max(100)
  .describe('Tag values, where * matches anything');

const CameraGroupsUpdateSchema = z
  .object({
    enabled: z
      .boolean()
      .optional()
      .describe('Whether files a camera saved from one shot are stacked when they are uploaded'),
    copyTags: z.boolean().optional().describe('Whether the files of one shot get the same tags when they are stacked'),
    keepTags: CameraGroupTagPatternsSchema.optional().describe(
      'Tags that stay on one file of a shot, such as where it came from; * matches anything',
    ),
    reviewTags: CameraGroupTagPatternsSchema.optional().describe(
      'Tags that stay only when every file of a shot has them, such as Unreviewed; * matches anything',
    ),
  })
  .optional()
  .meta({ id: 'CameraGroupsUpdate' });

const AlbumsResponseSchema = z
  .object({
    defaultAssetOrder: AssetOrderSchema,
  })
  .meta({ id: 'AlbumsResponse' });

const FoldersResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether folders are enabled'),
    sidebarWeb: z.boolean().describe('Whether folders appear in web sidebar'),
  })
  .meta({ id: 'FoldersResponse' });

const MemoriesResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether memories are enabled'),
    duration: z.int().describe('Memory duration in seconds'),
    sidebarWeb: z.boolean().describe('Whether memories appear in web sidebar'),
  })
  .meta({ id: 'MemoriesResponse' });

const PeopleResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether people are enabled'),
    sidebarWeb: z.boolean().describe('Whether people appear in web sidebar'),
    minimumFaces: z.int().min(1).optional().describe('People face threshold'),
    updateStrategy: PersonUpdateStrategySchema,
  })
  .meta({ id: 'PeopleResponse' });

const RatingsResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether ratings are enabled'),
  })
  .meta({ id: 'RatingsResponse' });

const SharedLinksResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether shared links are enabled'),
    sidebarWeb: z.boolean().describe('Whether shared links appear in web sidebar'),
  })
  .meta({ id: 'SharedLinksResponse' });

const TagsResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether tags are enabled'),
    sidebarWeb: z.boolean().describe('Whether tags appear in web sidebar'),
  })
  .meta({ id: 'TagsResponse' });

const EmailNotificationsResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether email notifications are enabled'),
    albumInvite: z.boolean().describe('Whether to receive email notifications for album invites'),
    albumUpdate: z.boolean().describe('Whether to receive email notifications for album updates'),
  })
  .meta({ id: 'EmailNotificationsResponse' });

const AppriseNotificationsResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether Apprise notifications are enabled'),
    albumInvite: z.boolean().describe('Whether to receive Apprise notifications for album invites'),
    albumUpdate: z.boolean().describe('Whether to receive Apprise notifications for album updates'),
    urls: z.array(z.string()).describe('Apprise URLs to notify'),
    useServerConfig: z
      .boolean()
      .describe('Whether to notify through the Apprise configuration set by the administrator instead of the URLs'),
    tag: z.string().describe('Tag to notify in that configuration'),
  })
  .meta({ id: 'AppriseNotificationsResponse' });

const DownloadResponseSchema = z
  .object({
    archiveSize: z.int().describe('Maximum archive size in bytes'),
    includeEmbeddedVideos: z.boolean().describe('Whether to include embedded videos in downloads'),
  })
  .meta({ id: 'DownloadResponse' });

const PurchaseResponseSchema = z
  .object({
    showSupportBadge: z.boolean().describe('Whether to show support badge'),
    hideBuyButtonUntil: z.string().describe('Date until which to hide buy button'),
  })
  .meta({ id: 'PurchaseResponse' });

const CastResponseSchema = z
  .object({
    gCastEnabled: z.boolean().describe('Whether Google Cast is enabled'),
  })
  .meta({ id: 'CastResponse' });

const RecentlyAddedResponseSchema = z
  .object({
    sidebarWeb: z.boolean().describe('Whether the recently added page appears in the web sidebar'),
  })
  .meta({ id: 'RecentlyAddedResponse' });

const StacksResponseSchema = z
  .object({
    groupAuto: z
      .boolean()
      .describe('Whether stacks created automatically are shown grouped in the timeline, like manual stacks'),
  })
  .meta({ id: 'StacksResponse' });

const PrivateModeResponseSchema = z
  .object({
    timeoutMinutes: z.int().describe('Minutes of inactivity before private mode turns off'),
    sidebarWeb: z.boolean().describe('Whether the private page appears in the web sidebar'),
    includeInMemories: z.boolean().describe('Whether private assets are included in generated memories'),
    lockTrigger: LockTriggerSchema,
  })
  .meta({ id: 'PrivateModeResponse' });

const CustomViewsResponseSchema = z
  .object({
    lockTrigger: LockTriggerSchema,
  })
  .meta({ id: 'CustomViewsResponse' });

const AutoStackResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether similar photos taken close together are stacked automatically'),
  })
  .meta({ id: 'AutoStackResponse' });

const DeletedReimportResponseSchema = z
  .object({
    mode: DeletedReimportModeSchema,
    albumId: z
      .uuidv4()
      .nullable()
      .describe('The "Previously deleted" album re-uploads are added to in album mode, once it exists'),
  })
  .meta({ id: 'DeletedReimportResponse' });

const StackActionsResponseSchema = z
  .object({
    mode: StackActionModeSchema,
  })
  .meta({ id: 'StackActionsResponse' });

const CameraGroupsResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether files a camera saved from one shot are stacked when they are uploaded'),
    copyTags: z.boolean().describe('Whether the files of one shot get the same tags when they are stacked'),
    keepTags: z
      .array(z.string())
      .describe('Tags that stay on one file of a shot, such as where it came from; * matches anything'),
    reviewTags: z
      .array(z.string())
      .describe('Tags that stay only when every file of a shot has them, such as Unreviewed; * matches anything'),
  })
  .meta({ id: 'CameraGroupsResponse' });

export class UserPreferencesUpdateDto extends createZodDto({
  albums: AlbumsUpdateSchema,
  autoStack: AutoStackUpdateSchema,
  avatar: AvatarUpdateSchema,
  cast: CastUpdateSchema,
  deletedReimport: DeletedReimportUpdateSchema,
  download: DownloadUpdateSchema,
  emailNotifications: EmailNotificationsUpdateSchema,
  appriseNotifications: AppriseNotificationsUpdateSchema,
  folders: FoldersUpdateSchema,
  memories: MemoriesUpdateSchema,
  people: PeopleUpdateSchema,
  purchase: PurchaseUpdateSchema,
  ratings: RatingsUpdateSchema,
  sharedLinks: SharedLinksUpdateSchema,
  stackActions: StackActionsUpdateSchema,
  cameraGroups: CameraGroupsUpdateSchema,
  tags: TagsUpdateSchema,
  recentlyAdded: RecentlyAddedUpdateSchema,
  stacks: StacksUpdateSchema,
  privateMode: PrivateModeUpdateSchema,
  customViews: CustomViewsUpdateSchema,
}) {}

export class UserPreferencesResponseDto extends createZodDto({
  albums: AlbumsResponseSchema,
  folders: FoldersResponseSchema,
  memories: MemoriesResponseSchema,
  people: PeopleResponseSchema,
  ratings: RatingsResponseSchema,
  sharedLinks: SharedLinksResponseSchema,
  tags: TagsResponseSchema,
  emailNotifications: EmailNotificationsResponseSchema,
  appriseNotifications: AppriseNotificationsResponseSchema,
  download: DownloadResponseSchema,
  purchase: PurchaseResponseSchema,
  cast: CastResponseSchema,
  recentlyAdded: RecentlyAddedResponseSchema,
  stacks: StacksResponseSchema,
  privateMode: PrivateModeResponseSchema,
  customViews: CustomViewsResponseSchema,
  autoStack: AutoStackResponseSchema,
  deletedReimport: DeletedReimportResponseSchema,
  stackActions: StackActionsResponseSchema,
  cameraGroups: CameraGroupsResponseSchema,
}) {}

export class DeletedChecksumStatisticsResponseDto extends createZodDto({
  count: z.int().describe('Number of remembered checksums of permanently deleted files'),
}) {}

export const mapPreferences = (preferences: UserPreferences): UserPreferencesResponseDto => {
  return preferences;
};

/** Admins see a user's preferences without their Apprise URLs, which often contain tokens. */
export const mapAdminPreferences = (preferences: UserPreferences): UserPreferencesResponseDto => ({
  ...mapPreferences(preferences),
  appriseNotifications: { ...preferences.appriseNotifications, urls: [] },
});
