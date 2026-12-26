import { Injectable } from '@nestjs/common';
import {
  sql,
  type ExpressionBuilder,
  type Insertable,
  type Kysely,
  type NotNull,
  type SelectQueryBuilder,
  type Selectable,
  type ShallowDehydrateObject,
  type Updateable,
} from 'kysely';
import { isEmpty, isUndefined, omitBy } from 'lodash-es';
import { InjectKysely } from 'nestjs-kysely';
import { JOBS_LIBRARY_PAGINATION_SIZE } from 'src/constants.js';
import { LockableProperty, Stack, lockableProperties } from 'src/database.js';
import { Chunked, ChunkedArray, DummyValue, GenerateSql } from 'src/decorators.js';
import { isMetadataHidden, type AuthDto } from 'src/dtos/auth.dto.js';
import { SearchFilter } from 'src/dtos/search.dto.js';
import { TimelineFacet } from 'src/dtos/time-bucket.dto.js';
import {
  AssetFileType,
  AssetOrder,
  AssetOrderBy,
  AssetStatus,
  AssetType,
  AssetVisibility,
  CalendarHeatmapType,
  StackSource,
} from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { AssetAudioTable, AssetKeyframeTable, AssetVideoTable } from 'src/schema/tables/asset-av.table.js';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';
import { AssetFileTable } from 'src/schema/tables/asset-file.table.js';
import { AssetJobStatusTable } from 'src/schema/tables/asset-job-status.table.js';
import { AssetMetadataTable } from 'src/schema/tables/asset-metadata.table.js';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import { toPrivateScope } from 'src/utils/access.js';
import {
  anyUuid,
  asUuid,
  assetFilterPredicate,
  hasPeople,
  inSharedAlbum,
  isTagHidden,
  isViewUnrestricted,
  removeUndefinedKeys,
  truncatedDate,
  viewAssetPredicate,
  withCoordinatesFilter,
  withDefaultVisibility,
  withEdits,
  withExif,
  withFaces,
  withFacesAndPeople,
  withFilePath,
  withFiles,
  withLibrary,
  withOwner,
  withPrivateAlbumScope,
  withPrivateScope,
  withSmartSearch,
  withTagId,
  withTags,
  type PrivateScope,
} from 'src/utils/database.js';

export type AssetStats = Record<AssetType, number>;

export interface BoundingBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

interface AssetStatsOptions {
  isFavorite?: boolean;
  isPrivate?: boolean;
  isTrashed?: boolean;
  visibility?: AssetVisibility;
}

interface LivePhotoSearchOptions {
  ownerId: string;
  libraryId?: string | null;
  livePhotoCID: string;
  otherAssetId: string;
  type: AssetType;
}

interface AssetBuilderOptions {
  isFavorite?: boolean;
  isPrivate?: boolean;
  isTrashed?: boolean;
  isDuplicate?: boolean;
  albumId?: string;
  tagId?: string;
  personId?: string;
  userIds?: string[];
  withStacked?: boolean;
  /** with `withStacked`, whether automatic stacks are collapsed too; when false their assets are listed individually */
  withAutoStacked?: boolean;
  exifInfo?: boolean;
  status?: AssetStatus;
  assetType?: AssetType;
  visibility?: AssetVisibility;
  withCoordinates?: boolean;
  hasCoordinates?: boolean;
  bbox?: BoundingBox;
  filter?: SearchFilter;
}

export interface TimeBucketOptions extends AssetBuilderOptions {
  order?: AssetOrder;
  orderBy?: AssetOrderBy;
}

export interface TimelineFacetItem {
  id?: string;
  value: string | null;
  parent?: string | null;
  count: number;
}

export interface TimeBucketItem {
  timeBucket: string;
  count: number;
}

export interface YearMonthDay {
  day: number;
  month: number;
  year: number;
}

interface AssetExploreFieldOptions {
  maxFields: number;
  minAssetsPerField: number;
}

interface AssetGetByChecksumOptions {
  ownerId: string;
  checksum: Buffer;
  libraryId?: string;
}

interface GetByIdsRelations {
  exifInfo?: boolean;
  faces?: { person?: boolean; withDeleted?: boolean; viewingUserId?: string };
  files?: boolean;
  library?: boolean;
  owner?: boolean;
  smartSearch?: boolean;
  stack?: { assets?: boolean };
  tags?: boolean;
  edits?: boolean;
}

type UpsertExifOptions = {
  exif: Insertable<AssetExifTable>;
  audio?: Insertable<AssetAudioTable>;
  video?: Insertable<AssetVideoTable>;
  keyframes?: Insertable<AssetKeyframeTable>;
  lockedPropertiesBehavior: 'override' | 'append' | 'skip';
  /**
  With `skip`: the `updateId` the row had before the values were read. Lockable properties are kept when the row
  changed since then, for example when a user edit was written to the sidecar while the file was being read.
  */
  updateId?: string | null;
};

const distinctLocked = <T extends LockableProperty[] | null>(eb: ExpressionBuilder<DB, 'asset_exif'>, columns: T) =>
  sql<T>`nullif(array(select distinct unnest(${eb.ref('asset_exif.lockedProperties')} || ${columns})), '{}')`;

const getBoundingCircle = (bbox: BoundingBox) => {
  const { west, south, east, north } = bbox;
  const eastUnwrapped = west <= east ? east : east + 360;
  const centerLongitude = (((west + eastUnwrapped) / 2 + 540) % 360) - 180;
  const centerLatitude = (south + north) / 2;
  const radius = sql<number>`greatest(
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${south}, ${west})),
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${south}, ${east})),
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${north}, ${west})),
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${north}, ${east}))
  )`;

  return { centerLatitude, centerLongitude, radius };
};

const withBoundingBox = <T>(qb: SelectQueryBuilder<DB, 'asset' | 'asset_exif', T>, bbox: BoundingBox) => {
  const { west, south, east, north } = bbox;
  const withLatitude = qb.where('asset_exif.latitude', '>=', south).where('asset_exif.latitude', '<=', north);

  if (west <= east) {
    return withLatitude.where('asset_exif.longitude', '>=', west).where('asset_exif.longitude', '<=', east);
  }

  return withLatitude.where((eb) =>
    eb.or([eb('asset_exif.longitude', '>=', west), eb('asset_exif.longitude', '<=', east)]),
  );
};

const isInBoundingBox = (eb: ExpressionBuilder<DB, 'asset'>, bbox: BoundingBox) =>
  eb.exists(
    withBoundingBox(
      eb.selectFrom(['asset_exif']).whereRef('asset_exif.assetId', '=', 'asset.id') as unknown as SelectQueryBuilder<
        DB,
        'asset' | 'asset_exif',
        unknown
      >,
      bbox,
    ),
  );

export type LibraryScanAsset = Awaited<ReturnType<AssetRepository['getLibraryScanPage']>>[number];
/** a facet lists its most used values, a menu longer than this helps nobody */
const MAX_FACET_VALUES = 500;

const facetExifColumns = {
  [TimelineFacet.City]: { value: 'asset_exif.city', parent: 'asset_exif.country' },
  [TimelineFacet.Camera]: { value: 'asset_exif.model', parent: 'asset_exif.make' },
  [TimelineFacet.Lens]: { value: 'asset_exif.lensModel', parent: undefined },
} as const;

/** the asset belongs to a stack that was created automatically */
const isInAutoStack = (eb: ExpressionBuilder<DB, 'asset'>) =>
  eb.exists(
    eb
      .selectFrom('stack as auto_stack')
      .whereRef('auto_stack.id', '=', 'asset.stackId')
      .where('auto_stack.source', '=', StackSource.Auto),
  );

/** The filters of a time bucket query that a stack member has to pass as well to stand for its stack */
type StackMemberFilters = Pick<
  AssetBuilderOptions,
  | 'visibility'
  | 'isFavorite'
  | 'isPrivate'
  | 'assetType'
  | 'albumId'
  | 'tagId'
  | 'personId'
  | 'hasCoordinates'
  | 'isTrashed'
  | 'bbox'
  | 'filter'
>;

/** whether the query can leave out a stack's primary asset while keeping another member */
const hasStackMemberFilters = (options: StackMemberFilters) =>
  (!!options.visibility && options.visibility !== AssetVisibility.Timeline) ||
  options.isFavorite !== undefined ||
  options.isPrivate !== undefined ||
  !!options.assetType ||
  !!options.albumId ||
  !!options.tagId ||
  !!options.personId ||
  options.hasCoordinates !== undefined ||
  !!options.filter;

/**
While a view or the query's own filters (favorites, videos, a tag, a person, an album) leave out some stack members,
the stack is represented by its primary asset when that passes and otherwise by the first member that does (oldest
first), so every stack shows once and disappears only when no member passes. Members are private together, so the
privacy of the row itself applies to all of them.
*/
const isStackRepresentative = (
  eb: ExpressionBuilder<DB, 'asset'>,
  scope: PrivateScope,
  filters: StackMemberFilters = {},
  viewerId?: string,
) =>
  eb(
    'asset.id',
    '=',
    eb
      .selectFrom('asset as member')
      .innerJoin('stack as member_stack', 'member_stack.id', 'member.stackId')
      .select('member.id')
      .whereRef('member.stackId', '=', 'asset.stackId')
      .where('member.deletedAt', filters.isTrashed ? 'is not' : 'is', null)
      .where((eb) => {
        // with a filter, every member the timeline can hold may stand for the stack
        if (filters.filter && !filters.visibility) {
          return eb('member.visibility', 'in', [AssetVisibility.Archive, AssetVisibility.Timeline]);
        }

        return filters.visibility && (filters.filter || filters.visibility !== AssetVisibility.Timeline)
          ? eb('member.visibility', '=', filters.visibility)
          : eb.or([
              eb('member.id', '=', eb.ref('member_stack.primaryAssetId')),
              eb('member.visibility', '=', AssetVisibility.Timeline),
            ]);
      })
      .$if(filters.isFavorite !== undefined, (qb) => qb.where('member.isFavorite', '=', filters.isFavorite!))
      .$if(filters.isPrivate !== undefined, (qb) => qb.where('member.isPrivate', '=', filters.isPrivate!))
      .$if(!!filters.assetType, (qb) => qb.where('member.type', '=', filters.assetType!))
      .$if(!!filters.albumId, (qb) =>
        qb.where((eb) =>
          eb.exists(
            eb
              .selectFrom('album_asset as member_album')
              .whereRef('member_album.assetId', '=', 'member.id')
              .where('member_album.albumId', '=', asUuid(filters.albumId!)),
          ),
        ),
      )
      .$if(!!filters.tagId, (qb) =>
        qb.where((eb) =>
          eb.exists(
            eb
              .selectFrom('tag_closure as member_tag_closure')
              .innerJoin('tag_asset as member_tag', 'member_tag.tagId', 'member_tag_closure.id_descendant')
              .whereRef('member_tag.assetId', '=', 'member.id')
              .where('member_tag_closure.id_ancestor', '=', filters.tagId!),
          ),
        ),
      )
      .$if(!!filters.personId, (qb) =>
        qb.where((eb) =>
          eb.exists(
            eb
              .selectFrom('asset_face as member_face')
              .whereRef('member_face.assetId', '=', 'member.id')
              .where('member_face.personGroupId', '=', asUuid(filters.personId!))
              .where('member_face.deletedAt', 'is', null)
              .where('member_face.isVisible', 'is', true),
          ),
        ),
      )
      .$if(filters.hasCoordinates !== undefined, (qb) =>
        qb.where((eb) =>
          eb.exists(
            eb
              .selectFrom('asset_exif as member_exif')
              .whereRef('member_exif.assetId', '=', 'member.id')
              .where((eb) =>
                filters.hasCoordinates
                  ? eb.and([eb('member_exif.latitude', 'is not', null), eb('member_exif.longitude', 'is not', null)])
                  : eb.or([eb('member_exif.latitude', 'is', null), eb('member_exif.longitude', 'is', null)]),
              ),
          ),
        ),
      )
      .$if(!!filters.filter, (qb) =>
        qb.where('member.id', 'in', (eb) =>
          eb
            .selectFrom('asset')
            .select('asset.id')
            .whereRef('asset.id', '=', 'member.id')
            .$if(!!filters.isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
            .$if(!!filters.bbox, (qb) => qb.where((eb) => isInBoundingBox(eb, filters.bbox!)))
            .where((eb) => assetFilterPredicate(eb, filters.filter!, { viewerId })),
        ),
      )
      .$if(!isViewUnrestricted(scope.view), (qb) =>
        qb.where((eb) =>
          viewAssetPredicate(eb, scope.view!, { assetIdRef: 'member.id', isPrivateRef: 'member.isPrivate' }),
        ),
      )
      .orderBy((eb) => eb('member.id', '=', eb.ref('member_stack.primaryAssetId')), 'desc')
      .orderBy('member.fileCreatedAt', 'asc')
      .orderBy('member.id', 'asc')
      .limit(1),
  );

@Injectable()
export class AssetRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({
    params: [
      {
        exif: { dateTimeOriginal: DummyValue.DATE, lockedProperties: ['dateTimeOriginal'] },
        lockedPropertiesBehavior: 'append',
      },
    ],
  })
  async upsertExif({
    exif,
    audio,
    video,
    keyframes,
    lockedPropertiesBehavior,
    updateId,
  }: UpsertExifOptions): Promise<void> {
    let query = this.db;
    if (audio) {
      (query as any) = this.db.with('audio', (qb) =>
        qb
          .insertInto('asset_audio')
          .values(audio)
          .onConflict((oc) =>
            oc.column('assetId').doUpdateSet(({ ref }) => ({
              bitrate: ref('excluded.bitrate'),
              index: ref('excluded.index'),
              profile: ref('excluded.profile'),
              codecName: ref('excluded.codecName'),
            })),
          ),
      );
    }

    if (video) {
      (query as any) = query.with('video', (qb) =>
        qb
          .insertInto('asset_video')
          .values(video)
          .onConflict((oc) =>
            oc.column('assetId').doUpdateSet(({ ref }) => ({
              bitrate: ref('excluded.bitrate'),
              frameCount: ref('excluded.frameCount'),
              timeBase: ref('excluded.timeBase'),
              timeBaseNum: ref('excluded.timeBaseNum'),
              index: ref('excluded.index'),
              profile: ref('excluded.profile'),
              level: ref('excluded.level'),
              colorPrimaries: ref('excluded.colorPrimaries'),
              colorTransfer: ref('excluded.colorTransfer'),
              colorMatrix: ref('excluded.colorMatrix'),
              dvProfile: ref('excluded.dvProfile'),
              dvLevel: ref('excluded.dvLevel'),
              dvBlSignalCompatibilityId: ref('excluded.dvBlSignalCompatibilityId'),
              codecName: ref('excluded.codecName'),
              formatName: ref('excluded.formatName'),
              formatLongName: ref('excluded.formatLongName'),
              pixelFormat: ref('excluded.pixelFormat'),
              isFragmented: ref('excluded.isFragmented'),
            })),
          ),
      );
    }

    if (keyframes) {
      (query as any) = query.with('keyframe', (qb) =>
        qb
          .insertInto('asset_keyframe')
          .values(keyframes)
          .onConflict((oc) =>
            oc.column('assetId').doUpdateSet(({ ref }) => ({
              pts: ref('excluded.pts'),
              accDuration: ref('excluded.accDuration'),
              ownDuration: ref('excluded.ownDuration'),
              totalDuration: ref('excluded.totalDuration'),
              packetCount: ref('excluded.packetCount'),
              outputFrames: ref('excluded.outputFrames'),
            })),
          ),
      );
    }

    await query
      .insertInto('asset_exif')
      .values(exif)
      .onConflict((oc) =>
        oc.column('assetId').doUpdateSet((eb) => {
          const updateLocked = <T extends keyof AssetExifTable>(col: T) => eb.ref(`excluded.${col}`);
          const skipLocked = <T extends keyof AssetExifTable>(col: T) =>
            eb
              .case()
              .when(
                eb.or([
                  eb(sql`${col}`, '=', eb.fn.any('asset_exif.lockedProperties')),
                  ...(updateId !== undefined && (lockableProperties as readonly string[]).includes(col)
                    ? [eb('asset_exif.updateId', 'is distinct from', updateId)]
                    : []),
                ]),
              )
              .then(eb.ref(`asset_exif.${col}`))
              .else(eb.ref(`excluded.${col}`))
              .end();
          const ref = lockedPropertiesBehavior === 'skip' ? skipLocked : updateLocked;
          return {
            ...removeUndefinedKeys(
              {
                description: ref('description'),
                exifImageWidth: ref('exifImageWidth'),
                exifImageHeight: ref('exifImageHeight'),
                fileSizeInByte: ref('fileSizeInByte'),
                orientation: ref('orientation'),
                dateTimeOriginal: ref('dateTimeOriginal'),
                modifyDate: ref('modifyDate'),
                timeZone: ref('timeZone'),
                latitude: ref('latitude'),
                longitude: ref('longitude'),
                projectionType: ref('projectionType'),
                city: ref('city'),
                livePhotoCID: ref('livePhotoCID'),
                autoStackId: ref('autoStackId'),
                state: ref('state'),
                country: ref('country'),
                make: ref('make'),
                model: ref('model'),
                lensModel: ref('lensModel'),
                fNumber: ref('fNumber'),
                focalLength: ref('focalLength'),
                iso: ref('iso'),
                exposureTime: ref('exposureTime'),
                profileDescription: ref('profileDescription'),
                colorspace: ref('colorspace'),
                bitsPerSample: ref('bitsPerSample'),
                rating: ref('rating'),
                fps: ref('fps'),
                tags: ref('tags'),
                lockedProperties:
                  lockedPropertiesBehavior === 'append'
                    ? distinctLocked(eb, exif.lockedProperties ?? null)
                    : ref('lockedProperties'),
              },
              exif,
            ),
          };
        }),
      )
      .execute();
  }

  /**
  Bump every row that hangs off these assets and is withheld from sync clients that did not opt in to private
  assets. The updatedAt triggers assign fresh updateIds, so the rows are re-emitted once the asset is public again.
  */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  @Chunked()
  async touchPrivateRelations(ids: string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    const assetIds = ids.map((id) => asUuid(id));
    const touchedAt = new Date();
    await this.db.updateTable('asset_exif').set({ updatedAt: touchedAt }).where('assetId', 'in', assetIds).execute();
    await this.db.updateTable('asset_face').set({ updatedAt: touchedAt }).where('assetId', 'in', assetIds).execute();
    await this.db.updateTable('asset_ocr').set({ updatedAt: touchedAt }).where('assetId', 'in', assetIds).execute();
    await this.db
      .updateTable('asset_metadata')
      .set({ updatedAt: touchedAt })
      .where('assetId', 'in', assetIds)
      .execute();
    await this.db.updateTable('asset_edit').set({ updatedAt: touchedAt }).where('assetId', 'in', assetIds).execute();
    await this.db.updateTable('stack').set({ updatedAt: touchedAt }).where('primaryAssetId', 'in', assetIds).execute();
    // a memory is private as a whole while it holds any private asset, so the memory and all of its links are re-evaluated
    const memoryIds = this.db.selectFrom('memory_asset').select('memoriesId').where('assetId', 'in', assetIds);
    await this.db.updateTable('memory').set({ updatedAt: touchedAt }).where('id', 'in', memoryIds).execute();
    await this.db
      .updateTable('memory_asset')
      .set({ updatedAt: touchedAt })
      .where('memoriesId', 'in', memoryIds)
      .execute();
    // people are private only while all their faces are, so they are re-evaluated whenever one of their assets flips
    await this.db
      .updateTable('person')
      .set({ updatedAt: touchedAt })
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('asset_face')
            .innerJoin('asset', 'asset.id', 'asset_face.assetId')
            .select('asset_face.id')
            .whereRef('asset_face.personGroupId', '=', 'person.personGroupId')
            .whereRef('asset.ownerId', '=', 'person.ownerId')
            .where('asset_face.assetId', 'in', assetIds),
        ),
      )
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID], { model: DummyValue.STRING }] })
  @Chunked()
  async updateAllExif(ids: string[], options: Updateable<AssetExifTable>): Promise<void> {
    if (ids.length === 0) {
      return;
    }

    await this.db
      .updateTable('asset_exif')
      .set((eb) => ({
        ...options,
        lockedProperties: distinctLocked(eb, Object.keys(options) as LockableProperty[]),
      }))
      .where('assetId', 'in', ids)
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID], DummyValue.NUMBER, DummyValue.STRING] })
  @Chunked()
  updateDateTimeOriginal(ids: string[], delta?: number, timeZone?: string) {
    return this.db
      .updateTable('asset_exif')
      .set((eb) => ({
        dateTimeOriginal: sql`"dateTimeOriginal" + ${(delta ?? 0) + ' minute'}::interval`,
        timeZone,
        lockedProperties: distinctLocked(eb, ['dateTimeOriginal', 'timeZone']),
      }))
      .where('assetId', 'in', ids)
      .returning(['assetId', 'dateTimeOriginal', 'timeZone'])
      .execute();
  }

  /**
  @param updateId only unlock while the row still has this `updateId`, a newer edit keeps its lock
  @returns whether the properties were unlocked
  */
  @GenerateSql({ params: [DummyValue.UUID, ['description']] })
  async unlockProperties(assetId: string, properties: LockableProperty[], updateId?: string): Promise<boolean> {
    const result = await this.db
      .updateTable('asset_exif')
      .where('assetId', '=', assetId)
      .$if(updateId !== undefined, (qb) => qb.where('updateId', '=', updateId!))
      .set((eb) => ({
        lockedProperties: sql`nullif(array(select distinct property from unnest(${eb.ref('asset_exif.lockedProperties')}) property where not property = any(${properties})), '{}')`,
      }))
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  }

  async upsertJobStatus(...jobStatus: Insertable<AssetJobStatusTable>[]): Promise<void> {
    if (jobStatus.length === 0) {
      return;
    }

    const values = jobStatus.map((row) => ({ ...row, assetId: asUuid(row.assetId) }));
    await this.db
      .insertInto('asset_job_status')
      .values(values)
      .onConflict((oc) =>
        oc.column('assetId').doUpdateSet((eb) =>
          removeUndefinedKeys(
            {
              duplicatesDetectedAt: eb.ref('excluded.duplicatesDetectedAt'),
              facesRecognizedAt: eb.ref('excluded.facesRecognizedAt'),
              facesRotationCheckedAt: eb.ref('excluded.facesRotationCheckedAt'),
              metadataExtractedAt: eb.ref('excluded.metadataExtractedAt'),
              ocrAt: eb.ref('excluded.ocrAt'),
              autoStackedAt: eb.ref('excluded.autoStackedAt'),
              videoFramesAnalyzedAt: eb.ref('excluded.videoFramesAnalyzedAt'),
              videoFrameFacesDetectedAt: eb.ref('excluded.videoFrameFacesDetectedAt'),
            },
            values[0],
          ),
        ),
      )
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getMetadata(assetId: string) {
    return this.db
      .selectFrom('asset_metadata')
      .select(['key', 'value', 'updatedAt'])
      .where('assetId', '=', assetId)
      .execute();
  }

  upsertMetadata(id: string, items: Array<{ key: string; value: Record<string, unknown> }>) {
    if (items.length === 0) {
      return [];
    }

    return this.db
      .insertInto('asset_metadata')
      .values(items.map((item) => ({ assetId: id, ...item })))
      .onConflict((oc) =>
        oc
          .columns(['assetId', 'key'])
          .doUpdateSet((eb) => ({ key: eb.ref('excluded.key'), value: eb.ref('excluded.value') })),
      )
      .returning(['key', 'value', 'updatedAt'])
      .execute();
  }

  upsertBulkMetadata(items: Insertable<AssetMetadataTable>[]) {
    return this.db
      .insertInto('asset_metadata')
      .values(items)
      .onConflict((oc) =>
        oc
          .columns(['assetId', 'key'])
          .doUpdateSet((eb) => ({ key: eb.ref('excluded.key'), value: eb.ref('excluded.value') })),
      )
      .returning(['assetId', 'key', 'value', 'updatedAt'])
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  getMetadataByKey(assetId: string, key: string) {
    return this.db
      .selectFrom('asset_metadata')
      .select(['key', 'value', 'updatedAt'])
      .where('assetId', '=', assetId)
      .where('key', '=', key)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  async deleteMetadataByKey(id: string, key: string) {
    await this.db.deleteFrom('asset_metadata').where('assetId', '=', id).where('key', '=', key).execute();
  }

  @GenerateSql({ params: [[{ assetId: DummyValue.UUID, key: DummyValue.STRING }]] })
  async deleteBulkMetadata(items: Array<{ assetId: string; key: string }>) {
    if (items.length === 0) {
      return;
    }

    await this.db.transaction().execute(async (tx) => {
      for (const { assetId, key } of items) {
        await tx.deleteFrom('asset_metadata').where('assetId', '=', assetId).where('key', '=', key).execute();
      }
    });
  }

  create(asset: Insertable<AssetTable>) {
    return this.db.insertInto('asset').values(asset).returningAll().executeTakeFirstOrThrow();
  }

  @ChunkedArray({ chunkSize: 4000 })
  async createAll(assets: Insertable<AssetTable>[]) {
    if (assets.length === 0) {
      return [];
    }
    const ids = await this.db
      .insertInto('asset')
      .values(assets)
      .onConflict((oc) =>
        oc.columns(['ownerId', 'libraryId', 'checksum']).where('libraryId', 'is not', null).doNothing(),
      )
      .returning('id')
      .execute();
    return ids.map(({ id }) => id);
  }

  @GenerateSql({ params: [DummyValue.UUID, { year: 2000, day: 1, month: 1 }, { includePrivate: false }] })
  getByDayOfYear(
    ownerIds: string[],
    { year, day, month }: YearMonthDay,
    { includePrivate }: { includePrivate: boolean },
  ) {
    return this.db
      .with('res', (qb) =>
        qb
          .with('today', (qb) =>
            qb
              .selectFrom((eb) =>
                eb
                  .fn('generate_series', [
                    sql`(select date_part('year', min(("localDateTime" at time zone 'UTC')::date))::int from asset)`,
                    sql`${year - 1}`,
                  ])
                  .as('year'),
              )
              .select((eb) => eb.fn('make_date', [sql`year::int`, sql`${month}::int`, sql`${day}::int`]).as('date')),
          )
          .selectFrom('today')
          .innerJoinLateral(
            (qb) =>
              qb
                .selectFrom('asset')
                .select(['asset.id', 'asset.localDateTime'])
                .innerJoin('asset_job_status', 'asset.id', 'asset_job_status.assetId')
                .where(sql`(asset."localDateTime" at time zone 'UTC')::date`, '=', sql`today.date`)
                .where('asset.ownerId', '=', anyUuid(ownerIds))
                .where('asset.visibility', '=', AssetVisibility.Timeline)
                .$if(!includePrivate, (qb) => qb.where('asset.isPrivate', '=', false))
                .where((eb) =>
                  eb.exists((qb) =>
                    qb
                      .selectFrom('asset_file')
                      .whereRef('assetId', '=', 'asset.id')
                      .where('asset_file.type', '=', AssetFileType.Preview),
                  ),
                )
                .where('asset.deletedAt', 'is', null)
                .orderBy(sql`(asset."localDateTime" at time zone 'UTC')::date`, 'desc')
                .limit(20)
                .as('a'),
            (join) => join.onTrue(),
          )
          .selectAll('a'),
      )
      .selectFrom('res')
      .select(sql<number>`date_part('year', ("localDateTime" at time zone 'UTC')::date)::int`.as('year'))
      .select((eb) => eb.fn.jsonAgg(eb.table('res')).as('assets'))
      .groupBy(sql`("localDateTime" at time zone 'UTC')::date`)
      .orderBy(sql`("localDateTime" at time zone 'UTC')::date`, 'desc')
      .execute();
  }

  /**
  Every asset in every stack the given assets belong to (the given assets included), owned
  by the owner, so that a private flag can be applied to whole stacks at a time.
  */
  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID]] })
  @ChunkedArray({ paramIndex: 1 })
  getStackMembers(ownerId: string, ids: string[]) {
    return this.db
      .selectFrom('asset')
      .select(['asset.id', 'asset.isPrivate'])
      .where('asset.ownerId', '=', ownerId)
      .where('asset.stackId', 'in', (eb) =>
        eb
          .selectFrom('asset as target')
          .select('target.stackId')
          .where('target.id', '=', anyUuid(ids))
          .where('target.stackId', 'is not', null),
      )
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  @ChunkedArray()
  getByIds(ids: string[]) {
    return this.db.selectFrom('asset').selectAll('asset').where('asset.id', '=', anyUuid(ids)).execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  @ChunkedArray({ paramIndex: 0 })
  getByIdsWithAllRelationsButStacks(ids: string[], viewingUserId?: string) {
    return this.db
      .selectFrom('asset')
      .selectAll('asset')
      .select(withFacesAndPeople({ viewingUserId }))
      .select(withTags)
      .$call(withExif)
      .where('asset.id', '=', anyUuid(ids))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async deleteAll(ownerId: string): Promise<void> {
    await this.db.deleteFrom('asset').where('ownerId', '=', ownerId).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  getByLibraryIdAndOriginalPath(libraryId: string, originalPath: string) {
    return this.db
      .selectFrom('asset')
      .selectAll('asset')
      .where('libraryId', '=', asUuid(libraryId))
      .where('originalPath', '=', originalPath)
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getLivePhotoCount(motionId: string): Promise<number> {
    const [{ count }] = await this.db
      .selectFrom('asset')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('livePhotoVideoId', '=', asUuid(motionId))
      .execute();
    return count;
  }

  @GenerateSql()
  getFileSamples() {
    return this.db.selectFrom('asset_file').select(['assetId', 'path']).limit(sql.lit(3)).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getForCopy(id: string) {
    return this.db
      .selectFrom('asset')
      .select(['id', 'stackId', 'originalPath', 'isFavorite'])
      .select(withFiles)
      .where('id', '=', asUuid(id))
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, {}, { privateMode: false, userId: DummyValue.UUID }] })
  getById(
    id: string,
    { exifInfo, faces, files, library, owner, smartSearch, stack, tags, edits }: GetByIdsRelations = {},
    scope?: PrivateScope,
  ) {
    return this.db
      .selectFrom('asset')
      .selectAll('asset')
      .where('asset.id', '=', asUuid(id))
      .$if(!!exifInfo, withExif)
      .$if(!!faces, (qb) =>
        qb
          .select(faces?.person ? withFacesAndPeople({ viewingUserId: faces.viewingUserId! }) : withFaces)
          .$narrowType<{ faces: NotNull }>(),
      )
      .$if(!!library, (qb) => qb.select(withLibrary))
      .$if(!!owner, (qb) => qb.select(withOwner))
      .$if(!!smartSearch, withSmartSearch)
      .$if(!!stack, (qb) =>
        qb
          .leftJoin('stack', 'stack.id', 'asset.stackId')
          .$if(!stack!.assets, (qb) =>
            qb.select((eb) => eb.fn.toJson(eb.table('stack')).$castTo<Stack | null>().as('stack')),
          )
          .$if(!!stack!.assets, (qb) =>
            qb
              .leftJoinLateral(
                (eb) =>
                  eb
                    .selectFrom('asset as stacked')
                    .selectAll('stack')
                    .select(
                      sql<
                        ShallowDehydrateObject<Selectable<AssetTable>>[]
                      >`array_agg(to_json(stacked) ORDER BY stacked."fileCreatedAt" ASC)`.as('assets'),
                    )
                    .whereRef('stacked.stackId', '=', 'stack.id')
                    .whereRef('stacked.id', '!=', 'stack.primaryAssetId')
                    .where('stacked.deletedAt', 'is', null)
                    .where('stacked.visibility', '=', AssetVisibility.Timeline)
                    .$if(!!scope && !scope.privateMode, (qb) => qb.where('stacked.isPrivate', '=', false))
                    .$if(!!scope && !isViewUnrestricted(scope.view), (qb) =>
                      qb.where((eb) =>
                        viewAssetPredicate(eb, scope!.view!, {
                          assetIdRef: 'stacked.id',
                          isPrivateRef: 'stacked.isPrivate',
                        }),
                      ),
                    )
                    .groupBy('stack.id')
                    .as('stacked_assets'),
                (join) => join.on('stack.id', 'is not', null),
              )
              .select((eb) => eb.fn.toJson(eb.table('stacked_assets')).as('stack')),
          ),
      )
      .$if(!!files, (qb) => qb.select(withFiles))
      .$if(!!tags, (qb) => qb.select(withTags))
      .$if(!!edits, (qb) => qb.select(withEdits))
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [[DummyValue.UUID], {}] })
  @Chunked()
  async updateAll(ids: string[], options: Updateable<AssetTable>): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.db.updateTable('asset').set(options).where('id', '=', anyUuid(ids)).execute();
  }

  async updateByLibraryId(libraryId: string, options: Updateable<AssetTable>): Promise<void> {
    await this.db.updateTable('asset').set(options).where('libraryId', '=', asUuid(libraryId)).execute();
  }

  async update(asset: Updateable<AssetTable> & { id: string }) {
    const value = omitBy(asset, isUndefined);
    delete value.id;
    if (!isEmpty(value)) {
      return this.db
        .with('asset', (qb) => qb.updateTable('asset').set(asset).where('id', '=', asUuid(asset.id)).returningAll())
        .selectFrom('asset')
        .selectAll('asset')
        .$call(withExif)
        .$call((qb) => qb.select(withFaces))
        .$call((qb) => qb.select(withEdits))
        .executeTakeFirst();
    }

    return this.getById(asset.id, { exifInfo: true, faces: {}, edits: true });
  }

  async remove(asset: { id: string }): Promise<void> {
    await this.db.deleteFrom('asset').where('id', '=', asUuid(asset.id)).execute();
  }

  @GenerateSql({ params: [{ ownerId: DummyValue.UUID, libraryId: DummyValue.UUID, checksum: DummyValue.BUFFER }] })
  getByChecksum({ ownerId, libraryId, checksum }: AssetGetByChecksumOptions) {
    return this.db
      .selectFrom('asset')
      .selectAll('asset')
      .where('ownerId', '=', asUuid(ownerId))
      .where('checksum', '=', checksum)
      .$call((qb) => (libraryId ? qb.where('libraryId', '=', asUuid(libraryId)) : qb.where('libraryId', 'is', null)))
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.BUFFER]] })
  getByChecksums(userId: string, checksums: Buffer[]) {
    return this.db
      .selectFrom('asset')
      .select(['id', 'checksum', 'deletedAt'])
      .where('ownerId', '=', asUuid(userId))
      .where('checksum', 'in', checksums)
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.BUFFER] })
  async getUploadAssetIdByChecksum(ownerId: string, checksum: Buffer): Promise<string | undefined> {
    const asset = await this.db
      .selectFrom('asset')
      .select('id')
      .where('ownerId', '=', asUuid(ownerId))
      .where('checksum', '=', checksum)
      .where('libraryId', 'is', null)
      .limit(1)
      .executeTakeFirst();

    return asset?.id;
  }

  findLivePhotoMatch(options: LivePhotoSearchOptions) {
    const { ownerId, libraryId, otherAssetId, livePhotoCID, type } = options;
    return this.db
      .selectFrom('asset')
      .select(['asset.id', 'asset.ownerId'])
      .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .where('id', '!=', asUuid(otherAssetId))
      .where('ownerId', '=', asUuid(ownerId))
      .$call((qb) => (libraryId ? qb.where('libraryId', '=', asUuid(libraryId)) : qb.where('libraryId', 'is', null)))
      .where('type', '=', type)
      .where('asset_exif.livePhotoCID', '=', livePhotoCID)
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, {}, { privateMode: false, userId: DummyValue.UUID }] })
  getStatistics(
    ownerId: string,
    { visibility, isFavorite, isPrivate, isTrashed }: AssetStatsOptions,
    scope: PrivateScope,
  ): Promise<AssetStats> {
    return this.db
      .selectFrom('asset')
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Audio).as(AssetType.Audio))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Image).as(AssetType.Image))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Video).as(AssetType.Video))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Other).as(AssetType.Other))
      .where('ownerId', '=', asUuid(ownerId))
      .$if(visibility === undefined, withDefaultVisibility)
      .$if(!!visibility, (qb) => qb.where('asset.visibility', '=', visibility!))
      .$if(isFavorite !== undefined, (qb) => qb.where('isFavorite', '=', isFavorite!))
      .$call(withPrivateScope(scope))
      .$if(isPrivate !== undefined, (qb) => qb.where('asset.isPrivate', '=', isPrivate!))
      .$if(!!isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
      .where('deletedAt', isTrashed ? 'is not' : 'is', null)
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({
    params: [
      DummyValue.UUID,
      { from: DummyValue.DATE, to: DummyValue.DATE, type: CalendarHeatmapType.Upload },
      { privateMode: false, userId: DummyValue.UUID },
    ],
  })
  getCalendarHeatmap(ownerId: string, dto: { from: Date; to: Date; type: CalendarHeatmapType }, scope: PrivateScope) {
    const dateColumns: Record<CalendarHeatmapType, { order: AssetOrderBy; column: 'createdAt' | 'localDateTime' }> = {
      [CalendarHeatmapType.Upload]: { order: AssetOrderBy.CreatedAt, column: 'createdAt' },
      [CalendarHeatmapType.Taken]: { order: AssetOrderBy.TakenAt, column: 'localDateTime' },
    } as const;

    const { order, column } = dateColumns[dto.type];

    const date = truncatedDate<Date>(order, 'DAY');

    return this.db
      .selectFrom('asset')
      .select(date.as('date'))
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('ownerId', '=', asUuid(ownerId))
      .where(column, '>=', dto.from)
      .where(column, '<', dto.to)
      .where('deletedAt', 'is', null)
      .$call(withPrivateScope(scope))
      .groupBy(date)
      .orderBy('date', 'asc')
      .execute();
  }

  @GenerateSql({ params: [{}, { user: { id: DummyValue.UUID } }] })
  async getTimeBuckets(options: TimeBucketOptions, auth: AuthDto): Promise<TimeBucketItem[]> {
    const scope = auth.sharedLink ? { privateMode: true, userId: auth.user.id } : toPrivateScope(auth);
    return this.db
      .with('asset', (qb) =>
        qb
          .selectFrom('asset')
          .select(truncatedDate<Date>(options.orderBy).as('timeBucket'))
          .$if(!!options.isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
          .where('asset.deletedAt', options.isTrashed ? 'is not' : 'is', null)
          .$if(!!options.bbox, (qb) => {
            const bbox = options.bbox!;
            const circle = getBoundingCircle(bbox);

            const withBoundingCircle = qb
              .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
              .where(
                sql`earth_box(ll_to_earth_public(${circle.centerLatitude}, ${circle.centerLongitude}), ${circle.radius})`,
                '@>',
                sql`ll_to_earth_public(asset_exif.latitude, asset_exif.longitude)`,
              );

            return withBoundingBox(withBoundingCircle, bbox);
          })
          .$if(options.visibility === undefined, withDefaultVisibility)
          .$if(!!options.visibility, (qb) => qb.where('asset.visibility', '=', options.visibility!))
          .$if(!!options.albumId, withPrivateAlbumScope(scope))
          .$if(!options.albumId, withPrivateScope(scope))
          .$if(options.isPrivate !== undefined, (qb) => qb.where('asset.isPrivate', '=', options.isPrivate!))
          .$if(!!options.albumId, (qb) =>
            qb
              .innerJoin('album_asset', 'asset.id', 'album_asset.assetId')
              .where('album_asset.albumId', '=', asUuid(options.albumId!)),
          )
          .$if(!!options.personId, (qb) => hasPeople(qb, [options.personId!]))
          .$if(!!options.withStacked && isViewUnrestricted(scope.view) && !hasStackMemberFilters(options), (qb) =>
            qb
              .leftJoin('stack', (join) =>
                join.onRef('stack.id', '=', 'asset.stackId').onRef('stack.primaryAssetId', '=', 'asset.id'),
              )
              .where((eb) =>
                eb.or([
                  eb('asset.stackId', 'is', null),
                  eb(eb.table('stack'), 'is not', null),
                  ...(options.withAutoStacked === false ? [isInAutoStack(eb)] : []),
                ]),
              ),
          )
          .$if(!!options.withStacked && (!isViewUnrestricted(scope.view) || hasStackMemberFilters(options)), (qb) =>
            qb.where((eb) =>
              eb.or([
                eb('asset.stackId', 'is', null),
                ...(options.withAutoStacked === false ? [isInAutoStack(eb)] : []),
                isStackRepresentative(eb, scope, options, auth.user.id),
              ]),
            ),
          )
          .$if(!!options.userIds, (qb) =>
            qb.where((eb) => {
              // TODO this should become a shared `hasAccess` style helper once implement sharing in more places
              const isOwner = eb('asset.ownerId', '=', anyUuid(options.userIds!));
              return options.personId ? eb.or([isOwner, inSharedAlbum(auth.user.id, 'asset.id')]) : isOwner;
            }),
          )
          .$if(options.isFavorite !== undefined, (qb) => qb.where('asset.isFavorite', '=', options.isFavorite!))
          .$if(!!options.assetType, (qb) => qb.where('asset.type', '=', options.assetType!))
          .$if(options.isDuplicate !== undefined, (qb) =>
            qb.where('asset.duplicateId', options.isDuplicate ? 'is not' : 'is', null),
          )
          .$if(!!options.tagId, (qb) => withTagId(qb, options.tagId!))
          .$if(!!options.filter, (qb) =>
            qb.where((eb) => assetFilterPredicate(eb, options.filter!, { viewerId: auth.user.id })),
          )
          .$if(options.hasCoordinates !== undefined, (qb) => withCoordinatesFilter(qb, options.hasCoordinates!)),
      )
      .selectFrom('asset')
      .select(sql<string>`("timeBucket" AT TIME ZONE 'UTC')::date::text`.as('timeBucket'))
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .groupBy('timeBucket')
      .orderBy('timeBucket', options.order ?? 'desc')
      .execute() as any as Promise<TimeBucketItem[]>;
  }

  @GenerateSql({
    params: [DummyValue.TIME_BUCKET, { withStacked: true }, { user: { id: DummyValue.UUID } }],
  })
  getTimeBucket(timeBucket: string, options: TimeBucketOptions, auth: AuthDto) {
    const order = options.order ?? 'desc';
    const bucket = timeBucket.replace(/^[+-]/, '');
    const scope = auth.sharedLink ? { privateMode: true, userId: auth.user.id } : toPrivateScope(auth);
    const query = this.db
      .with('cte', (qb) =>
        // a filter can match assets without exif data, the counts of the buckets include them
        (options.filter
          ? (qb.selectFrom('asset').leftJoin('asset_exif', 'asset.id', 'asset_exif.assetId') as never)
          : qb.selectFrom('asset').innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
        )
          .select((eb) => [
            'asset.duration',
            'asset.id',
            'asset.visibility',
            sql`asset."isFavorite" and asset."ownerId" = ${auth.user.id}`.as('isFavorite'),
            'asset.isPrivate',
            sql`asset.type = 'IMAGE'`.as('isImage'),
            sql`asset."deletedAt" is not null`.as('isTrashed'),
            'asset.livePhotoVideoId',
            sql`extract(epoch from (asset."localDateTime" AT TIME ZONE 'UTC' - asset."fileCreatedAt" at time zone 'UTC'))::real / 3600`.as(
              'localOffsetHours',
            ),
            'asset.ownerId',
            'asset.status',
            sql`asset."fileCreatedAt" at time zone 'utc'`.as('fileCreatedAt'),
            sql`asset."createdAt" at time zone 'utc'`.as('createdAt'),
            eb.fn('encode', ['asset.thumbhash', sql.lit('base64')]).as('thumbhash'),
            'asset_exif.projectionType',
            eb.fn
              .coalesce(
                eb
                  .case()
                  .when(sql`asset."height" = 0 or asset."width" = 0`)
                  .then(eb.lit(1))
                  .else(sql`round(asset."width"::numeric / asset."height"::numeric, 3)`)
                  .end(),
                eb.lit(1),
              )
              .as('ratio'),
          ])
          .$if(!isMetadataHidden(auth), (qb) => qb.select(['asset_exif.city', 'asset_exif.country']))
          .$if(!!options.withCoordinates, (qb) => qb.select(['asset_exif.latitude', 'asset_exif.longitude']))
          .where('asset.deletedAt', options.isTrashed ? 'is not' : 'is', null)
          .$if(options.visibility === undefined, withDefaultVisibility)
          .$if(!!options.visibility, (qb) => qb.where('asset.visibility', '=', options.visibility!))
          .$if(!!options.albumId, withPrivateAlbumScope(scope))
          .$if(!options.albumId, withPrivateScope(scope))
          .$if(options.isPrivate !== undefined, (qb) => qb.where('asset.isPrivate', '=', options.isPrivate!))
          .$if(!!options.bbox, (qb) => {
            const bbox = options.bbox!;
            const circle = getBoundingCircle(bbox);

            const withBoundingCircle = qb.where(
              sql`earth_box(ll_to_earth_public(${circle.centerLatitude}, ${circle.centerLongitude}), ${circle.radius})`,
              '@>',
              sql`ll_to_earth_public(asset_exif.latitude, asset_exif.longitude)`,
            );

            return withBoundingBox(withBoundingCircle, bbox);
          })
          .$if(options.orderBy === AssetOrderBy.CreatedAt, (qb) =>
            qb
              .where('asset.createdAt', '>=', sql<Date>`${bucket}::timestamp AT TIME ZONE 'UTC'`)
              .where('asset.createdAt', '<', sql<Date>`(${bucket}::timestamp + interval '1 month') AT TIME ZONE 'UTC'`),
          )
          .$if(options.orderBy !== AssetOrderBy.CreatedAt, (qb) =>
            qb.where(truncatedDate(options.orderBy), '=', bucket),
          )
          .$if(!!options.albumId, (qb) =>
            qb.where((eb) =>
              eb.exists(
                eb
                  .selectFrom('album_asset')
                  .whereRef('album_asset.assetId', '=', 'asset.id')
                  .where('album_asset.albumId', '=', asUuid(options.albumId!)),
              ),
            ),
          )
          .$if(!!options.personId, (qb) => hasPeople(qb, [options.personId!]))
          .$if(!!options.userIds, (qb) =>
            qb.where((eb) => {
              const isOwner = eb('asset.ownerId', '=', anyUuid(options.userIds!));
              return options.personId ? eb.or([isOwner, inSharedAlbum(auth.user.id, 'asset.id')]) : isOwner;
            }),
          )
          .$if(options.isFavorite !== undefined, (qb) => qb.where('asset.isFavorite', '=', options.isFavorite!))
          .$if(options.hasCoordinates !== undefined, (qb) => withCoordinatesFilter(qb, options.hasCoordinates!))
          .$if(!!options.withStacked, (qb) =>
            qb
              .$if(isViewUnrestricted(scope.view) && !hasStackMemberFilters(options), (qb) =>
                qb.where((eb) =>
                  eb.not(
                    eb.exists(
                      eb
                        .selectFrom('stack')
                        .whereRef('stack.id', '=', 'asset.stackId')
                        .whereRef('stack.primaryAssetId', '!=', 'asset.id')
                        .$if(options.withAutoStacked === false, (qb) =>
                          qb.where('stack.source', '=', StackSource.Manual),
                        ),
                    ),
                  ),
                ),
              )
              .$if(!isViewUnrestricted(scope.view) || hasStackMemberFilters(options), (qb) =>
                qb.where((eb) =>
                  eb.or([
                    eb('asset.stackId', 'is', null),
                    ...(options.withAutoStacked === false ? [isInAutoStack(eb)] : []),
                    isStackRepresentative(eb, scope, options, auth.user.id),
                  ]),
                ),
              )
              .leftJoinLateral(
                (eb) =>
                  eb
                    .selectFrom('asset as stacked')
                    .select(sql`array[stacked."stackId"::text, count('stacked')::text]`.as('stack'))
                    .whereRef('stacked.stackId', '=', 'asset.stackId')
                    .where('stacked.deletedAt', 'is', null)
                    .where('stacked.visibility', '=', options.visibility ?? AssetVisibility.Timeline)
                    .$if(!scope.privateMode, (qb) => qb.where('stacked.isPrivate', '=', false))
                    .$if(!isViewUnrestricted(scope.view), (qb) =>
                      qb.where((eb) =>
                        viewAssetPredicate(eb, scope.view!, {
                          assetIdRef: 'stacked.id',
                          isPrivateRef: 'stacked.isPrivate',
                        }),
                      ),
                    )
                    .$if(options.withAutoStacked === false, (qb) => qb.where((eb) => eb.not(isInAutoStack(eb))))
                    .groupBy('stacked.stackId')
                    .as('stacked_assets'),
                (join) => join.onTrue(),
              )
              .select('stack'),
          )
          .$if(!!options.assetType, (qb) => qb.where('asset.type', '=', options.assetType!))
          .$if(options.isDuplicate !== undefined, (qb) =>
            qb.where('asset.duplicateId', options.isDuplicate ? 'is not' : 'is', null),
          )
          .$if(!!options.isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
          .$if(!!options.tagId, (qb) => withTagId(qb, options.tagId!))
          .$if(!!options.filter, (qb) =>
            qb.where((eb) => assetFilterPredicate(eb, options.filter!, { viewerId: auth.user.id })),
          )
          .orderBy(
            options.orderBy === AssetOrderBy.CreatedAt
              ? sql`"createdAt"`
              : sql`(asset."localDateTime" AT TIME ZONE 'UTC')::date`,
            order,
          )
          .orderBy('asset.fileCreatedAt', order)
          .orderBy('asset.originalFileName', order),
      )
      .with('agg', (qb) =>
        qb
          .selectFrom('cte')
          .select((eb) => [
            eb.fn.coalesce(eb.fn('array_agg', ['duration']), sql.lit('{}')).as('duration'),
            eb.fn.coalesce(eb.fn('array_agg', ['id']), sql.lit('{}')).as('id'),
            eb.fn.coalesce(eb.fn('array_agg', ['visibility']), sql.lit('{}')).as('visibility'),
            eb.fn.coalesce(eb.fn('array_agg', ['isFavorite']), sql.lit('{}')).as('isFavorite'),
            eb.fn.coalesce(eb.fn('array_agg', ['isPrivate']), sql.lit('{}')).as('isPrivate'),
            eb.fn.coalesce(eb.fn('array_agg', ['isImage']), sql.lit('{}')).as('isImage'),
            // TODO: isTrashed is redundant as it will always be all true or false depending on the options
            eb.fn.coalesce(eb.fn('array_agg', ['isTrashed']), sql.lit('{}')).as('isTrashed'),
            eb.fn.coalesce(eb.fn('array_agg', ['livePhotoVideoId']), sql.lit('{}')).as('livePhotoVideoId'),
            eb.fn.coalesce(eb.fn('array_agg', ['fileCreatedAt']), sql.lit('{}')).as('fileCreatedAt'),
            eb.fn.coalesce(eb.fn('array_agg', ['localOffsetHours']), sql.lit('{}')).as('localOffsetHours'),
            eb.fn.coalesce(eb.fn('array_agg', ['createdAt']), sql.lit('{}')).as('createdAt'),
            eb.fn.coalesce(eb.fn('array_agg', ['ownerId']), sql.lit('{}')).as('ownerId'),
            eb.fn.coalesce(eb.fn('array_agg', ['projectionType']), sql.lit('{}')).as('projectionType'),
            eb.fn.coalesce(eb.fn('array_agg', ['ratio']), sql.lit('{}')).as('ratio'),
            eb.fn.coalesce(eb.fn('array_agg', ['status']), sql.lit('{}')).as('status'),
            eb.fn.coalesce(eb.fn('array_agg', ['thumbhash']), sql.lit('{}')).as('thumbhash'),
          ])
          .$if(!isMetadataHidden(auth), (qb) =>
            qb.select((eb) => [
              eb.fn.coalesce(eb.fn('array_agg', ['city']), sql.lit('{}')).as('city'),
              eb.fn.coalesce(eb.fn('array_agg', ['country']), sql.lit('{}')).as('country'),
            ]),
          )
          .$if(!!options.withCoordinates, (qb) =>
            qb.select((eb) => [
              eb.fn.coalesce(eb.fn('array_agg', ['latitude']), sql.lit('{}')).as('latitude'),
              eb.fn.coalesce(eb.fn('array_agg', ['longitude']), sql.lit('{}')).as('longitude'),
            ]),
          )
          .$if(!!options.withStacked, (qb) =>
            qb.select((eb) => eb.fn.coalesce(eb.fn('json_agg', ['stack']), sql.lit('[]')).as('stack')),
          ),
      )
      .selectFrom('agg')
      .select(sql<string>`to_json(agg)::text`.as('assets'));

    return query.executeTakeFirstOrThrow();
  }

  /**
  The values the assets of a timeline have for one facet, with the number of assets of each, most used first.
  The assets are the ones the time buckets of the same options hold, where a collapsed stack counts once.
  */
  @GenerateSql(
    ...Object.values(TimelineFacet).map((facet) => ({
      name: facet,
      params: [facet, { withStacked: true, userIds: [DummyValue.UUID] }, { user: { id: DummyValue.UUID } }],
    })),
  )
  async getTimelineFacet(
    facet: TimelineFacet,
    options: TimeBucketOptions,
    auth: AuthDto,
  ): Promise<TimelineFacetItem[]> {
    const scope = toPrivateScope(auth);
    const userId = auth.user.id;
    const assets = this.db
      .selectFrom('asset')
      .where('asset.deletedAt', options.isTrashed ? 'is not' : 'is', null)
      .$if(!!options.isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
      .$if(options.visibility === undefined, withDefaultVisibility)
      .$if(!!options.visibility, (qb) => qb.where('asset.visibility', '=', options.visibility!))
      .$if(!!options.albumId, withPrivateAlbumScope(scope))
      .$if(!options.albumId, withPrivateScope(scope))
      .$if(options.isPrivate !== undefined, (qb) => qb.where('asset.isPrivate', '=', options.isPrivate!))
      .$if(!!options.bbox, (qb) => qb.where((eb) => isInBoundingBox(eb, options.bbox!)))
      .$if(!!options.albumId, (qb) =>
        qb.where((eb) =>
          eb.exists(
            eb
              .selectFrom('album_asset')
              .whereRef('album_asset.assetId', '=', 'asset.id')
              .where('album_asset.albumId', '=', asUuid(options.albumId!)),
          ),
        ),
      )
      .$if(!!options.personId, (qb) => hasPeople(qb, [options.personId!]))
      .$if(!!options.userIds, (qb) =>
        qb.where((eb) => {
          const isOwner = eb('asset.ownerId', '=', anyUuid(options.userIds!));
          return options.personId ? eb.or([isOwner, inSharedAlbum(userId, 'asset.id')]) : isOwner;
        }),
      )
      .$if(options.isFavorite !== undefined, (qb) => qb.where('asset.isFavorite', '=', options.isFavorite!))
      .$if(!!options.assetType, (qb) => qb.where('asset.type', '=', options.assetType!))
      .$if(!!options.tagId, (qb) => withTagId(qb, options.tagId!))
      .$if(options.hasCoordinates !== undefined, (qb) => withCoordinatesFilter(qb, options.hasCoordinates!))
      .$if(!!options.filter, (qb) => qb.where((eb) => assetFilterPredicate(eb, options.filter!, { viewerId: userId })))
      .select((eb) => [
        'asset.id',
        'asset.type',
        sql<boolean>`asset."isFavorite" and asset."ownerId" = ${asUuid(userId)}`.as('isFavorite'),
        // what is one tile of the timeline
        (options.withStacked
          ? eb.fn.coalesce(
              options.withAutoStacked === false
                ? eb.case().when(isInAutoStack(eb)).then(null).else(eb.ref('asset.stackId')).end()
                : eb.ref('asset.stackId'),
              eb.ref('asset.id'),
            )
          : eb.ref('asset.id')
        ).as('tileId'),
      ]);

    const db = this.db.with('timeline', () => assets);
    const count = sql<number>`count(distinct timeline."tileId")::int`;

    switch (facet) {
      case TimelineFacet.Type: {
        return db
          .selectFrom('timeline')
          .select(['timeline.type as value', count.as('count')])
          .groupBy('timeline.type')
          .orderBy('count', 'desc')
          .execute();
      }

      case TimelineFacet.Favorite: {
        return db
          .selectFrom('timeline')
          .select([sql<string>`timeline."isFavorite"::text`.as('value'), count.as('count')])
          .groupBy('timeline.isFavorite')
          .orderBy('count', 'desc')
          .execute();
      }

      case TimelineFacet.Rating: {
        return db
          .selectFrom('timeline')
          .leftJoin('asset_exif', 'asset_exif.assetId', 'timeline.id')
          .select([sql<string | null>`asset_exif.rating::text`.as('value'), count.as('count')])
          .groupBy('asset_exif.rating')
          .orderBy('asset_exif.rating', (ob) => ob.desc().nullsLast())
          .execute();
      }

      case TimelineFacet.Person: {
        return db
          .selectFrom('timeline')
          .innerJoin('asset_face', 'asset_face.assetId', 'timeline.id')
          .innerJoin('person', 'person.personGroupId', 'asset_face.personGroupId')
          .where('asset_face.deletedAt', 'is', null)
          .where('asset_face.isVisible', '=', true)
          .where('person.ownerId', '=', asUuid(userId))
          .where('person.isHidden', '=', false)
          .where('person.name', '!=', '')
          .select(['person.personGroupId as id', 'person.name as value', count.as('count')])
          .groupBy(['person.personGroupId', 'person.name'])
          .orderBy('count', 'desc')
          .orderBy('person.name')
          .limit(MAX_FACET_VALUES)
          .execute();
      }

      case TimelineFacet.Tag: {
        return (
          db
            .selectFrom('timeline')
            .innerJoin('tag_asset', 'tag_asset.assetId', 'timeline.id')
            .innerJoin('tag_closure', 'tag_closure.id_descendant', 'tag_asset.tagId')
            .innerJoin('tag', 'tag.id', 'tag_closure.id_ancestor')
            .where('tag.userId', '=', asUuid(userId))
            // hidden tags and their descendants do not exist while private mode is locked
            .$if(!scope.privateMode, (qb) => qb.where((eb) => eb.not(isTagHidden(eb, 'tag.id'))))
            .select(['tag.id as id', 'tag.value as value', count.as('count')])
            .groupBy(['tag.id', 'tag.value'])
            .orderBy('count', 'desc')
            .orderBy('tag.value')
            .limit(MAX_FACET_VALUES)
            .execute()
        );
      }

      case TimelineFacet.City:
      case TimelineFacet.Camera:
      case TimelineFacet.Lens: {
        const { value, parent } = facetExifColumns[facet];
        return db
          .selectFrom('timeline')
          .innerJoin('asset_exif', 'asset_exif.assetId', 'timeline.id')
          .where(value, 'is not', null)
          .where(value, '!=', '')
          .select([(eb) => eb.ref(value).as('value'), count.as('count')])
          .$if(!!parent, (qb) => qb.select((eb) => eb.ref(parent!).as('parent')).groupBy(parent!))
          .groupBy(value)
          .orderBy('count', 'desc')
          .orderBy(value)
          .limit(MAX_FACET_VALUES)
          .execute();
      }
    }
  }

  @GenerateSql({
    params: [DummyValue.UUID, { minAssetsPerField: 5, maxFields: 12 }, { privateMode: false, userId: DummyValue.UUID }],
  })
  async getAssetIdByCity(
    ownerId: string,
    { minAssetsPerField, maxFields }: AssetExploreFieldOptions,
    scope: PrivateScope,
  ) {
    const items = await this.db
      .with('cities', (qb) =>
        qb
          .selectFrom('asset_exif')
          .select('city')
          .where('city', 'is not', null)
          .groupBy('city')
          .having((eb) => eb.fn('count', [eb.ref('assetId')]), '>=', minAssetsPerField),
      )
      .selectFrom('asset')
      .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .innerJoin('cities', 'asset_exif.city', 'cities.city')
      .distinctOn('asset_exif.city')
      .select(['assetId as data', 'asset_exif.city as value'])
      .$narrowType<{ value: NotNull }>()
      .where('ownerId', '=', asUuid(ownerId))
      .where('visibility', '=', AssetVisibility.Timeline)
      .where('type', '=', AssetType.Image)
      .where('deletedAt', 'is', null)
      .$call(withPrivateScope(scope))
      .limit(maxFields)
      .execute();

    return { fieldName: 'exifInfo.city', items };
  }

  @GenerateSql({ params: [DummyValue.UUID, 12, { privateMode: false, userId: DummyValue.UUID }] })
  async getRecentlyCreatedAssetIds(ownerId: string, maxAssets: number, scope: PrivateScope) {
    const items = await this.db
      .selectFrom('asset')
      .select(['id as data', 'createdAt as value'])
      .where('ownerId', '=', asUuid(ownerId))
      .where('asset.visibility', '=', AssetVisibility.Timeline)
      .where('type', '=', AssetType.Image)
      .where('deletedAt', 'is', null)
      .$call(withPrivateScope(scope))
      .orderBy('value', 'desc')
      .limit(maxAssets)
      .execute();

    return { fieldName: 'createdAt', items };
  }

  async upsertFile(
    file: Pick<
      Insertable<AssetFileTable>,
      'assetId' | 'path' | 'type' | 'isEdited' | 'isProgressive' | 'isTransparent'
    >,
  ): Promise<void> {
    await this.db
      .insertInto('asset_file')
      .values(file)
      .onConflict((oc) =>
        oc.columns(['assetId', 'type', 'isEdited']).doUpdateSet((eb) => ({
          path: eb.ref('excluded.path'),
        })),
      )
      .execute();
  }

  async upsertFiles(
    files: Pick<
      Insertable<AssetFileTable>,
      'assetId' | 'path' | 'type' | 'isEdited' | 'isProgressive' | 'isTransparent'
    >[],
  ): Promise<void> {
    if (files.length === 0) {
      return;
    }

    await this.db
      .insertInto('asset_file')
      .values(files)
      .onConflict((oc) =>
        oc.columns(['assetId', 'type', 'isEdited']).doUpdateSet((eb) => ({
          path: eb.ref('excluded.path'),
          isProgressive: eb.ref('excluded.isProgressive'),
          isTransparent: eb.ref('excluded.isTransparent'),
        })),
      )
      .execute();
  }

  async deleteFile({
    assetId,
    type,
    edited,
  }: {
    assetId: string;
    type: AssetFileType;
    edited?: boolean;
  }): Promise<void> {
    await this.db
      .deleteFrom('asset_file')
      .where('assetId', '=', asUuid(assetId))
      .where('type', '=', type)
      .$if(edited !== undefined, (qb) => qb.where('isEdited', '=', edited!))
      .execute();
  }

  async deleteFiles(files: Pick<Selectable<AssetFileTable>, 'id'>[]): Promise<void> {
    if (files.length === 0) {
      return;
    }

    await this.db
      .deleteFrom('asset_file')
      .where('id', '=', anyUuid(files.map((file) => file.id)))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  getLibraryScanPage(libraryId: string, after: string) {
    return this.db
      .selectFrom('asset')
      .select(['id', 'originalPath', 'isOffline', 'status', 'fileModifiedAt'])
      .where('libraryId', '=', libraryId)
      .where('isExternal', '=', true)
      .where('originalPath', '>', after)
      .orderBy('originalPath')
      .limit(JOBS_LIBRARY_PAGINATION_SIZE)
      .execute();
  }

  async *streamLibraryScan(libraryId: string) {
    let after = '';
    while (true) {
      const page = await this.getLibraryScanPage(libraryId, after);
      const last = page.at(-1);
      if (!last) {
        return;
      }

      yield page;
      after = last.originalPath;
    }
  }

  @GenerateSql({ params: [[DummyValue.UUID], DummyValue.DATE] })
  setOffline(ids: string[], createdBefore: Date): Promise<unknown> {
    return this.db
      .updateTable('asset')
      .set((eb) => ({ isOffline: true, deletedAt: eb.fn.coalesce('deletedAt', eb.val(createdBefore)) }))
      .where('id', '=', anyUuid(ids))
      .where('createdAt', '<', createdBefore)
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  setOnline(ids: string[]): Promise<unknown> {
    return this.db
      .updateTable('asset')
      .set((eb) => ({
        isOffline: false,
        deletedAt: eb.case().when('status', '=', sql.lit(AssetStatus.Trashed)).then(eb.ref('deletedAt')).end(),
      }))
      .where('id', '=', anyUuid(ids))
      .execute();
  }

  private buildGetForOriginal(ids: string[], isEdited: boolean) {
    return this.db
      .selectFrom('asset')
      .select('asset.id')
      .select('originalFileName')
      .where('asset.id', 'in', ids)
      .$if(isEdited, (qb) =>
        qb
          .leftJoin('asset_file', (join) =>
            join
              .onRef('asset.id', '=', 'asset_file.assetId')
              .on('asset_file.isEdited', '=', true)
              .on('asset_file.type', '=', AssetFileType.FullSize),
          )
          .select('asset_file.path as editedPath'),
      )
      .select('originalPath');
  }

  @GenerateSql({ params: [DummyValue.UUID, true] })
  getForOriginal(id: string, isEdited: boolean) {
    return this.buildGetForOriginal([id], isEdited).executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [[DummyValue.UUID], true] })
  getForOriginals(ids: string[], isEdited: boolean) {
    return this.buildGetForOriginal(ids, isEdited).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, AssetFileType.Preview, true] })
  async getForThumbnail(id: string, type: AssetFileType, isEdited: boolean) {
    return this.db
      .selectFrom('asset')
      .where('asset.id', '=', id)
      .leftJoin('asset_file', (join) =>
        join.onRef('asset.id', '=', 'asset_file.assetId').on('asset_file.type', '=', type),
      )
      .select(['asset.originalPath', 'asset.originalFileName', 'asset_file.path as path'])
      .orderBy('asset_file.isEdited', isEdited ? 'desc' : 'asc')
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForVideo(id: string) {
    return this.db
      .selectFrom('asset')
      .select(['asset.originalPath'])
      .select((eb) => withFilePath(eb, AssetFileType.EncodedVideo).as('encodedVideoPath'))
      .where('asset.id', '=', id)
      .where('asset.type', '=', AssetType.Video)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForOcr(id: string) {
    return this.db
      .selectFrom('asset')
      .where('asset.id', '=', id)
      .select(withEdits)
      .innerJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
      .select(['asset_exif.exifImageWidth', 'asset_exif.exifImageHeight', 'asset_exif.orientation'])
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForEdit(id: string) {
    return this.db
      .selectFrom('asset')
      .select(['asset.type', 'asset.livePhotoVideoId', 'asset.originalPath', 'asset.originalFileName'])
      .where('asset.id', '=', id)
      .innerJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
      .select([
        'asset_exif.exifImageWidth',
        'asset_exif.exifImageHeight',
        'asset_exif.orientation',
        'asset_exif.projectionType',
      ])
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForMetadataExtractionTags(id: string) {
    return this.db
      .selectFrom('asset_exif')
      .select('asset_exif.tags')
      .where('asset_exif.assetId', '=', id)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForFaces(id: string) {
    return this.db
      .selectFrom('asset')
      .innerJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
      .select(['asset_exif.exifImageHeight', 'asset_exif.exifImageWidth', 'asset_exif.orientation'])
      .select(withEdits)
      .where('asset.id', '=', id)
      .executeTakeFirstOrThrow();
  }
}
