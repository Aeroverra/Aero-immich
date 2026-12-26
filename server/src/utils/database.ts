import { DatabaseConnectionParams, createPostgres } from '@immich/sql-tools';
import {
  AliasedRawBuilder,
  DeduplicateJoinsPlugin,
  Expression,
  ExpressionBuilder,
  Kysely,
  KyselyConfig,
  NotNull,
  OperandValueExpression,
  ReferenceExpression,
  SafeNullComparisonPlugin,
  SelectQueryBuilder,
  Selectable,
  ShallowDehydrateObject,
  SqlBool,
  expressionBuilder,
  sql,
} from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import { jsonArrayFrom, jsonObjectFrom } from 'kysely/helpers/postgres';
import { Notice, PostgresError } from 'postgres';
import { LockableProperty, Person, columns, lockableProperties, type ViewFilter } from 'src/database.js';
import { DummyValue, GenerateSqlQueries } from 'src/decorators.js';
import { AssetEditActionItem } from 'src/dtos/editing.dto.js';
import {
  IdsFilter,
  SearchFilter,
  SearchFilterBranch,
  StringFilter,
  StringPatternFilter,
  isAlbumConfined,
} from 'src/dtos/search.dto.js';
import {
  AssetFileType,
  AssetOrder,
  AssetOrderBy,
  AssetType,
  AssetVisibility,
  DatabaseExtension,
  ExifOrientation,
  SearchOrderField,
  VectorIndex,
  ViewAccess,
  ViewPrivateAssets,
  ViewTagMode,
} from 'src/enum.js';
import {
  AssetSearchBuilderOptions,
  AssetSearchBuilderV3Options,
  AssetSearchScope,
} from 'src/repositories/search.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';
import type { AudioStreamInfo, VectorExtension, VideoFormat, VideoPacketInfo, VideoStreamInfo } from 'src/types.js';
import { fromChecksum } from 'src/utils/request.js';

export const getKyselyConfig = (connection: DatabaseConnectionParams): KyselyConfig => {
  return {
    dialect: new PostgresJSDialect({
      postgres: createPostgres({
        connection,
        onNotice: (notice: Notice) => {
          if (notice['severity'] !== 'NOTICE') {
            console.warn('Postgres notice:', notice);
          }
        },
      }),
    }),
    plugins: [new SafeNullComparisonPlugin()],
    log(event) {
      if (event.level !== 'error') {
        return;
      }

      if (isAssetChecksumConstraint(event.error)) {
        return;
      }

      console.error('Query failed :', {
        durationMs: event.queryDurationMillis,
        error: event.error,
        sql: event.query.sql,
        params: event.query.parameters,
      });
    },
  };
};

const uniqueIds = (ids: string[]) => [...new Set(ids)];

export const asUuid = (id: string | Expression<string>) => sql<string>`${id}::uuid`;

export const anyUuid = (ids: string[]) => sql<string>`any(${`{${ids}}`}::uuid[])`;

export const removeUndefinedKeys = <T extends object>(update: T, template: unknown) => {
  for (const key in update) {
    if ((template as T)[key] === undefined) {
      delete update[key];
    }
  }

  return update;
};

export const ASSET_CHECKSUM_CONSTRAINT = 'UQ_assets_owner_checksum';
export const VIDEO_STREAM_SESSION_PK_CONSTRAINT = 'video_stream_session_pkey';

export const isAssetChecksumConstraint = (error: unknown) =>
  (error as PostgresError)?.constraint_name === ASSET_CHECKSUM_CONSTRAINT;

export const isVideoStreamSessionPkConstraint = (error: unknown) =>
  (error as PostgresError)?.constraint_name === VIDEO_STREAM_SESSION_PK_CONSTRAINT;

export function withDefaultVisibility<O>(qb: SelectQueryBuilder<DB, 'asset', O>) {
  return qb.where('asset.visibility', 'in', [sql.lit(AssetVisibility.Archive), sql.lit(AssetVisibility.Timeline)]);
}

/**
Private-mode scope for the current request. `privateMode` is true only when the
session has been unlocked with the PIN; `userId` is the requesting user.
*/
export type PrivateScope = {
  privateMode: boolean;
  userId: string;
  /** the view that applies to the request; null or undefined shows everything */
  view?: ViewFilter | null;
};

/** a restrictive view for the generated SQL query files */
export const dummyViewFilter: ViewFilter = {
  id: DummyValue.UUID,
  ownerId: DummyValue.UUID,
  access: ViewAccess.Open,
  includeAll: false,
  includeUntagged: true,
  includeTagIds: [DummyValue.UUID],
  excludeTagIds: [DummyValue.UUID_1],
  privateAssets: ViewPrivateAssets.Hide,
};

/** true when the view lets every asset through, so the read paths can skip its predicate */
export const isViewUnrestricted = (view?: ViewFilter | null): view is null | undefined =>
  !view || (view.includeAll && view.excludeTagIds.length === 0 && view.privateAssets === ViewPrivateAssets.Unlocked);

type TagMatch = (eb: ExpressionBuilder<DB, any>, assetIdRef: string) => Expression<SqlBool>;

const viewTagMatch =
  (tagIds: string[]): TagMatch =>
  (eb, assetIdRef) =>
    eb.exists(
      eb
        .selectFrom('tag_asset')
        .innerJoin('tag_closure', 'tag_closure.id_descendant', 'tag_asset.tagId')
        .whereRef('tag_asset.assetId', '=', eb.ref(assetIdRef))
        .where('tag_closure.id_ancestor', '=', anyUuid(tagIds)),
    );

const ownerTagMatch =
  (ownerId: string): TagMatch =>
  (eb, assetIdRef) =>
    eb.exists(
      eb
        .selectFrom('tag_asset')
        .innerJoin('tag', 'tag.id', 'tag_asset.tagId')
        .whereRef('tag_asset.assetId', '=', eb.ref(assetIdRef))
        .where('tag.userId', '=', ownerId),
    );

/**
The tags of an asset as views see them: its own, plus for the hidden motion part of a live photo the tags of its
still, so tagging the still moves the clip in or out of a view with it. The negated form is written as NOT EXISTS
terms joined by AND, which Postgres can still plan as an anti join.
*/
const withLivePhotoStill = (
  eb: ExpressionBuilder<DB, any>,
  match: TagMatch,
  { assetIdRef, visibilityRef }: { assetIdRef: string; visibilityRef: string },
  { negate = false }: { negate?: boolean } = {},
) => {
  const own = match(eb, assetIdRef);
  const still = eb.exists(
    eb
      .selectFrom('asset as live_photo_still')
      .whereRef('live_photo_still.livePhotoVideoId', '=', eb.ref(assetIdRef))
      .where((eb) => match(eb, 'live_photo_still.id')),
  );
  const visibility = eb.ref(visibilityRef);
  return negate
    ? eb.and([eb.not(own), eb.or([eb(visibility, '!=', sql.lit(AssetVisibility.Hidden)), eb.not(still)])])
    : eb.or([own, eb.and([eb(visibility, '=', sql.lit(AssetVisibility.Hidden)), still])]);
};

/**
Whether the asset referenced by `assetIdRef` (with `isPrivate` and `visibility` next to it) passes the view. Exclude
wins over include; `includeUntagged` looks at every tag of the view owner, hidden ones included. The hidden motion
part of a live photo also carries the tags of its still.
*/
export const viewAssetPredicate = (
  eb: ExpressionBuilder<DB, any>,
  view: ViewFilter,
  { assetIdRef = 'asset.id', isPrivateRef = 'asset.isPrivate' }: { assetIdRef?: string; isPrivateRef?: string } = {},
): Expression<SqlBool> => {
  // every caller passes columns of the same asset row
  const refs = { assetIdRef, visibilityRef: isPrivateRef.replace(/isPrivate$/, 'visibility') };
  const included: Expression<SqlBool>[] = [];
  if (view.includeAll) {
    included.push(eb.lit(true));
  } else {
    if (view.includeUntagged) {
      included.push(withLivePhotoStill(eb, ownerTagMatch(view.ownerId), refs, { negate: true }));
    }
    if (view.includeTagIds.length > 0) {
      included.push(withLivePhotoStill(eb, viewTagMatch(view.includeTagIds), refs));
    }
  }

  const predicates: Expression<SqlBool>[] = [included.length > 0 ? eb.or(included) : eb.lit(false)];
  if (view.excludeTagIds.length > 0) {
    predicates.push(withLivePhotoStill(eb, viewTagMatch(view.excludeTagIds), refs, { negate: true }));
  }
  if (view.privateAssets === ViewPrivateAssets.Hide) {
    predicates.push(eb(eb.ref(isPrivateRef), '=', false));
  } else if (view.privateAssets === ViewPrivateAssets.Only) {
    predicates.push(eb(eb.ref(isPrivateRef), '=', true));
  }

  return eb.and(predicates);
};

/** Keeps only the assets that pass the view; a missing or unrestricted view changes nothing */
export function withViewScope<O>(view?: ViewFilter | null) {
  return (qb: SelectQueryBuilder<DB, 'asset', O>) =>
    isViewUnrestricted(view) ? qb : qb.where((eb) => viewAssetPredicate(eb, view));
}

/** The columns that make up a {@link ViewFilter}, with the include and exclude tag ids aggregated */
export const viewFilterColumns = (eb: ExpressionBuilder<DB, 'view'>) =>
  [
    'view.id',
    'view.ownerId',
    'view.access',
    'view.includeAll',
    'view.includeUntagged',
    'view.privateAssets',
    eb
      .fn<string[]>('coalesce', [
        eb
          .selectFrom('view_tag')
          .select((eb) => eb.fn.agg<string[]>('array_agg', ['view_tag.tagId']).as('ids'))
          .whereRef('view_tag.viewId', '=', 'view.id')
          .where('view_tag.mode', '=', sql.lit(ViewTagMode.Include)),
        sql.lit('{}'),
      ])
      .$notNull()
      .as('includeTagIds'),
    eb
      .fn<string[]>('coalesce', [
        eb
          .selectFrom('view_tag')
          .select((eb) => eb.fn.agg<string[]>('array_agg', ['view_tag.tagId']).as('ids'))
          .whereRef('view_tag.viewId', '=', 'view.id')
          .where('view_tag.mode', '=', sql.lit(ViewTagMode.Exclude)),
        sql.lit('{}'),
      ])
      .$notNull()
      .as('excludeTagIds'),
  ] as const;

/** Whether the tag referenced by `tagIdRef` is hidden itself or through one of its ancestors */
export const isTagHidden = (eb: ExpressionBuilder<DB, any>, tagIdRef: string) =>
  eb.exists(
    eb
      .selectFrom('tag_closure')
      .innerJoin('tag as hidden_tag', 'hidden_tag.id', 'tag_closure.id_ancestor')
      .whereRef('tag_closure.id_descendant', '=', eb.ref(tagIdRef))
      .where('hidden_tag.isHidden', '=', true),
  );

/** tag columns for asset responses, where isHidden is the effective flag (a child of a hidden tag is hidden too) */
export const withEffectiveTagColumns = (eb: ExpressionBuilder<DB, 'tag'>) =>
  [
    'tag.id',
    'tag.value',
    'tag.createdAt',
    'tag.updatedAt',
    'tag.color',
    'tag.parentId',
    isTagHidden(eb, 'tag.id').$castTo<boolean>().as('isHidden'),
  ] as const;

/**
Mixed-owner feeds (timeline with partners, search, map, memories, people, stats):
private assets are visible only to their owner and only while private mode is on.
*/
export function withPrivateScope<O>(scope: PrivateScope) {
  return (qb: SelectQueryBuilder<DB, 'asset', O>) =>
    (scope.privateMode
      ? qb.where((eb) => eb.or([eb('asset.isPrivate', '=', false), eb('asset.ownerId', '=', scope.userId)]))
      : qb.where('asset.isPrivate', '=', false)
    ).$call(withViewScope(scope.view));
}

/**
Album-scoped reads: a viewer with their own private mode on may see the owner's
private assets. With it off, private assets are hidden regardless of owner.
*/
export function withPrivateAlbumScope<O>(scope: PrivateScope) {
  return (qb: SelectQueryBuilder<DB, 'asset', O>) =>
    (scope.privateMode ? qb : qb.where('asset.isPrivate', '=', false)).$call(withViewScope(scope.view));
}

/**
Album listings and access checks: a private album is hidden as a whole while the
caller's session is not in private mode, whoever owns it.
*/
export function withPrivateAlbumVisibility<O>(scope: Pick<PrivateScope, 'privateMode'>) {
  return (qb: SelectQueryBuilder<DB, 'album', O>) => (scope.privateMode ? qb : qb.where('album.isPrivate', '=', false));
}

/**
Memory listings and reads: a memory that contains any private asset is private as a
whole and hidden while the caller's session is not in private mode, for the owner too.
*/
export function withPrivateMemoryVisibility<O>(scope: Pick<PrivateScope, 'privateMode'>) {
  return (qb: SelectQueryBuilder<DB, 'memory', O>) =>
    scope.privateMode
      ? qb
      : qb.where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('memory_asset')
                .innerJoin('asset', 'asset.id', 'memory_asset.assetId')
                .select((eb) => eb.val(1).as('one'))
                .whereRef('memory_asset.memoriesId', '=', 'memory.id')
                .where('asset.isPrivate', '=', true),
            ),
          ),
        );
}

const selectExifInfo = (eb: AssetExpressionBuilder) =>
  eb.fn
    .toJson(eb.table('asset_exif'))
    .$castTo<ShallowDehydrateObject<Selectable<AssetExifTable>> | null>()
    .as('exifInfo');

// TODO come up with a better query that only selects the fields we need
export function withExif<O>(qb: SelectQueryBuilder<DB, 'asset', O>) {
  return qb.leftJoin('asset_exif', 'asset.id', 'asset_exif.assetId').select(selectExifInfo);
}

const selectReturnedExifInfo = (eb: ExpressionBuilder<DB, 'asset'>) =>
  jsonObjectFrom(eb.selectFrom('asset_exif').select(columns.exif).whereRef('asset_exif.assetId', '=', 'asset.id')).as(
    'exifInfo',
  );

export function withExifInner<O>(qb: SelectQueryBuilder<DB, 'asset', O>) {
  return qb
    .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
    .select(selectReturnedExifInfo)
    .$narrowType<{ exifInfo: NotNull }>();
}

export const dummy = sql`(select 1)`.as('dummy');

export function withAudioStream(eb: ExpressionBuilder<DB, 'asset_exif' | 'asset_audio'>) {
  return jsonObjectFrom(
    eb
      .selectFrom(dummy)
      .select(['asset_audio.index', 'asset_audio.codecName', 'asset_audio.profile', 'asset_audio.bitrate'])
      .where('asset_audio.assetId', 'is not', sql.lit(null))
      .$castTo<AudioStreamInfo | null>(),
  );
}

export function withVideoStream(eb: ExpressionBuilder<DB, 'asset_exif' | 'asset_video'>) {
  return jsonObjectFrom(
    eb
      .selectFrom(dummy)
      .select((eb) => [
        'asset_video.index',
        'asset_video.codecName',
        'asset_video.profile',
        'asset_video.level',
        'asset_video.bitrate',
        'asset_exif.exifImageWidth as width',
        'asset_exif.exifImageHeight as height',
        'asset_video.pixelFormat',
        'asset_video.frameCount',
        'asset_exif.fps as frameRate',
        'asset_video.timeBase',
        'asset_video.timeBaseNum',
        eb
          .case()
          .when('asset_exif.orientation', '=', sql.lit(ExifOrientation.Rotate90CW.toString()))
          .then(sql.lit(-90))
          .when('asset_exif.orientation', '=', sql.lit(ExifOrientation.Rotate270CW.toString()))
          .then(sql.lit(90))
          .when('asset_exif.orientation', '=', sql.lit(ExifOrientation.Rotate180.toString()))
          .then(sql.lit(180))
          .else(0)
          .end()
          .as('rotation'),
        'asset_video.colorPrimaries',
        'asset_video.colorMatrix',
        'asset_video.colorTransfer',
        'asset_video.dvProfile',
        'asset_video.dvLevel',
        'asset_video.dvBlSignalCompatibilityId',
      ])
      .where('asset_video.assetId', 'is not', sql.lit(null)),
  ).$castTo<(VideoStreamInfo & { timeBase: number; timeBaseNum: number }) | null>();
}

export function withVideoFormat(eb: ExpressionBuilder<DB, 'asset' | 'asset_video'>) {
  return jsonObjectFrom(
    eb
      .selectFrom(dummy)
      .select([
        'asset_video.formatName',
        'asset_video.formatLongName',
        'asset.duration',
        'asset_video.bitrate',
        'asset_video.isFragmented',
      ])
      .where('asset_video.assetId', 'is not', sql.lit(null)),
  ).$castTo<VideoFormat | null>();
}

export function withVideoPackets(eb: ExpressionBuilder<DB, 'asset' | 'asset_keyframe'>) {
  return jsonObjectFrom(
    eb
      .selectFrom(dummy)
      .where('asset_keyframe.assetId', 'is not', sql.lit(null))
      .select([
        'asset_keyframe.pts as keyframePts',
        'asset_keyframe.accDuration as keyframeAccDuration',
        'asset_keyframe.ownDuration as keyframeOwnDuration',
        'asset_keyframe.totalDuration',
        'asset_keyframe.packetCount',
        'asset_keyframe.outputFrames',
      ]),
  ).$castTo<VideoPacketInfo | null>();
}

export function withSmartSearch<O>(qb: SelectQueryBuilder<DB, 'asset', O>) {
  return qb
    .leftJoin('smart_search', 'asset.id', 'smart_search.assetId')
    .select((eb) => jsonObjectFrom(eb.table('smart_search')).as('smartSearch'));
}

export function withFaces(eb: ExpressionBuilder<DB, 'asset'>, withHidden?: boolean, withDeletedFace?: boolean) {
  return jsonArrayFrom(
    eb
      .selectFrom('asset_face')
      .selectAll('asset_face')
      .whereRef('asset_face.assetId', '=', 'asset.id')
      .$if(!withDeletedFace, (qb) => qb.where('asset_face.deletedAt', 'is', null))
      .$if(!withHidden, (qb) => qb.where('asset_face.isVisible', '=', true)),
  ).as('faces');
}

export function withFiles(eb: ExpressionBuilder<DB, 'asset'>, type?: AssetFileType) {
  return jsonArrayFrom(
    eb
      .selectFrom('asset_file')
      .select(columns.assetFiles)
      .whereRef('asset_file.assetId', '=', 'asset.id')
      .$if(!!type, (qb) => qb.where('asset_file.type', '=', type!)),
  ).as('files');
}

export function withFilePath(eb: ExpressionBuilder<DB, 'asset'>, type: AssetFileType, isEdited = false) {
  return eb
    .selectFrom('asset_file')
    .select('asset_file.path')
    .whereRef('asset_file.assetId', '=', 'asset.id')
    .where('asset_file.type', '=', sql.lit(type))
    .where('asset_file.isEdited', '=', sql.lit(isEdited));
}

export type WithFacesAndPeopleOptions = {
  /** whose version of the person to select */
  viewingUserId?: string;
  withHidden?: boolean;
  withDeletedFace?: boolean;
};

export function withFacesAndPeople({ viewingUserId, withHidden, withDeletedFace }: WithFacesAndPeopleOptions) {
  return (eb: ExpressionBuilder<DB, 'asset'>) =>
    jsonArrayFrom(
      eb
        .selectFrom('asset_face')
        .leftJoinLateral(
          (eb) =>
            eb
              .selectFrom('person')
              .selectAll('person')
              .whereRef('person.personGroupId', '=', 'asset_face.personGroupId')
              .$if(!viewingUserId, (qb) => qb.whereRef('person.ownerId', '=', 'asset.ownerId'))
              .$if(!!viewingUserId, (qb) => qb.where('person.ownerId', '=', viewingUserId!))
              .as('person'),
          (join) => join.onTrue(),
        )
        .selectAll('asset_face')
        .select((eb) => eb.table('person').$castTo<ShallowDehydrateObject<Person>>().as('person'))
        .whereRef('asset_face.assetId', '=', 'asset.id')
        .$if(!withDeletedFace, (qb) => qb.where('asset_face.deletedAt', 'is', null))
        .$if(!withHidden, (qb) => qb.where('asset_face.isVisible', 'is', true)),
    ).as('faces');
}

export function hasPeople<O>(qb: SelectQueryBuilder<DB, 'asset', O>, personGroupIds: string[]) {
  return qb.innerJoin(
    (eb) =>
      eb
        .selectFrom('asset_face')
        .select('assetId')
        .where('personGroupId', '=', anyUuid(personGroupIds!))
        .where('deletedAt', 'is', null)
        .where('isVisible', 'is', true)
        .groupBy('assetId')
        .having((eb) => eb.fn.count('personGroupId').distinct(), '=', personGroupIds.length)
        .as('has_people'),
    (join) => join.onRef('has_people.assetId', '=', 'asset.id'),
  );
}

const visibleAssetFaces = (eb: ExpressionBuilder<DB, 'asset'>) =>
  eb
    .selectFrom('asset_face')
    .whereRef('asset_face.assetId', '=', 'asset.id')
    .where('asset_face.deletedAt', 'is', null)
    .where('asset_face.isVisible', 'is', true);

/**
Keeps the assets where [personGroupIds] are the only ones (only = true), or where someone else is
there too (only = false). Faces without a person count as someone else.
*/
export function withOnlyPeople<O>(qb: SelectQueryBuilder<DB, 'asset', O>, personGroupIds: string[], only: boolean) {
  return qb.where((eb) => {
    const someoneElse = eb.exists(
      visibleAssetFaces(eb).where((eb) =>
        eb.or([
          eb('asset_face.personGroupId', 'is', null),
          eb.not(eb('asset_face.personGroupId', '=', anyUuid(personGroupIds))),
        ]),
      ),
    );
    return only ? eb.not(someoneElse) : someoneElse;
  });
}

/** Leaves out the assets that show any of [personGroupIds] */
export function withoutPeople<O>(qb: SelectQueryBuilder<DB, 'asset', O>, personGroupIds: string[]) {
  return qb.where((eb) =>
    eb.not(eb.exists(visibleAssetFaces(eb).where('asset_face.personGroupId', '=', anyUuid(personGroupIds)))),
  );
}

/** The searching user's version of a face's person (else the asset owner's), like the faces the search returns */
const faceOwnPerson = (eb: ExpressionBuilder<DB, 'asset' | 'asset_face'>, viewingUserId?: string) =>
  eb
    .selectFrom('person')
    .whereRef('person.personGroupId', '=', 'asset_face.personGroupId')
    .$if(!viewingUserId, (qb) => qb.whereRef('person.ownerId', '=', 'asset.ownerId'))
    .$if(!!viewingUserId, (qb) => qb.where('person.ownerId', '=', asUuid(viewingUserId!)));

/** Visible faces of a person with a name */
function namedFaces(eb: ExpressionBuilder<DB, 'asset'>, viewingUserId?: string) {
  return visibleAssetFaces(eb).where((eb) =>
    eb.exists(faceOwnPerson(eb, viewingUserId).where('person.name', '!=', '')),
  );
}

/**
Visible faces nobody has put a name to: no person, or a person without a name. A hidden person
was set aside on purpose, so its faces do not count.
*/
function unnamedFaces(eb: ExpressionBuilder<DB, 'asset'>, viewingUserId?: string) {
  return visibleAssetFaces(eb).where((eb) =>
    eb.not(
      eb.exists(
        faceOwnPerson(eb, viewingUserId).where((eb) =>
          eb.or([eb('person.name', '!=', ''), eb('person.isHidden', '=', true)]),
        ),
      ),
    ),
  );
}

export function inSharedAlbum(userId: string, assetId: 'asset.id' | 'asset_face.assetId') {
  const eb = expressionBuilder<DB, 'asset' | 'asset_face'>();
  return eb.exists(
    eb
      .selectFrom('album_asset')
      .select(sql.lit(1).as('exists'))
      .innerJoin('album', (join) =>
        join.onRef('album.id', '=', 'album_asset.albumId').on('album.deletedAt', 'is', null),
      )
      .innerJoin('album_user', (join) =>
        join.onRef('album_user.albumId', '=', 'album.id').on('album_user.userId', '=', userId),
      )
      .whereRef('album_asset.assetId', '=', assetId),
  );
}

export function inAlbums<O>(qb: SelectQueryBuilder<DB, 'asset', O>, albumIds: string[]) {
  return qb.innerJoin(
    (eb) =>
      eb
        .selectFrom('album_asset')
        .select('assetId')
        .where('albumId', '=', anyUuid(albumIds!))
        .groupBy('assetId')
        .having((eb) => eb.fn.count('albumId').distinct(), '=', albumIds.length)
        .as('has_album'),
    (join) => join.onRef('has_album.assetId', '=', 'asset.id'),
  );
}

/** Leaves out the assets that are in any of [albumIds] */
export function withoutAlbums<O>(qb: SelectQueryBuilder<DB, 'asset', O>, albumIds: string[]) {
  return qb.where((eb) =>
    eb.not(
      eb.exists(
        eb
          .selectFrom('album_asset')
          .whereRef('album_asset.assetId', '=', 'asset.id')
          .where('album_asset.albumId', '=', anyUuid(albumIds)),
      ),
    ),
  );
}

/** Asset metadata the takeout importers write from Google's JSON, with the Google upload time as uploadedAt */
export const GOOGLE_PHOTOS_METADATA_KEY = 'google-photos';
// written as fixed-format UTC text
const GOOGLE_UPLOADED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** The Google Photos upload time in an asset's google-photos metadata, when it is well formed */
export const getGoogleUploadedAt = (value: unknown) => {
  const uploadedAt = (value as { uploadedAt?: unknown } | null | undefined)?.uploadedAt;
  if (typeof uploadedAt !== 'string' || !GOOGLE_UPLOADED_AT.test(uploadedAt)) {
    return;
  }
  const date = new Date(uploadedAt);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

/** A time in the text form of {@link uploadedAt}, to the second */
export const toUploadedAtText = (date: Date) => date.toISOString().slice(0, 19) + 'Z';

/**
When an asset was uploaded: its Google Photos upload time when it was imported from Google Photos,
else when it reached Immich. Compared as UTC text that sorts like time, so a malformed value in the
free-form asset metadata can never fail the query the way a cast would.
*/
function uploadedAt(eb: ExpressionBuilder<DB, 'asset'>) {
  return eb.fn.coalesce(
    eb
      .selectFrom('asset_metadata')
      .select(sql<string>`asset_metadata.value->>'uploadedAt'`.as('uploadedAt'))
      .whereRef('asset_metadata.assetId', '=', 'asset.id')
      .where('asset_metadata.key', '=', GOOGLE_PHOTOS_METADATA_KEY)
      .where(sql`asset_metadata.value->>'uploadedAt'`, '~', GOOGLE_UPLOADED_AT.source),
    sql<string>`to_char(asset."createdAt" at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
  );
}

/** Leaves out the assets that carry any of [tagIds] or one of their child tags */
export function withoutTags<O>(qb: SelectQueryBuilder<DB, 'asset', O>, tagIds: string[]) {
  return qb.where((eb) =>
    eb.not(
      eb.exists(
        eb
          .selectFrom('tag_asset')
          .innerJoin('tag_closure', 'tag_asset.tagId', 'tag_closure.id_descendant')
          .whereRef('tag_asset.assetId', '=', 'asset.id')
          .where('tag_closure.id_ancestor', '=', anyUuid(tagIds)),
      ),
    ),
  );
}

export function hasTags<O>(qb: SelectQueryBuilder<DB, 'asset', O>, tagIds: string[]) {
  return qb.innerJoin(
    (eb) =>
      eb
        .selectFrom('tag_asset')
        .select('assetId')
        .innerJoin('tag_closure', 'tag_asset.tagId', 'tag_closure.id_descendant')
        .where('tag_closure.id_ancestor', '=', anyUuid(tagIds))
        .groupBy('assetId')
        .having((eb) => eb.fn.count('tag_closure.id_ancestor').distinct(), '>=', tagIds.length)
        .as('has_tags'),
    (join) => join.onRef('has_tags.assetId', '=', 'asset.id'),
  );
}

export function withOwner(eb: ExpressionBuilder<DB, 'asset'>) {
  return jsonObjectFrom(eb.selectFrom('user').select(columns.user).whereRef('user.id', '=', 'asset.ownerId')).as(
    'owner',
  );
}

export function withLibrary(eb: ExpressionBuilder<DB, 'asset'>) {
  return jsonObjectFrom(
    eb.selectFrom('library').selectAll('library').whereRef('library.id', '=', 'asset.libraryId'),
  ).as('library');
}

export function withTags(eb: ExpressionBuilder<DB, 'asset'>) {
  return jsonArrayFrom(
    eb
      .selectFrom('tag')
      .select(withEffectiveTagColumns)
      .innerJoin('tag_asset', 'tag.id', 'tag_asset.tagId')
      .whereRef('asset.id', '=', 'tag_asset.assetId'),
  ).as('tags');
}

export function truncatedDate<O>(order: AssetOrderBy = AssetOrderBy.TakenAt, size: 'DAY' | 'MONTH' = 'MONTH') {
  return sql<O>`date_trunc(${sql.lit(size)}, ${sql.ref(order === AssetOrderBy.CreatedAt ? 'asset.createdAt' : 'localDateTime')} AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;
}

export function withTagId<O>(qb: SelectQueryBuilder<DB, 'asset', O>, tagId: string) {
  return qb.where((eb) =>
    eb.exists(
      eb
        .selectFrom('tag_closure')
        .innerJoin('tag_asset', 'tag_asset.tagId', 'tag_closure.id_descendant')
        .whereRef('tag_asset.assetId', '=', 'asset.id')
        .where('tag_closure.id_ancestor', '=', tagId),
    ),
  );
}

export function withCoordinatesFilter<O>(qb: SelectQueryBuilder<DB, 'asset', O>, hasCoordinates: boolean) {
  return qb.where((eb) =>
    eb.exists(
      eb
        .selectFrom('asset_exif')
        .whereRef('asset_exif.assetId', '=', 'asset.id')
        .where((eb) =>
          hasCoordinates
            ? eb.and([eb('asset_exif.latitude', 'is not', null), eb('asset_exif.longitude', 'is not', null)])
            : eb.or([eb('asset_exif.latitude', 'is', null), eb('asset_exif.longitude', 'is', null)]),
        ),
    ),
  );
}

const isCJK = (c: number): boolean =>
  (c >= 0x4e_00 && c <= 0x9f_ff) ||
  (c >= 0xac_00 && c <= 0xd7_af) ||
  (c >= 0x30_40 && c <= 0x30_9f) ||
  (c >= 0x30_a0 && c <= 0x30_ff) ||
  (c >= 0x34_00 && c <= 0x4d_bf);

/** videos with a line of speech that contains the words, with the same word similarity as the OCR filter */
const transcriptMatches = (eb: ExpressionBuilder<DB, 'asset'>, text: string) =>
  eb.exists(
    eb
      .selectFrom('asset_transcript_segment')
      .whereRef('asset_transcript_segment.assetId', '=', 'asset.id')
      .where(
        sql<SqlBool>`f_unaccent(asset_transcript_segment.text) %>> f_unaccent(${tokenizeForSearch(text).join(' ')})`,
      ),
  );

export const tokenizeForSearch = (text: string): string[] => {
  /* eslint-disable unicorn/prefer-code-point */
  const tokens: string[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c <= 32) {
      i++;
      continue;
    }

    const start = i;
    if (isCJK(c)) {
      while (i < text.length && isCJK(text.charCodeAt(i))) {
        i++;
      }
      if (i - start === 1) {
        tokens.push(text[start]);
      } else {
        for (let k = start; k < i - 1; k++) {
          tokens.push(text[k] + text[k + 1]);
        }
      }
    } else {
      while (i < text.length && text.charCodeAt(i) > 32 && !isCJK(text.charCodeAt(i))) {
        i++;
      }
      tokens.push(text.slice(start, i));
    }
  }
  return tokens;
};

// needed to properly type the return with the EditActionItem discriminated union type
type AliasedEditActions = AliasedRawBuilder<AssetEditActionItem[], 'edits'>;
export function withEdits(eb: ExpressionBuilder<DB, 'asset'>): AliasedEditActions {
  return jsonArrayFrom(
    eb
      .selectFrom('asset_edit')
      .select(['asset_edit.action', 'asset_edit.parameters'])
      .whereRef('asset_edit.assetId', '=', 'asset.id')
      .orderBy('asset_edit.sequence', 'asc'),
  ).as('edits') as AliasedEditActions;
}

const joinDeduplicationPlugin = new DeduplicateJoinsPlugin();
/** TODO: This should only be used for search-related queries, not as a general purpose query builder */

export function searchAssetBuilderLegacy(kysely: Kysely<DB>, options: AssetSearchBuilderOptions) {
  options.withDeleted ||= !!(options.trashedAfter || options.trashedBefore || options.isOffline);

  return (
    kysely
      .withPlugin(joinDeduplicationPlugin)
      .selectFrom('asset')
      .$if(!!options.visibility, (qb) =>
        options.visibility === 'not-locked'
          ? qb.where('asset.visibility', '!=', AssetVisibility.Locked)
          : qb.where('asset.visibility', '=', options.visibility!),
      )
      .$if(!!options.viewingUserId, (qb) =>
        qb.where((eb) =>
          eb.or([
            eb('asset.visibility', '!=', AssetVisibility.Locked),
            eb('asset.ownerId', '=', options.viewingUserId!),
          ]),
        ),
      )
      // a missing private scope is treated as private mode off: private assets are never returned by accident
      .$call(withPrivateScope(options.privateScope ?? { privateMode: false, userId: '' }))
      .$if(!!options.albumIds && options.albumIds.length > 0, (qb) => inAlbums(qb, options.albumIds!))
      .$if(!!options.excludeAlbumIds && options.excludeAlbumIds.length > 0, (qb) =>
        withoutAlbums(qb, options.excludeAlbumIds!),
      )
      .$if(!!options.tagIds && options.tagIds.length > 0, (qb) => hasTags(qb, options.tagIds!))
      .$if(options.tagIds === null, (qb) =>
        qb.where((eb) => eb.not(eb.exists((eb) => eb.selectFrom('tag_asset').whereRef('assetId', '=', 'asset.id')))),
      )
      .$if(!!options.excludeTagIds && options.excludeTagIds.length > 0, (qb) => withoutTags(qb, options.excludeTagIds!))
      .$if(!!options.personIds && options.personIds.length > 0, (qb) => hasPeople(qb, options.personIds!))
      .$if(!!options.excludePersonIds && options.excludePersonIds.length > 0, (qb) =>
        withoutPeople(qb, options.excludePersonIds!),
      )
      .$if(options.onlyPersonIds !== undefined && !!options.personIds && options.personIds.length > 0, (qb) =>
        withOnlyPeople(qb, options.personIds!, options.onlyPersonIds!),
      )
      .$if(options.hasPeople !== undefined, (qb) =>
        qb.where((eb) => {
          const exists = eb.exists(visibleAssetFaces(eb));
          return options.hasPeople ? exists : eb.not(exists);
        }),
      )
      .$if(options.hasNamedFaces !== undefined, (qb) =>
        qb.where((eb) => {
          const exists = eb.exists(namedFaces(eb, options.viewingUserId));
          return options.hasNamedFaces ? exists : eb.not(exists);
        }),
      )
      .$if(options.hasUnnamedFaces !== undefined, (qb) =>
        qb.where((eb) => {
          const exists = eb.exists(unnamedFaces(eb, options.viewingUserId));
          return options.hasUnnamedFaces ? exists : eb.not(exists);
        }),
      )
      .$if(!!options.createdBefore, (qb) => qb.where('asset.createdAt', '<=', options.createdBefore!))
      .$if(!!options.createdAfter, (qb) => qb.where('asset.createdAt', '>=', options.createdAfter!))
      .$if(!!options.uploadedBefore, (qb) =>
        qb.where((eb) => eb(uploadedAt(eb), '<=', toUploadedAtText(options.uploadedBefore!))),
      )
      .$if(!!options.uploadedAfter, (qb) =>
        qb.where((eb) => eb(uploadedAt(eb), '>=', toUploadedAtText(options.uploadedAfter!))),
      )
      .$if(!!options.updatedBefore, (qb) => qb.where('asset.updatedAt', '<=', options.updatedBefore!))
      .$if(!!options.updatedAfter, (qb) => qb.where('asset.updatedAt', '>=', options.updatedAfter!))
      .$if(!!options.trashedBefore, (qb) => qb.where('asset.deletedAt', '<=', options.trashedBefore!))
      .$if(!!options.trashedAfter, (qb) => qb.where('asset.deletedAt', '>=', options.trashedAfter!))
      .$if(!!options.takenBefore, (qb) => qb.where('asset.fileCreatedAt', '<=', options.takenBefore!))
      .$if(!!options.takenAfter, (qb) => qb.where('asset.fileCreatedAt', '>=', options.takenAfter!))
      // a video length says nothing about photos, so a length bound keeps the search to videos
      .$if(options.minDuration !== undefined || options.maxDuration !== undefined, (qb) =>
        qb
          .where('asset.type', '=', AssetType.Video)
          .$if(options.minDuration !== undefined, (qb) => qb.where('asset.duration', '>=', options.minDuration!))
          .$if(options.maxDuration !== undefined, (qb) => qb.where('asset.duration', '<=', options.maxDuration!)),
      )
      .$if(options.city !== undefined, (qb) =>
        qb
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .where('asset_exif.city', options.city === null ? 'is' : '=', options.city!),
      )
      .$if(options.state !== undefined, (qb) =>
        qb
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .where('asset_exif.state', options.state === null ? 'is' : '=', options.state!),
      )
      .$if(options.country !== undefined, (qb) =>
        qb
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .where('asset_exif.country', options.country === null ? 'is' : '=', options.country!),
      )
      .$if(options.make !== undefined, (qb) =>
        qb
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .where('asset_exif.make', options.make === null ? 'is' : '=', options.make!),
      )
      .$if(options.model !== undefined, (qb) =>
        qb
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .where('asset_exif.model', options.model === null ? 'is' : '=', options.model!),
      )
      .$if(options.lensModel !== undefined, (qb) =>
        qb
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .where('asset_exif.lensModel', options.lensModel === null ? 'is' : '=', options.lensModel!),
      )
      .$if(options.rating !== undefined, (qb) =>
        qb
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .where('asset_exif.rating', options.rating === null ? 'is' : '=', options.rating!),
      )
      .$if(!!options.checksum, (qb) => qb.where('asset.checksum', '=', options.checksum!))
      .$if(!!options.id, (qb) => qb.where('asset.id', '=', asUuid(options.id!)))
      .$if(!!options.libraryId, (qb) => qb.where('asset.libraryId', '=', asUuid(options.libraryId!)))
      .$if(!!options.userIds, (qb) => qb.where('asset.ownerId', '=', anyUuid(options.userIds!)))
      .$if(!!options.encodedVideoPath, (qb) =>
        qb
          .innerJoin('asset_file', (join) =>
            join
              .onRef('asset.id', '=', 'asset_file.assetId')
              .on('asset_file.type', '=', AssetFileType.EncodedVideo)
              .on('asset_file.isEdited', '=', false),
          )
          .where('asset_file.path', '=', options.encodedVideoPath!),
      )
      .$if(!!options.originalPath, (qb) =>
        qb.where(
          sql`f_unaccent(asset."originalPath") collate "default"`,
          'ilike',
          sql`'%' || f_unaccent(${options.originalPath}) || '%'`,
        ),
      )
      .$if(!!options.originalFileName, (qb) =>
        qb.where(
          sql`f_unaccent(asset."originalFileName")`,
          'ilike',
          sql`'%' || f_unaccent(${options.originalFileName}) || '%'`,
        ),
      )
      .$if(!!options.description, (qb) =>
        qb
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .where(
            sql`f_unaccent(asset_exif.description)`,
            'ilike',
            sql`'%' || f_unaccent(${options.description}) || '%'`,
          ),
      )
      .$if(!!options.ocr, (qb) =>
        qb
          .innerJoin('ocr_search', 'asset.id', 'ocr_search.assetId')
          .where(() => sql`f_unaccent(ocr_search.text) %>> f_unaccent(${tokenizeForSearch(options.ocr!).join(' ')})`),
      )
      .$if(!!options.transcript, (qb) => qb.where((eb) => transcriptMatches(eb, options.transcript!)))
      .$if(!!options.type, (qb) => qb.where('asset.type', '=', options.type!))
      .$if(options.isFavorite !== undefined, (qb) => qb.where('asset.isFavorite', '=', options.isFavorite!))
      .$if(options.isPrivate !== undefined, (qb) => qb.where('asset.isPrivate', '=', options.isPrivate!))
      .$if(options.isOffline !== undefined, (qb) => qb.where('asset.isOffline', '=', options.isOffline!))
      .$if(options.isEncoded !== undefined, (qb) =>
        qb.where((eb) => {
          const exists = eb.exists((eb) =>
            eb
              .selectFrom('asset_file')
              .whereRef('assetId', '=', 'asset.id')
              .where('type', '=', AssetFileType.EncodedVideo),
          );
          return options.isEncoded ? exists : eb.not(exists);
        }),
      )
      .$if(options.isMotion !== undefined, (qb) =>
        qb.where('asset.livePhotoVideoId', options.isMotion ? 'is not' : 'is', null),
      )
      .$if(!!options.isNotInAlbum && (!options.albumIds || options.albumIds.length === 0), (qb) =>
        qb.where((eb) => eb.not(eb.exists((eb) => eb.selectFrom('album_asset').whereRef('assetId', '=', 'asset.id')))),
      )
      .$if(options.withStacked === false, (qb) => qb.where('asset.stackId', 'is', null))
      .$if(!!options.withExif, withExifInner)
      .$if(!!(options.withFaces || options.withPeople), (qb) =>
        qb.select(withFacesAndPeople({ viewingUserId: options.viewingUserId! })),
      )
      .$if(!options.withDeleted, (qb) => qb.where('asset.deletedAt', 'is', null))
  );
}

type AssetExpressionBuilder = ExpressionBuilder<DB, 'asset' | 'asset_exif'>;

const albumAssets = (eb: AssetExpressionBuilder) =>
  eb.selectFrom('album_asset').whereRef('album_asset.assetId', '=', 'asset.id');

const visibleFaces = (eb: AssetExpressionBuilder) =>
  eb
    .selectFrom('asset_face')
    .whereRef('asset_face.assetId', '=', 'asset.id')
    .where('asset_face.deletedAt', 'is', null)
    .where('asset_face.isVisible', '=', true);

const tagAssets = (eb: AssetExpressionBuilder) =>
  eb.selectFrom('tag_asset').whereRef('tag_asset.assetId', '=', 'asset.id');

// shared any/all/none mechanics; `matchesAll` only receives deduplicated multi-id lists,
// so its `count(distinct id) = ids.length` check stays satisfiable
function idsPredicates(
  eb: AssetExpressionBuilder,
  { any, all, none }: IdsFilter = {},
  ops: {
    matchesAny: (ids: string[]) => Expression<SqlBool>;
    matchesAll: (ids: string[]) => Expression<SqlBool>;
  },
) {
  const predicates: Expression<SqlBool>[] = [];
  if (any) {
    predicates.push(ops.matchesAny(any));
  }
  if (all) {
    const ids = uniqueIds(all);
    predicates.push(ids.length === 1 ? ops.matchesAny(ids) : ops.matchesAll(ids));
  }
  if (none) {
    predicates.push(eb.not(ops.matchesAny(none)));
  }
  return predicates;
}

function albumIdsPredicates(eb: AssetExpressionBuilder, filter?: IdsFilter) {
  const matching = (ids: string[]) => albumAssets(eb).where('album_asset.albumId', '=', anyUuid(ids));
  return idsPredicates(eb, filter, {
    matchesAny: (ids) => eb.exists(matching(ids)),
    matchesAll: (ids) =>
      eb.exists(
        matching(ids)
          .select('album_asset.assetId')
          .groupBy('album_asset.assetId')
          .having((eb) => eb.fn.count('album_asset.albumId').distinct(), '=', ids.length),
      ),
  });
}

function personIdsPredicates(eb: AssetExpressionBuilder, filter?: IdsFilter) {
  const matching = (ids: string[]) => visibleFaces(eb).where('asset_face.personGroupId', '=', anyUuid(ids));
  return idsPredicates(eb, filter, {
    matchesAny: (ids) => eb.exists(matching(ids)),
    matchesAll: (ids) =>
      eb.exists(
        matching(ids)
          .select('asset_face.assetId')
          .groupBy('asset_face.assetId')
          .having((eb) => eb.fn.count('asset_face.personGroupId').distinct(), '=', ids.length),
      ),
  });
}

function tagIdsPredicates(eb: AssetExpressionBuilder, filter?: IdsFilter) {
  const matching = (ids: string[]) =>
    tagAssets(eb)
      .innerJoin('tag_closure', 'tag_asset.tagId', 'tag_closure.id_descendant')
      .where('tag_closure.id_ancestor', '=', anyUuid(ids));
  return idsPredicates(eb, filter, {
    matchesAny: (ids) => eb.exists(matching(ids)),
    matchesAll: (ids) =>
      eb.exists(
        matching(ids)
          .select('tag_asset.assetId')
          .groupBy('tag_asset.assetId')
          .having((eb) => eb.fn.count('tag_closure.id_ancestor').distinct(), '=', ids.length),
      ),
  });
}

type ComparisonFilter<T> = {
  eq?: T | null;
  ne?: T | null;
  lt?: T;
  lte?: T;
  gt?: T;
  gte?: T;
  in?: T[];
  notIn?: T[];
};

// one operator dispatch for every filter shape; the DTO schemas constrain which
// operators (and null literals) each filter can actually carry
function comparisonPredicates<TB extends keyof DB, RE extends ReferenceExpression<DB, TB>>(
  eb: ExpressionBuilder<DB, TB>,
  column: RE,
  filter: ComparisonFilter<OperandValueExpression<DB, TB, RE>> = {},
  { keepMissing = false }: { keepMissing?: boolean } = {},
) {
  const predicates: Expression<SqlBool>[] = [];
  const orMissing = (predicate: Expression<SqlBool>) =>
    keepMissing ? eb.or([eb(column, 'is', null), predicate]) : predicate;
  if (filter.eq !== undefined) {
    predicates.push(filter.eq === null ? eb(column, 'is', null) : eb(column, '=', filter.eq));
  }
  if (filter.ne !== undefined) {
    predicates.push(filter.ne === null ? eb(column, 'is not', null) : orMissing(eb(column, '!=', filter.ne)));
  }
  if (filter.lt !== undefined) {
    predicates.push(eb(column, '<', filter.lt));
  }
  if (filter.lte !== undefined) {
    predicates.push(eb(column, '<=', filter.lte));
  }
  if (filter.gt !== undefined) {
    predicates.push(eb(column, '>', filter.gt));
  }
  if (filter.gte !== undefined) {
    predicates.push(eb(column, '>=', filter.gte));
  }
  if (filter.in !== undefined) {
    predicates.push(eb(column, 'in', filter.in));
  }
  if (filter.notIn !== undefined) {
    predicates.push(orMissing(eb(column, 'not in', filter.notIn)));
  }
  return predicates;
}

type StringColumn =
  | 'asset_exif.city'
  | 'asset_exif.state'
  | 'asset_exif.country'
  | 'asset_exif.make'
  | 'asset_exif.model'
  | 'asset_exif.lensModel'
  | 'asset_exif.description'
  | 'asset.originalFileName'
  | 'asset.originalPath';

function stringPatternPredicates(eb: AssetExpressionBuilder, column: StringColumn, filter: StringPatternFilter = {}) {
  const ref = sql.ref(column);
  const predicates = comparisonPredicates(eb, column, filter);
  if (filter.like !== undefined) {
    predicates.push(sql<SqlBool>`f_unaccent(${ref}) ilike ('%' || f_unaccent(${filter.like}) || '%')`);
  }
  if (filter.notLike !== undefined) {
    predicates.push(sql<SqlBool>`f_unaccent(${ref}) not ilike ('%' || f_unaccent(${filter.notLike}) || '%')`);
  }
  if (filter.startsWith !== undefined) {
    predicates.push(sql<SqlBool>`f_unaccent(${ref}) ilike (f_unaccent(${filter.startsWith}) || '%')`);
  }
  if (filter.endsWith !== undefined) {
    predicates.push(sql<SqlBool>`f_unaccent(${ref}) ilike ('%' || f_unaccent(${filter.endsWith}))`);
  }
  return predicates;
}

function checksumPredicates(eb: AssetExpressionBuilder, filter: StringFilter = {}) {
  return comparisonPredicates(eb, 'asset.checksum', {
    eq: filter.eq === undefined ? undefined : fromChecksum(filter.eq),
    ne: filter.ne === undefined ? undefined : fromChecksum(filter.ne),
    in: filter.in?.map((checksum) => fromChecksum(checksum)),
    notIn: filter.notIn?.map((checksum) => fromChecksum(checksum)),
  });
}

const encodedVideoFiles = (eb: AssetExpressionBuilder) =>
  eb
    .selectFrom('asset_file')
    .whereRef('asset_file.assetId', '=', 'asset.id')
    .where('asset_file.type', '=', AssetFileType.EncodedVideo);

function existsPredicates(
  eb: AssetExpressionBuilder,
  filter: { eq: boolean } | undefined,
  subquery: () => Expression<unknown>,
): Expression<SqlBool>[] {
  if (!filter) {
    return [];
  }
  const exists = eb.exists(subquery());
  return [filter.eq ? exists : eb.not(exists)];
}

// predicates are collected as expressions rather than chained `where` calls so the same
// helpers can build each `or` branch, which must compose into eb.and/eb.or
function branchPredicates(eb: AssetExpressionBuilder, branch: SearchFilterBranch) {
  const { encodedVideoPath } = branch;
  return [
    ...comparisonPredicates(eb, 'asset.id', branch.id),
    ...comparisonPredicates(eb, 'asset.libraryId', branch.libraryId),
    ...comparisonPredicates(eb, 'asset.type', branch.type),
    ...comparisonPredicates(eb, 'asset.visibility', branch.visibility),
    ...(branch.isFavorite ? [eb('asset.isFavorite', '=', branch.isFavorite.eq)] : []),
    ...(branch.isPrivate ? [eb('asset.isPrivate', '=', branch.isPrivate.eq)] : []),
    ...(branch.isOffline ? [eb('asset.isOffline', '=', branch.isOffline.eq)] : []),
    ...(branch.isMotion ? [eb('asset.livePhotoVideoId', branch.isMotion.eq ? 'is not' : 'is', null)] : []),
    ...existsPredicates(eb, branch.isEncoded, () => encodedVideoFiles(eb)),
    ...existsPredicates(eb, branch.hasAlbums, () => albumAssets(eb)),
    ...existsPredicates(eb, branch.hasPeople, () => visibleFaces(eb)),
    ...existsPredicates(eb, branch.hasTags, () => tagAssets(eb)),
    ...stringPatternPredicates(eb, 'asset.originalFileName', branch.originalFileName),
    ...stringPatternPredicates(eb, 'asset.originalPath', branch.originalPath),
    ...(branch.ocr
      ? [
          eb.exists(
            eb
              .selectFrom('ocr_search')
              .whereRef('ocr_search.assetId', '=', 'asset.id')
              .where(
                sql<SqlBool>`f_unaccent(ocr_search.text) %>> f_unaccent(${tokenizeForSearch(branch.ocr.matches).join(' ')})`,
              ),
          ),
        ]
      : []),
    ...(branch.transcript ? [transcriptMatches(eb, branch.transcript.matches)] : []),
    ...comparisonPredicates(eb, 'asset.fileCreatedAt', branch.takenAt),
    ...comparisonPredicates(eb, 'asset.localDateTime', branch.localDateTime),
    ...comparisonPredicates(eb, 'asset.createdAt', branch.createdAt),
    ...comparisonPredicates(eb, 'asset.updatedAt', branch.updatedAt),
    ...comparisonPredicates(eb, 'asset.deletedAt', branch.trashedAt),
    ...albumIdsPredicates(eb, branch.albumIds),
    ...personIdsPredicates(eb, branch.personIds),
    ...tagIdsPredicates(eb, branch.tagIds),
    ...checksumPredicates(eb, branch.checksum),
    ...(encodedVideoPath
      ? [
          eb.exists(
            encodedVideoFiles(eb)
              .where('asset_file.isEdited', '=', false)
              .where((eb) => eb.and(comparisonPredicates(eb, 'asset_file.path', encodedVideoPath))),
          ),
        ]
      : []),
  ];
}

/** with `keepMissing`, leaving out a value (`ne`, `notIn`) keeps the assets that have none */
function exifPredicates(
  eb: AssetExpressionBuilder,
  branch: SearchFilterBranch,
  options: { keepMissing?: boolean } = {},
) {
  return [
    ...comparisonPredicates(eb, 'asset_exif.city', branch.city, options),
    ...comparisonPredicates(eb, 'asset_exif.state', branch.state, options),
    ...comparisonPredicates(eb, 'asset_exif.country', branch.country, options),
    ...comparisonPredicates(eb, 'asset_exif.make', branch.make, options),
    ...comparisonPredicates(eb, 'asset_exif.model', branch.model, options),
    ...comparisonPredicates(eb, 'asset_exif.lensModel', branch.lensModel, options),
    ...stringPatternPredicates(eb, 'asset_exif.description', branch.description),
    ...comparisonPredicates(eb, 'asset_exif.rating', branch.rating, options),
    ...comparisonPredicates(eb, 'asset_exif.fileSizeInByte', branch.fileSizeInBytes),
  ];
}

/**
The structured search filter as one condition on the rows of a query over `asset`, for queries that bring their own
scope (time buckets). The conditions on exif data are checked in a subquery, so the query does not have to join it.
An asset without a value, or without any exif data, passes a condition that only leaves out other values.

Favorites are personal: with `viewerId`, an asset of someone else never counts as a favorite, like in the response.
*/
export function assetFilterPredicate(
  eb: ExpressionBuilder<DB, 'asset'>,
  filter: SearchFilter,
  { viewerId }: { viewerId?: string } = {},
) {
  const assets = eb as unknown as AssetExpressionBuilder;
  const matches = ({ isFavorite, ...branch }: SearchFilterBranch) => {
    const predicates = branchPredicates(assets, branch);
    if (isFavorite) {
      const favorite = viewerId
        ? eb.and([eb('asset.isFavorite', '=', true), eb('asset.ownerId', '=', asUuid(viewerId))])
        : eb('asset.isFavorite', '=', true);
      predicates.push(isFavorite.eq ? favorite : eb.not(favorite));
    }

    const exif = exifPredicates(assets, branch, { keepMissing: true });
    if (exif.length > 0) {
      predicates.push(
        eb.exists(
          eb
            .selectFrom(sql`(select 1)`.as('one'))
            .leftJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
            .where(assets.and(exif)),
        ),
      );
    }
    return eb.and(predicates);
  };

  const { or, ...branch } = filter;
  return or ? eb.and([matches(branch), eb.or(or.map((branch) => matches(branch)))]) : matches(branch);
}

// ordering is deliberately left to the caller so aggregate-only consumers (counts, stats)
// can compose the same filters without stripping an order by
export function searchAssetBuilder(kysely: Kysely<DB>, options: AssetSearchBuilderV3Options, scope: AssetSearchScope) {
  const filter = options.filter ?? {};
  const branches = filter.or ?? [];
  const eb = expressionBuilder<DB, 'asset' | 'asset_exif'>();
  const ownership = eb('asset.ownerId', '=', anyUuid(scope.userIds));
  // search universe: own+partner assets unless album-confined, which searches the albums instead;
  // ownership lands nowhere (top level confined), per unconfined branch, or hoisted globally
  const topConfined = isAlbumConfined(filter);
  const anyBranchConfined = branches.some((branch) => isAlbumConfined(branch));
  const scopePerBranch = !topConfined && anyBranchConfined;
  const scopeGlobally = !topConfined && !anyBranchConfined;

  const [topExif, ...branchExif] = [filter, ...branches].map((branch) => exifPredicates(eb, branch));
  const predicates = [...branchPredicates(eb, filter), ...topExif];
  if (branches.length > 0) {
    predicates.push(
      eb.or(
        branches.map((branch, i) =>
          eb.and([
            ...branchPredicates(eb, branch),
            ...branchExif[i],
            ...(scopePerBranch && !isAlbumConfined(branch) ? [ownership] : []),
          ]),
        ),
      ),
    );
  }

  return (
    kysely
      .withPlugin(joinDeduplicationPlugin)
      .selectFrom('asset')
      .$if(
        [topExif, ...branchExif].some((exif) => exif.length > 0),
        (qb) => qb.leftJoin('asset_exif', 'asset.id', 'asset_exif.assetId'),
      )
      .$if(!!options.withExif, (qb) => qb.select(selectReturnedExifInfo))
      .$if(scopeGlobally, (qb) => qb.where(ownership))
      .where(
        eb.or([eb('asset.visibility', '!=', AssetVisibility.Locked), eb('asset.ownerId', '=', scope.lockedOwnerId)]),
      )
      // private assets belong to their owner alone, and only while that owner's session is in private mode
      .where(
        scope.privateOwnerId
          ? eb.or([eb('asset.isPrivate', '=', false), eb('asset.ownerId', '=', scope.privateOwnerId)])
          : eb('asset.isPrivate', '=', false),
      )
      .$if(!isViewUnrestricted(scope.view), (qb) => qb.where((eb) => viewAssetPredicate(eb, scope.view!)))
      .$if(!!(options.withFaces || options.withPeople), (qb) =>
        qb.select(withFacesAndPeople({ viewingUserId: scope.viewingUserId! })),
      )
      .$if(options.withStacked === false, (qb) => qb.where('asset.stackId', 'is', null))
      .$if(predicates.length > 0, (qb) => qb.where(eb.and(predicates)))
  );
}

const scopeExample: AssetSearchScope = {
  userIds: [DummyValue.UUID],
  lockedOwnerId: DummyValue.UUID,
  privateOwnerId: null,
};

export const searchMetadataV3Examples: GenerateSqlQueries[] = [
  { name: 'baseline', params: [{ take: 100 }, {}, scopeExample] },
  {
    name: 'or-mixed-scope',
    params: [
      { take: 100 },
      {
        filter: { or: [{ albumIds: { any: [DummyValue.UUID] } }, { city: { eq: DummyValue.STRING } }] },
      },
      scopeExample,
    ],
  },
  {
    name: 'or-exif-only',
    params: [
      { take: 100 },
      {
        filter: { or: [{ city: { eq: DummyValue.STRING } }] },
      },
      scopeExample,
    ],
  },
  {
    name: 'string-eq-null',
    params: [{ take: 100 }, { filter: { city: { eq: null } } }, scopeExample],
  },
  {
    name: 'string-pattern-like',
    params: [
      { take: 100 },
      {
        filter: { description: { like: DummyValue.STRING } },
      },
      scopeExample,
    ],
  },
  {
    name: 'string-pattern-notLike',
    params: [
      { take: 100 },
      {
        filter: { description: { notLike: DummyValue.STRING } },
      },
      scopeExample,
    ],
  },
  {
    name: 'string-pattern-startsWith',
    params: [
      { take: 100 },
      {
        filter: { originalFileName: { startsWith: DummyValue.STRING } },
      },
      scopeExample,
    ],
  },
  {
    name: 'string-similarity-ocr',
    params: [{ take: 100 }, { filter: { ocr: { matches: DummyValue.STRING } } }, scopeExample],
  },
  {
    name: 'string-similarity-transcript',
    params: [{ take: 100 }, { filter: { transcript: { matches: DummyValue.STRING } } }, scopeExample],
  },
  {
    name: 'ids-any',
    params: [{ take: 100 }, { filter: { albumIds: { any: [DummyValue.UUID] } } }, scopeExample],
  },
  {
    name: 'ids-all',
    params: [
      { take: 100 },
      {
        filter: { personIds: { all: [DummyValue.UUID, DummyValue.UUID_1] } },
      },
      scopeExample,
    ],
  },
  {
    name: 'ids-all-single',
    params: [{ take: 100 }, { filter: { albumIds: { all: [DummyValue.UUID] } } }, scopeExample],
  },
  {
    name: 'ids-none',
    params: [{ take: 100 }, { filter: { tagIds: { none: [DummyValue.UUID] } } }, scopeExample],
  },
  {
    name: 'ids-tags-all',
    params: [
      { take: 100 },
      {
        filter: { tagIds: { all: [DummyValue.UUID, DummyValue.UUID_1] } },
      },
      scopeExample,
    ],
  },
  {
    name: 'has-albums-false',
    params: [{ take: 100 }, { filter: { hasAlbums: { eq: false } } }, scopeExample],
  },
  {
    name: 'is-encoded',
    params: [{ take: 100 }, { filter: { isEncoded: { eq: true } } }, scopeExample],
  },
  {
    name: 'number-range',
    params: [
      { take: 100 },
      {
        filter: { fileSizeInBytes: { gte: 100, lte: 1000 } },
      },
      scopeExample,
    ],
  },
  {
    name: 'date-eq',
    params: [{ take: 100 }, { filter: { takenAt: { eq: DummyValue.DATE } } }, scopeExample],
  },
  {
    name: 'date-range',
    params: [
      { take: 100 },
      {
        filter: { takenAt: { gte: DummyValue.DATE, lt: DummyValue.DATE } },
      },
      scopeExample,
    ],
  },
  {
    name: 'order-fileSize-noExif',
    params: [
      { take: 100 },
      {
        order: { field: SearchOrderField.FileSizeInBytes, direction: AssetOrder.Desc },
        withExif: false,
      },
      scopeExample,
    ],
  },
  {
    name: 'order-rating-withExif',
    params: [
      { take: 100 },
      {
        order: { field: SearchOrderField.Rating, direction: AssetOrder.Asc },
        withExif: true,
      },
      scopeExample,
    ],
  },
  {
    name: 'or-branches',
    params: [
      { take: 100 },
      {
        filter: {
          or: [{ isFavorite: { eq: true } }, { personIds: { any: [DummyValue.UUID] } }],
        },
      },
      scopeExample,
    ],
  },
  {
    name: 'or-with-top-level',
    params: [
      { take: 100 },
      {
        filter: {
          takenAt: { gte: DummyValue.DATE, lt: DummyValue.DATE },
          or: [{ isFavorite: { eq: true } }, { albumIds: { any: [DummyValue.UUID] } }],
        },
      },
      scopeExample,
    ],
  },
  {
    name: 'cursor',
    params: [
      {
        take: 100,
        cursor: {
          field: SearchOrderField.FileCreatedAt,
          direction: AssetOrder.Desc,
          value: DummyValue.TIME_BUCKET,
          id: DummyValue.UUID,
        },
      },
      { filter: { isFavorite: { eq: true } } },
      scopeExample,
    ],
  },
  {
    name: 'cursor-nullable-order',
    params: [
      {
        take: 100,
        cursor: { field: SearchOrderField.Rating, direction: AssetOrder.Desc, value: 3, id: DummyValue.UUID },
      },
      { order: { field: SearchOrderField.Rating, direction: AssetOrder.Desc } },
      scopeExample,
    ],
  },
  {
    name: 'cursor-null-tail',
    params: [
      {
        take: 100,
        cursor: { field: SearchOrderField.Rating, direction: AssetOrder.Desc, value: null, id: DummyValue.UUID },
      },
      { order: { field: SearchOrderField.Rating, direction: AssetOrder.Desc } },
      scopeExample,
    ],
  },
];

export const searchRandomV3Examples: GenerateSqlQueries[] = [
  { name: 'baseline', params: [100, {}, scopeExample] },
  {
    name: 'with-filter',
    params: [100, { filter: { isFavorite: { eq: true } } }, scopeExample],
  },
];

export const searchSmartV3Examples: GenerateSqlQueries[] = [
  {
    name: 'baseline',
    params: [{ take: 100 }, { embedding: DummyValue.VECTOR }, scopeExample],
  },
  {
    name: 'with-filter',
    params: [
      { take: 100 },
      {
        embedding: DummyValue.VECTOR,
        filter: { takenAt: { gte: DummyValue.DATE, lt: DummyValue.DATE } },
      },
      scopeExample,
    ],
  },
  {
    name: 'cursor',
    params: [{ take: 100, cursor: { distance: 0.5 } }, { embedding: DummyValue.VECTOR }, scopeExample],
  },
];

export const searchStatisticsV3Examples: GenerateSqlQueries[] = [
  { name: 'baseline', params: [{}, scopeExample] },
  {
    name: 'with-filter',
    params: [
      {
        filter: {
          takenAt: { gte: DummyValue.DATE, lt: DummyValue.DATE },
          fileSizeInBytes: { gte: 100 },
        },
      },
      scopeExample,
    ],
  },
  {
    name: 'with-or',
    params: [
      {
        filter: {
          or: [{ isFavorite: { eq: true } }, { hasAlbums: { eq: false } }],
        },
      },
      scopeExample,
    ],
  },
];

export type ReindexVectorIndexOptions = { indexName: string; lists?: number };

type VectorIndexQueryOptions = { table: string; vectorExtension: VectorExtension } & ReindexVectorIndexOptions;

export function vectorIndexQuery({ vectorExtension, table, indexName, lists = 1 }: VectorIndexQueryOptions): string {
  switch (vectorExtension) {
    case DatabaseExtension.VectorChord: {
      return `
        CREATE INDEX IF NOT EXISTS ${indexName} ON ${table} USING vchordrq (embedding halfvec_cosine_ops) WITH (options = $$
        rerank_in_table = true
        residual_quantization = ${indexName === VectorIndex.Clip || indexName === VectorIndex.ClipFrame}
        [build.internal]
        lists = [${lists}]
        spherical_centroids = true
        build_threads = 4
        sampling_factor = 1024
        $$)`;
    }
    case DatabaseExtension.Vector: {
      return `
        CREATE INDEX IF NOT EXISTS ${indexName} ON ${table}
        USING hnsw (embedding halfvec_cosine_ops)
        WITH (ef_construction = 300, m = 16)`;
    }
    default: {
      throw new Error(`Unsupported vector extension: '${vectorExtension}'`);
    }
  }
}

export const updateLockedColumns = <T extends Record<string, unknown> & { lockedProperties?: LockableProperty[] }>(
  exif: T,
) => {
  exif.lockedProperties = lockableProperties.filter((property) => Object.hasOwn(exif, property));
  return exif;
};
