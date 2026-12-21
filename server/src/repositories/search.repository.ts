import { Injectable } from '@nestjs/common';
import {
  expressionBuilder,
  sql,
  type ExpressionBuilder,
  type Kysely,
  type OrderByDirection,
  type SelectQueryBuilder,
  type Selectable,
  type ShallowDehydrateObject,
} from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { columns, type ViewFilter } from 'src/database.js';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { MapAsset } from 'src/dtos/asset-response.dto.js';
import { DEFAULT_SEARCH_ORDER, SearchFilter, SearchOrder } from 'src/dtos/search.dto.js';
import { AssetOrder, AssetStatus, AssetType, AssetVisibility, SearchOrderField, VectorIndex } from 'src/enum.js';
import { probes } from 'src/repositories/database.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';
import {
  anyUuid,
  asUuid,
  isViewUnrestricted,
  searchAssetBuilder,
  searchAssetBuilderLegacy,
  searchMetadataV3Examples,
  searchRandomV3Examples,
  searchSmartV3Examples,
  searchStatisticsV3Examples,
  viewAssetPredicate,
  withExifInner,
  type PrivateScope,
} from 'src/utils/database.js';
import { paginationHelper, type CursorPaginationOptions } from 'src/utils/pagination.js';
import { MetadataCursor, SmartCursor } from 'src/utils/search-cursor.js';

export interface SearchAssetIdOptions {
  checksum?: Buffer;
  id?: string;
}

export interface SearchUserIdOptions {
  libraryId?: string | null;
  userIds?: string[];
}

export type SearchIdOptions = SearchAssetIdOptions & SearchUserIdOptions;

export interface SearchStatusOptions {
  isEncoded?: boolean;
  isFavorite?: boolean;
  isPrivate?: boolean;
  isMotion?: boolean;
  isOffline?: boolean;
  isNotInAlbum?: boolean;
  /** video length bounds in milliseconds; either one keeps the search to videos */
  minDuration?: number;
  maxDuration?: number;
  type?: AssetType;
  status?: AssetStatus;
  withArchived?: boolean;
  withDeleted?: boolean;
  visibility?: AssetVisibility;
}

export interface SearchOneToOneRelationOptions {
  withExif?: boolean;
  withStacked?: boolean;
}

export interface SearchRelationOptions extends SearchOneToOneRelationOptions {
  withFaces?: boolean;
  withPeople?: boolean;
  /** whose version of the people to select, required when selecting faces or people */
  viewingUserId?: string;
}

export interface SearchDateOptions {
  createdBefore?: Date;
  createdAfter?: Date;
  /** the Google Photos upload time for assets imported from Google Photos, else createdAt */
  uploadedBefore?: Date;
  uploadedAfter?: Date;
  takenBefore?: Date;
  takenAfter?: Date;
  trashedBefore?: Date;
  trashedAfter?: Date;
  updatedBefore?: Date;
  updatedAfter?: Date;
}

export interface SearchPathOptions {
  encodedVideoPath?: string;
  originalFileName?: string;
  originalPath?: string;
  previewPath?: string;
  thumbnailPath?: string;
}

export interface SearchExifOptions {
  city?: string | null;
  country?: string | null;
  lensModel?: string | null;
  make?: string | null;
  model?: string | null;
  state?: string | null;
  description?: string | null;
  rating?: number | null;
}

export interface SearchEmbeddingOptions {
  embedding: string;
  userIds: string[];
}

export interface SearchOcrOptions {
  ocr?: string;
}

export interface SearchTranscriptOptions {
  /** words said in the video */
  transcript?: string;
}

export interface SearchPeopleOptions {
  personIds?: string[];
  /** leaves out the assets that show any of these people */
  excludePersonIds?: string[];
  /** with personIds: true = nobody else in the asset, false = someone else too; faces without a person count as someone else */
  onlyPersonIds?: boolean;
  /** true = at least one visible face, false = none */
  hasPeople?: boolean;
  /** true = a visible face of a person with a name, false = nobody named, faces or not */
  hasNamedFaces?: boolean;
  /** true = a visible face without a person, or whose person has no name and is not hidden */
  hasUnnamedFaces?: boolean;
}

export interface SearchTagOptions {
  tagIds?: string[] | null;
  excludeTagIds?: string[];
}

export interface SearchAlbumOptions {
  albumIds?: string[];
  excludeAlbumIds?: string[];
}

export interface SearchPrivateScopeOptions {
  /** private-mode scope of the requesting session; missing means private mode off */
  privateScope?: PrivateScope;
}

export interface SearchOrderOptions {
  orderDirection?: 'asc' | 'desc';
}

export interface SearchPaginationOptions {
  page: number;
  size: number;
}

type BaseAssetSearchOptions = SearchDateOptions &
  SearchIdOptions &
  SearchExifOptions &
  SearchOrderOptions &
  SearchPathOptions &
  SearchStatusOptions &
  SearchUserIdOptions &
  SearchPeopleOptions &
  SearchTagOptions &
  SearchAlbumOptions &
  SearchOcrOptions &
  SearchTranscriptOptions &
  SearchPrivateScopeOptions;

export type AssetSearchOptions = Omit<BaseAssetSearchOptions, 'visibility'> &
  SearchRelationOptions & { visibility?: AssetVisibility | 'not-locked' };

export type AssetSearchBuilderOptions = Omit<AssetSearchOptions, 'orderDirection'>;

export interface AssetSearchScope {
  userIds: string[];
  lockedOwnerId: string;
  /** whose private assets may be returned: the requesting user while in private mode, otherwise nobody's */
  privateOwnerId: string | null;
  /** whose version of the people to select, required when selecting faces or people */
  viewingUserId?: string;
  /** the view of the requesting session; missing shows everything */
  view?: ViewFilter | null;
}

export interface AssetSearchBuilderV3Options {
  filter?: SearchFilter;
  withExif?: boolean;
  withFaces?: boolean;
  withPeople?: boolean;
  withStacked?: boolean;
  order?: SearchOrder;
}

export type SmartSearchOptions = SearchDateOptions &
  Omit<SearchEmbeddingOptions, 'userIds'> &
  SearchExifOptions &
  SearchOneToOneRelationOptions &
  Omit<SearchStatusOptions, 'visibility'> &
  SearchUserIdOptions &
  SearchPeopleOptions &
  SearchTagOptions &
  SearchAlbumOptions &
  SearchOcrOptions &
  SearchTranscriptOptions &
  SearchPrivateScopeOptions & { visibility?: AssetVisibility | 'not-locked'; viewingUserId?: string };

export type LargeAssetSearchOptions = AssetSearchOptions & { minFileSize?: number };

export interface FaceEmbeddingSearch extends Omit<SearchEmbeddingOptions, 'userIds'> {
  clusterGroupId: string;
  hasPerson?: boolean;
  /** faces of these people are left out */
  excludePersonGroupIds?: string[];
  numResults: number;
  maxDistance: number;
  minBirthDate?: Date | null;
}

export interface FaceSearchResult {
  distance: number;
  id: string;
  assetId: string;
  personGroupId: string | null;
}

export interface AssetDuplicateResult {
  assetId: string;
  duplicateId: string | null;
  distance: number;
}

export interface GetStatesOptions {
  country?: string;
}

export interface GetCitiesOptions extends GetStatesOptions {
  state?: string;
}

export interface GetCameraModelsOptions {
  make?: string;
  lensModel?: string;
}

export interface GetCameraMakesOptions {
  model?: string;
  lensModel?: string;
}

export interface GetCameraLensModelsOptions {
  make?: string;
  model?: string;
}

const searchOrderColumns = {
  [SearchOrderField.FileCreatedAt]: { column: 'asset.fileCreatedAt', exif: false },
  [SearchOrderField.LocalDateTime]: { column: 'asset.localDateTime', exif: false },
  [SearchOrderField.FileSizeInBytes]: { column: 'asset_exif.fileSizeInByte', exif: true },
  [SearchOrderField.Rating]: { column: 'asset_exif.rating', exif: true },
} as const;

/** How many of the best videos of a smart search are re-scored by their frames combined, the same ones on every page */
const COMBINED_FRAMES_CANDIDATES = 100;
/** Softmax temperature over the query similarity of the frames: lower keeps the best frames, higher averages more */
const COMBINED_FRAMES_TEMPERATURE = 0.05;
const COMBINED_FRAMES_CENTROID_TTL = 24 * 60 * 60 * 1000;

/** An asset in the smart search ranking, with the position of the frame it ranked by if any */
type RankedMatch = { asset: MapAsset; distance: number; frameTimestamp?: number };

@Injectable()
export class SearchRepository {
  private imageCentroid?: { vector: string; spread: number; dimension: number; expiresAt: number };
  private imageCentroidRefresh?: Promise<void>;

  constructor(@InjectKysely() private db: Kysely<DB>) {}

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      { page: 1, size: 100 },
      {
        takenAfter: DummyValue.DATE,
        lensModel: DummyValue.STRING,
        withStacked: true,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  async searchMetadata(pagination: SearchPaginationOptions, options: AssetSearchOptions) {
    const orderDirection = (options.orderDirection?.toLowerCase() || 'desc') as OrderByDirection;
    const items = await searchAssetBuilderLegacy(this.db, options)
      .select(columns.searchAsset)
      .orderBy('asset.fileCreatedAt', orderDirection)
      .orderBy('asset.id', orderDirection)
      .limit(pagination.size + 1)
      .offset((pagination.page - 1) * pagination.size)
      .execute();

    return paginationHelper(items, pagination.size);
  }

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      {
        takenAfter: DummyValue.DATE,
        lensModel: DummyValue.STRING,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  searchStatistics(options: AssetSearchOptions) {
    return searchAssetBuilderLegacy(this.db, options)
      .select((qb) => qb.fn.countAll<number>().as('total'))
      .executeTakeFirstOrThrow();
  }

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      100,
      {
        takenAfter: DummyValue.DATE,
        lensModel: DummyValue.STRING,
        withStacked: true,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  async searchRandom(size: number, options: AssetSearchOptions) {
    return searchAssetBuilderLegacy(this.db, options)
      .select(columns.searchAsset)
      .orderBy(sql`random()`)
      .limit(size)
      .execute();
  }

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      100,
      {
        takenAfter: DummyValue.DATE,
        lensModel: DummyValue.STRING,
        withStacked: true,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  searchLargeAssets(size: number, options: LargeAssetSearchOptions) {
    const orderDirection = (options.orderDirection?.toLowerCase() || 'desc') as OrderByDirection;
    return searchAssetBuilderLegacy(this.db, options)
      .select(columns.searchAsset)
      .$call(withExifInner)
      .$if(options.visibility !== AssetVisibility.Hidden, (qb) =>
        qb.where('asset.visibility', '!=', sql.lit(AssetVisibility.Hidden)),
      )
      .where('asset_exif.fileSizeInByte', '>', options.minFileSize || 0)
      .orderBy('asset_exif.fileSizeInByte', orderDirection)
      .limit(size)
      .execute();
  }

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      { page: 1, size: 200 },
      {
        takenAfter: DummyValue.DATE,
        embedding: DummyValue.VECTOR,
        lensModel: DummyValue.STRING,
        withStacked: true,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  searchSmart(pagination: SearchPaginationOptions, options: SmartSearchOptions) {
    return this.db.transaction().execute(async (trx) => {
      const skip = (pagination.page - 1) * pagination.size;
      const { items, frameTimestamps } = await this.searchSmartWithFrames(
        () => searchAssetBuilderLegacy(trx, options),
        trx,
        { embedding: options.embedding, limit: skip + pagination.size + 1 },
      );
      return {
        ...paginationHelper(
          items.slice(skip).map(({ distance: _, ...asset }) => asset),
          pagination.size,
        ),
        frameTimestamps,
      };
    });
  }

  /**
  Ranks assets by their best match: the thumbnail embedding or, for analyzed videos, the closest sampled frame, while
  the best videos of the whole search rank by their frames combined (`getCombinedFrameMatches`). The result is the
  exact top `limit` of that ranking, each row with its distance in it; every video that ranked by a frame also gets the
  position of that frame. With `after` (the distance of the last row of the previous page) only assets ranked farther
  are listed. The re-scored videos are the same on every page and rank by their combined distance only, so an asset
  is listed on exactly one page, in the same order as on one long page.
  */
  private async searchSmartWithFrames(
    // both search builders fit here, their result types only differ in joined tables
    getBuilder: () => SelectQueryBuilder<any, any, any>,
    trx: Kysely<DB>,
    { embedding, limit, after }: { embedding: string; limit: number; after?: number },
  ): Promise<{ items: (MapAsset & { distance: number })[]; frameTimestamps: Map<string, number> }> {
    const combined = await this.getCombinedFrameMatches(getBuilder, trx, embedding);
    // enough rows to fill the page once the re-scored videos are taken out of them
    const matches = await this.rankByBestMatch(getBuilder, trx, { embedding, limit: limit + combined.size, after });
    const ranked = matches.filter(({ asset }) => !combined.has(asset.id));
    for (const match of combined.values()) {
      if (after === undefined || match.distance > after) {
        ranked.push(match);
      }
    }

    const top = ranked
      .toSorted((a, b) => a.distance - b.distance || a.asset.id.localeCompare(b.asset.id))
      .slice(0, limit);
    return {
      items: top.map(({ asset, distance }) => ({ ...asset, distance })),
      frameTimestamps: new Map(
        top.flatMap(({ asset, frameTimestamp }) => (frameTimestamp === undefined ? [] : [[asset.id, frameTimestamp]])),
      ),
    };
  }

  /**
  The exact top `limit` by best match: the thumbnail embedding or, for analyzed videos, the closest sampled frame. Both
  lookups use their vector index with the same filters, then the lists are merged so every asset appears once. With
  `after` only assets whose best match is farther are ranked, so an asset shown on an earlier page through one of its
  matches does not come back through another.
  */
  private async rankByBestMatch(
    getBuilder: () => SelectQueryBuilder<any, any, any>,
    trx: Kysely<DB>,
    { embedding, limit, after }: { embedding: string; limit: number; after?: number },
  ): Promise<RankedMatch[]> {
    const thumbnailDistance = sql<number>`smart_search.embedding <=> ${embedding}`;
    const frameDistance = sql<number>`smart_search_frame.embedding <=> ${embedding}`;
    const isAfter = after !== undefined;
    // the asset already had a match at or before the cursor, so it was listed on an earlier page
    const notListedThroughThumbnail = (eb: ExpressionBuilder<any, any>) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('smart_search as listed')
            .whereRef('listed.assetId', '=', 'asset.id')
            .where(sql<number>`listed.embedding <=> ${embedding}`, '<=', after!),
        ),
      );
    const notListedThroughFrame = (eb: ExpressionBuilder<any, any>) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('smart_search_frame as listed_frame')
            .whereRef('listed_frame.assetId', '=', 'asset.id')
            .where(sql<number>`listed_frame.embedding <=> ${embedding}`, '<=', after!),
        ),
      );

    await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Clip])}`.execute(trx);
    const thumbnailMatches = await getBuilder()
      .innerJoin('smart_search', 'asset.id', 'smart_search.assetId')
      .select(columns.searchAsset)
      .select(thumbnailDistance.as('distance'))
      .$if(isAfter, (qb) => qb.where(thumbnailDistance, '>', after!).where(notListedThroughFrame))
      // no id tie-break: a secondary sort key keeps the query from using the vector index
      .orderBy(thumbnailDistance)
      .limit(limit)
      .$castTo<MapAsset & { distance: number }>()
      .execute();

    await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.ClipFrame])}`.execute(trx);
    // the closest frame of each video
    const bestFrames = new Map<string, { distance: number; frameTimestamp: number }>();
    // several frames of one video can match, so fetch more rows until enough distinct assets are found
    for (let frameLimit = limit * 4, attempt = 0; attempt < 4; frameLimit *= 4, attempt++) {
      const frameMatches = await getBuilder()
        .innerJoin('smart_search_frame', 'asset.id', 'smart_search_frame.assetId')
        .select(['asset.id', 'smart_search_frame.frameTimestamp', frameDistance.as('distance')])
        .$if(isAfter, (qb) =>
          qb.where(frameDistance, '>', after!).where(notListedThroughThumbnail).where(notListedThroughFrame),
        )
        .orderBy(frameDistance)
        .limit(frameLimit)
        .$castTo<{ id: string; frameTimestamp: number; distance: number }>()
        .execute();

      bestFrames.clear();
      for (const { id, distance, frameTimestamp } of frameMatches) {
        // the index returns rows in nearly exact order, so the first row of a video is not always its closest frame
        if (distance < (bestFrames.get(id)?.distance ?? Infinity)) {
          bestFrames.set(id, { distance, frameTimestamp });
        }
      }

      if (frameMatches.length < frameLimit || bestFrames.size >= limit) {
        break;
      }
    }

    if (bestFrames.size === 0) {
      return thumbnailMatches.map(({ distance, ...asset }) => ({ asset, distance }));
    }

    // a video ranks by its frame only when that frame is closer than its thumbnail
    const ranked: RankedMatch[] = thumbnailMatches.map(({ distance, ...asset }) => {
      const frame = bestFrames.get(asset.id);
      return frame && frame.distance < distance ? { asset, ...frame } : { asset, distance };
    });

    const thumbnailIds = new Set(thumbnailMatches.map(({ id }) => id));
    const frameOnlyIds = bestFrames
      .keys()
      .filter((id) => !thumbnailIds.has(id))
      .toArray();
    if (frameOnlyIds.length > 0) {
      const frameOnlyAssets = await getBuilder()
        .select(columns.searchAsset)
        .where('asset.id', '=', anyUuid(frameOnlyIds))
        .$castTo<MapAsset>()
        .execute();
      for (const asset of frameOnlyAssets) {
        ranked.push({ asset, ...bestFrames.get(asset.id)! });
      }
    }

    return ranked.toSorted((a, b) => a.distance - b.distance || a.asset.id.localeCompare(b.asset.id)).slice(0, limit);
  }

  /**
  The best videos of the whole search (the same ones for every page), re-scored by their frames combined, so a video
  that shows different parts of the query in different frames ranks by all of them together. Each frame is weighted by
  how well it matches the query, and the weighted average is taken after removing what every image of the library has
  in common (otherwise the average drifts toward a generic image). Computed at search time from the stored frames. On
  a labeled two-things test this raised precision from 39.9 to 51.2 without changing single-thing searches. Returns the
  videos whose combined distance beats their best single match, with the position of their most weighted frame.
  */
  private async getCombinedFrameMatches(
    getBuilder: () => SelectQueryBuilder<any, any, any>,
    trx: Kysely<DB>,
    embedding: string,
  ): Promise<Map<string, RankedMatch>> {
    const matches = new Map<string, RankedMatch>();
    const centroid = this.getImageCentroid(embedding);
    if (!centroid) {
      return matches;
    }

    const candidates = await this.rankByBestMatch(() => getBuilder().where('asset.type', '=', AssetType.Video), trx, {
      embedding,
      limit: COMBINED_FRAMES_CANDIDATES,
    });
    if (candidates.length === 0) {
      return matches;
    }

    const ids = candidates.map(({ asset }) => asset.id);
    const { rows } = await sql<{ assetId: string; frameTimestamp: number | null; distance: number }>`
      with "member" as (
        select "assetId", "frameTimestamp", "embedding"::vector as "embedding" from "smart_search_frame" where "assetId" = any(${ids}::uuid[])
        union all
        select "assetId", null::integer, "embedding"::vector from "smart_search" where "assetId" = any(${ids}::uuid[])
      ),
      "scored" as (
        select
          "assetId",
          "frameTimestamp",
          "embedding",
          1 - ("embedding" <=> ${embedding}) as "similarity",
          count(*) over (partition by "assetId") as "members"
        from "member"
      ),
      "weighted" as (
        select
          "assetId",
          "frameTimestamp",
          "embedding",
          exp(("similarity" - max("similarity") over (partition by "assetId")) / ${sql.lit(COMBINED_FRAMES_TEMPERATURE)}) as "weight"
        from "scored"
        where "members" >= 2
      )
      select
        "assetId",
        (array_agg("frameTimestamp" order by "weight" desc) filter (where "frameTimestamp" is not null))[1] as "frameTimestamp",
        (
          ${centroid.vector}::vector
          + l2_normalize(sum(("embedding" - ${centroid.vector}::vector) * array_fill("weight"::real, array[vector_dims("embedding")])::vector))
          * array_fill(${centroid.spread}::real, array[vector_dims(${embedding}::vector)])::vector
        ) <=> ${embedding} as "distance"
      from "weighted"
      group by "assetId"
    `.execute(trx);

    const combined = new Map(rows.map((row) => [row.assetId, row]));
    for (const { asset, distance } of candidates) {
      const match = combined.get(asset.id);
      if (match && match.distance < distance) {
        matches.set(asset.id, { asset, distance: match.distance, frameTimestamp: match.frameTimestamp ?? undefined });
      }
    }
    return matches;
  }

  /**
  The average image embedding of the library and the typical distance of an image from it. Computing them reads every
  thumbnail embedding, so it runs in the background once a day while searches use the last result; until the first one
  is done, or after a switch to a CLIP model of another dimension, searches rank without combined frames.
  */
  private getImageCentroid(embedding: string) {
    const dimension = (JSON.parse(embedding) as number[]).length;
    const centroid = this.imageCentroid?.dimension === dimension ? this.imageCentroid : undefined;
    if ((!centroid || centroid.expiresAt <= Date.now()) && !this.imageCentroidRefresh) {
      this.imageCentroidRefresh = this.refreshImageCentroid().finally(() => (this.imageCentroidRefresh = undefined));
    }
    return centroid;
  }

  private async refreshImageCentroid() {
    try {
      const { rows } = await sql<{ vector: string | null; dimension: number | null }>`
        select avg("embedding")::text as "vector", vector_dims(avg("embedding")) as "dimension" from "smart_search"
      `.execute(this.db);
      const { vector, dimension } = rows[0] ?? {};
      if (!vector || !dimension) {
        return;
      }

      const { rows: spreadRows } = await sql<{ spread: number | null }>`
        select percentile_cont(0.5) within group (order by "embedding" <-> ${vector}::vector) as "spread"
        from "smart_search"
      `.execute(this.db);
      const spread = spreadRows[0]?.spread;
      if (spread) {
        this.imageCentroid = { vector, spread, dimension, expiresAt: Date.now() + COMBINED_FRAMES_CENTROID_TTL };
      }
    } catch {
      // searches keep ranking without combined frames until the next attempt
    }
  }

  @GenerateSql({
    params: [DummyValue.UUID],
  })
  async getEmbedding(assetId: string) {
    return this.db.selectFrom('smart_search').selectAll().where('assetId', '=', assetId).executeTakeFirst();
  }

  @GenerateSql({
    params: [
      {
        userIds: [DummyValue.UUID],
        embedding: DummyValue.VECTOR,
        numResults: 10,
        maxDistance: 0.6,
      },
    ],
  })
  searchFaces({
    clusterGroupId,
    embedding,
    numResults,
    maxDistance,
    hasPerson,
    excludePersonGroupIds,
    minBirthDate,
  }: FaceEmbeddingSearch) {
    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Face])}`.execute(trx);
      return await trx
        .with('cte', (qb) =>
          qb
            .selectFrom('asset_face')
            .innerJoin('asset', 'asset.id', 'asset_face.assetId')
            .innerJoin('face_search', 'face_search.faceId', 'asset_face.id')
            .select([
              'asset_face.id',
              'asset_face.assetId',
              'asset_face.personGroupId',
              sql<number>`face_search.embedding <=> ${embedding}`.as('distance'),
            ])
            .where('asset.ownerId', 'in', (eb) =>
              eb.selectFrom('user').select('user.id').where('user.clusterGroupId', '=', clusterGroupId),
            )
            .where('asset.deletedAt', 'is', null)
            .$if(!!hasPerson, (qb) => qb.where('asset_face.personGroupId', 'is not', null))
            .$if(!!excludePersonGroupIds?.length, (qb) =>
              qb.where((eb) =>
                eb.or([
                  eb('asset_face.personGroupId', 'is', null),
                  eb.not(eb('asset_face.personGroupId', '=', anyUuid(excludePersonGroupIds!))),
                ]),
              ),
            )
            .$if(!!minBirthDate, (qb) =>
              qb.where((eb) =>
                eb.not(
                  eb.exists(
                    eb
                      .selectFrom('person')
                      .select('person.personGroupId')
                      .whereRef('person.personGroupId', '=', 'asset_face.personGroupId')
                      .where('person.birthDate', '>', minBirthDate!),
                  ),
                ),
              ),
            )
            .orderBy('distance')
            .limit(numResults),
        )
        .selectFrom('cte')
        .selectAll()
        .where('cte.distance', '<=', maxDistance)
        .execute();
    });
  }

  @GenerateSql({ params: [DummyValue.STRING] })
  searchPlaces(placeName: string) {
    return this.db
      .selectFrom('geodata_places')
      .selectAll()
      .where(
        () =>
          // kysely doesn't support trigram %>> or <->>> operators
          sql`
            f_unaccent(name) %>> f_unaccent(${placeName}) or
            f_unaccent("admin2Name") %>> f_unaccent(${placeName}) or
            f_unaccent("admin1Name") %>> f_unaccent(${placeName}) or
            f_unaccent("alternateNames") %>> f_unaccent(${placeName})
          `,
      )
      .orderBy(
        sql`
          coalesce(f_unaccent(name) <->>> f_unaccent(${placeName}), 0.1) +
          coalesce(f_unaccent("admin2Name") <->>> f_unaccent(${placeName}), 0.1) +
          coalesce(f_unaccent("admin1Name") <->>> f_unaccent(${placeName}), 0.1) +
          coalesce(f_unaccent("alternateNames") <->>> f_unaccent(${placeName}), 0.1)
        `,
      )
      .limit(20)
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID], { privateMode: false, userId: DummyValue.UUID }] })
  getAssetsByCity(userIds: string[], scope: PrivateScope) {
    return this.db
      .withRecursive('cte', (qb) => {
        const base = qb
          .selectFrom('asset_exif')
          .select(['city', 'assetId'])
          .innerJoin('asset', 'asset.id', 'asset_exif.assetId')
          .where('asset.ownerId', '=', anyUuid(userIds))
          .where('asset.visibility', '=', AssetVisibility.Timeline)
          .where('asset.type', '=', AssetType.Image)
          .where('asset.deletedAt', 'is', null)
          .where((eb) =>
            scope.privateMode
              ? eb.or([eb('asset.isPrivate', '=', false), eb('asset.ownerId', '=', scope.userId)])
              : eb('asset.isPrivate', '=', false),
          )
          .$if(!isViewUnrestricted(scope.view), (qb) => qb.where((eb) => viewAssetPredicate(eb, scope.view!)))
          .orderBy('city')
          .limit(1);

        const recursive = qb
          .selectFrom('cte')
          .select(['l.city', 'l.assetId'])
          .innerJoinLateral(
            (qb) =>
              qb
                .selectFrom('asset_exif')
                .select(['city', 'assetId'])
                .innerJoin('asset', 'asset.id', 'asset_exif.assetId')
                .where('asset.ownerId', '=', anyUuid(userIds))
                .where('asset.visibility', '=', AssetVisibility.Timeline)
                .where('asset.type', '=', AssetType.Image)
                .where('asset.deletedAt', 'is', null)
                .where((eb) =>
                  scope.privateMode
                    ? eb.or([eb('asset.isPrivate', '=', false), eb('asset.ownerId', '=', scope.userId)])
                    : eb('asset.isPrivate', '=', false),
                )
                .$if(!isViewUnrestricted(scope.view), (qb) => qb.where((eb) => viewAssetPredicate(eb, scope.view!)))
                .whereRef('asset_exif.city', '>', 'cte.city')
                .orderBy('city')
                .limit(1)
                .as('l'),
            (join) => join.onTrue(),
          );

        return sql<{ city: string; assetId: string }>`(${base} union all ${recursive})`;
      })
      .selectFrom('asset')
      .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .innerJoin('cte', 'asset.id', 'cte.assetId')
      .select(columns.searchAsset)
      .select((eb) =>
        eb
          .fn('to_jsonb', [eb.table('asset_exif')])
          .$castTo<ShallowDehydrateObject<Selectable<AssetExifTable>>>()
          .as('exifInfo'),
      )
      .orderBy('asset_exif.city')
      .execute();
  }

  async replaceFrames(assetId: string, frames: { frameTimestamp: number; embedding: string }[]): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('smart_search_frame').where('assetId', '=', assetId).execute();
      if (frames.length > 0) {
        await trx
          .insertInto('smart_search_frame')
          .values(frames.map(({ frameTimestamp, embedding }) => ({ assetId, frameTimestamp, embedding })))
          .execute();
      }
    });
  }

  @GenerateSql({ params: [DummyValue.VECTOR, [DummyValue.UUID]] })
  async getMinFaceDistance(embedding: string, personGroupIds: string[]): Promise<number | null> {
    if (personGroupIds.length === 0) {
      return null;
    }

    const result = await this.db
      .selectFrom('asset_face')
      .innerJoin('face_search', 'face_search.faceId', 'asset_face.id')
      .select(sql<number | null>`min(face_search.embedding <=> ${embedding})`.as('distance'))
      .where('asset_face.personGroupId', '=', anyUuid(personGroupIds))
      .where('asset_face.deletedAt', 'is', null)
      .executeTakeFirst();

    return result?.distance ?? null;
  }

  async upsert(assetId: string, embedding: string): Promise<void> {
    await this.db
      .insertInto('smart_search')
      .values({ assetId, embedding })
      .onConflict((oc) => oc.column('assetId').doUpdateSet((eb) => ({ embedding: eb.ref('excluded.embedding') })))
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID], { privateMode: false, userId: DummyValue.UUID }] })
  async getCountries(userIds: string[], scope: PrivateScope): Promise<string[]> {
    const res = await this.getExifField('country', userIds, scope).execute();
    return res.map((row) => row.country!);
  }

  @GenerateSql({
    params: [[DummyValue.UUID], { country: DummyValue.STRING }, { privateMode: false, userId: DummyValue.UUID }],
  })
  async getStates(userIds: string[], { country }: GetStatesOptions, scope: PrivateScope): Promise<string[]> {
    const res = await this.getExifField('state', userIds, scope)
      .$if(!!country, (qb) => qb.where('country', '=', country!))
      .execute();

    return res.map((row) => row.state!);
  }

  @GenerateSql({
    params: [
      [DummyValue.UUID],
      { country: DummyValue.STRING, state: DummyValue.STRING },
      { privateMode: false, userId: DummyValue.UUID },
    ],
  })
  async getCities(userIds: string[], { country, state }: GetCitiesOptions, scope: PrivateScope): Promise<string[]> {
    const res = await this.getExifField('city', userIds, scope)
      .$if(!!country, (qb) => qb.where('country', '=', country!))
      .$if(!!state, (qb) => qb.where('state', '=', state!))
      .execute();

    return res.map((row) => row.city!);
  }

  @GenerateSql({
    params: [
      [DummyValue.UUID],
      { model: DummyValue.STRING, lensModel: DummyValue.STRING },
      { privateMode: false, userId: DummyValue.UUID },
    ],
  })
  async getCameraMakes(
    userIds: string[],
    { model, lensModel }: GetCameraMakesOptions,
    scope: PrivateScope,
  ): Promise<string[]> {
    const res = await this.getExifField('make', userIds, scope)
      .$if(!!model, (qb) => qb.where('model', '=', model!))
      .$if(!!lensModel, (qb) => qb.where('lensModel', '=', lensModel!))
      .execute();

    return res.map((row) => row.make!);
  }

  @GenerateSql({
    params: [
      [DummyValue.UUID],
      { make: DummyValue.STRING, lensModel: DummyValue.STRING },
      { privateMode: false, userId: DummyValue.UUID },
    ],
  })
  async getCameraModels(
    userIds: string[],
    { make, lensModel }: GetCameraModelsOptions,
    scope: PrivateScope,
  ): Promise<string[]> {
    const res = await this.getExifField('model', userIds, scope)
      .$if(!!make, (qb) => qb.where('make', '=', make!))
      .$if(!!lensModel, (qb) => qb.where('lensModel', '=', lensModel!))
      .execute();

    return res.map((row) => row.model!);
  }

  @GenerateSql({
    params: [
      [DummyValue.UUID],
      { make: DummyValue.STRING, model: DummyValue.STRING },
      { privateMode: false, userId: DummyValue.UUID },
    ],
  })
  async getCameraLensModels(
    userIds: string[],
    { make, model }: GetCameraLensModelsOptions,
    scope: PrivateScope,
  ): Promise<string[]> {
    const res = await this.getExifField('lensModel', userIds, scope)
      .$if(!!make, (qb) => qb.where('make', '=', make!))
      .$if(!!model, (qb) => qb.where('model', '=', model!))
      .execute();

    return res.map((row) => row.lensModel!);
  }

  // TODO(v4): drop the V3 suffix once the legacy methods are removed
  @GenerateSql(...searchMetadataV3Examples)
  async searchMetadataV3(
    pagination: CursorPaginationOptions<MetadataCursor>,
    options: AssetSearchBuilderV3Options,
    scope: AssetSearchScope,
  ) {
    const { cursor } = pagination;
    const { field, direction } = options.order ?? DEFAULT_SEARCH_ORDER;
    const { column, exif } = searchOrderColumns[field];
    const op = direction === AssetOrder.Asc ? '>' : '<';
    const eb = expressionBuilder<DB, 'asset' | 'asset_exif'>();
    const items = await searchAssetBuilder(this.db, options, scope)
      .select(columns.searchAsset)
      .$if(exif, (qb) => qb.leftJoin('asset_exif', 'asset.id', 'asset_exif.assetId').select(column))
      .$if(!!cursor, (qb) => {
        const { value, id } = cursor!;
        if (value === null) {
          return qb.where(eb.and([eb(column, 'is', null), eb('asset.id', op, asUuid(id))]));
        }

        const after = eb(eb.refTuple(column, 'asset.id'), op, eb.tuple(value, asUuid(id)));
        return qb.where(exif ? eb.or([after, eb(column, 'is', null)]) : after);
      })
      .orderBy(eb.ref(column), (ob) => {
        const ordered = direction === AssetOrder.Asc ? ob.asc() : ob.desc();
        // nulls last: assets without an asset_exif row would otherwise lead descending results
        return exif ? ordered.nullsLast() : ordered;
      })
      // id tie-break for deterministic pagination
      .orderBy('asset.id', direction)
      .limit(pagination.take + 1)
      .execute();
    return paginationHelper(items, pagination.take);
  }

  // TODO(v4): drop the V3 suffix once the legacy methods are removed
  @GenerateSql(...searchRandomV3Examples)
  searchRandomV3(
    size: number,
    options: Omit<AssetSearchBuilderV3Options, 'order'>,
    scope: AssetSearchScope,
  ): Promise<MapAsset[]> {
    return searchAssetBuilder(this.db, options, scope)
      .select(columns.searchAsset)
      .orderBy(sql`random()`)
      .limit(size)
      .execute();
  }

  // TODO(v4): drop the V3 suffix once the legacy methods are removed
  @GenerateSql(...searchSmartV3Examples)
  searchSmartV3(
    pagination: CursorPaginationOptions<SmartCursor>,
    options: Omit<AssetSearchBuilderV3Options, 'order'> & { embedding: string },
    scope: AssetSearchScope,
  ) {
    const { cursor } = pagination;
    return this.db.transaction().execute(async (trx) => {
      const { items, frameTimestamps } = await this.searchSmartWithFrames(
        () => searchAssetBuilder(trx, options, scope),
        trx,
        { embedding: options.embedding, limit: pagination.take + 1, after: cursor?.distance },
      );
      return { ...paginationHelper(items, pagination.take), frameTimestamps };
    });
  }

  // TODO(v4): drop the V3 suffix once the legacy methods are removed
  @GenerateSql(...searchStatisticsV3Examples)
  searchStatisticsV3(options: AssetSearchBuilderV3Options, scope: AssetSearchScope) {
    return searchAssetBuilder(this.db, options, scope)
      .select((qb) => qb.fn.countAll<number>().as('total'))
      .executeTakeFirstOrThrow();
  }

  private getExifField(
    field: 'city' | 'state' | 'country' | 'make' | 'model' | 'lensModel',
    userIds: string[],
    scope: PrivateScope,
  ) {
    return this.db
      .selectFrom('asset_exif')
      .select(field)
      .distinctOn(field)
      .innerJoin('asset', 'asset.id', 'asset_exif.assetId')
      .where('ownerId', '=', anyUuid(userIds))
      .where('visibility', '=', AssetVisibility.Timeline)
      .where('deletedAt', 'is', null)
      .where((eb) =>
        scope.privateMode
          ? eb.or([eb('asset.isPrivate', '=', false), eb('asset.ownerId', '=', scope.userId)])
          : eb('asset.isPrivate', '=', false),
      )
      .$if(!isViewUnrestricted(scope.view), (qb) => qb.where((eb) => viewAssetPredicate(eb, scope.view!)))
      .where(field, 'is not', null)
      .where(field, '!=', '');
  }
}
