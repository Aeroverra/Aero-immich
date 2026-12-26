import { Injectable } from '@nestjs/common';
import { sql, type ExpressionBuilder, type Kysely, type SelectQueryBuilder, type Transaction } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { ChunkedArray, DummyValue, GenerateSql } from 'src/decorators.js';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { isStackRepresentative } from 'src/repositories/asset.repository.js';
import type { DB } from 'src/schema/index.js';
import {
  anyUuid,
  asUuid,
  dummyViewFilter,
  truncatedDate,
  withDefaultVisibility,
  withPrivateScope,
  type PrivateScope,
} from 'src/utils/database.js';
import type { ReviewThresholds } from 'src/utils/review.js';

const dummyScope: PrivateScope = { privateMode: false, userId: DummyValue.UUID, view: dummyViewFilter };
const dummyThresholds: ReviewThresholds = { sharpness: 60, brightness: 0.09 };

const isReviewed = (eb: ExpressionBuilder<DB, 'asset'>) =>
  eb.exists(eb.selectFrom('asset_review').whereRef('asset_review.assetId', '=', 'asset.id'));

/** a stack is reviewed as one item, like the timeline shows it */
const isShownOnce = (eb: ExpressionBuilder<DB, 'asset'>, scope: PrivateScope) =>
  eb.or([eb('asset.stackId', 'is', null), isStackRepresentative(eb, scope)]);

const isInMonth = (eb: ExpressionBuilder<DB, 'asset'>, month: string) =>
  eb(truncatedDate(), '=', sql<Date>`${month}::timestamp AT TIME ZONE 'UTC'`);

/** what the page needs to show an asset without asking for each one */
const withReviewColumns = <O>(qb: SelectQueryBuilder<DB, 'asset', O>) =>
  // an upload has no exif until its metadata is read
  qb.leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id').select((eb) => [
    'asset.id',
    'asset.type',
    'asset.originalFileName',
    'asset.localDateTime',
    'asset.thumbhash',
    'asset.width',
    'asset.height',
    'asset.isFavorite',
    'asset_exif.city',
    'asset_exif.country',
    'asset_exif.fileSizeInByte',
    eb
      .selectFrom('asset as member')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .whereRef('member.stackId', '=', 'asset.stackId')
      .where('member.deletedAt', 'is', null)
      .$asScalar()
      .$castTo<number | null>()
      .as('stackCount'),
  ]);

/** what the owner has in the timeline and may see right now; archived and locked assets were dealt with already */
const selectReviewable = (db: Pick<Kysely<DB>, 'selectFrom'>, scope: PrivateScope) =>
  db
    .selectFrom('asset')
    .where('asset.ownerId', '=', asUuid(scope.userId))
    .where('asset.deletedAt', 'is', null)
    .where('asset.visibility', '=', sql.lit(AssetVisibility.Timeline))
    .$call(withPrivateScope(scope));

const selectLowQuality = (db: Pick<Kysely<DB>, 'selectFrom'>, scope: PrivateScope, thresholds: ReviewThresholds) =>
  selectReviewable(db, scope)
    // a video is judged by one frame, which says little about the rest
    .where('asset.type', '=', sql.lit(AssetType.Image))
    // a favorite is wanted however it turned out
    .where('asset.isFavorite', '=', false)
    // plain or dark by design, not badly taken
    .where('asset.originalFileName', 'not ilike', '%screenshot%')
    .where((eb) => eb.not(isReviewed(eb)))
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('asset_quality as quality')
          .whereRef('quality.assetId', '=', 'asset.id')
          .where((eb) =>
            eb.or([
              eb('quality.sharpness', '<', thresholds.sharpness),
              eb('quality.brightness', '<', thresholds.brightness),
            ]),
          ),
      ),
    );

@Injectable()
export class ReviewRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  /** The months with something in the timeline, newest first, and how much of each was reviewed */
  @GenerateSql({ params: [dummyScope] })
  getMonths(scope: PrivateScope) {
    return this.withoutJit((tx) =>
      tx
        .with('items', (qb) =>
          selectReviewable(qb, scope)
            .leftJoin('asset_review', 'asset_review.assetId', 'asset.id')
            .where((eb) => isShownOnce(eb, scope))
            .select(truncatedDate<Date>().as('month'))
            .select('asset_review.assetId as reviewedId'),
        )
        .selectFrom('items')
        .select(sql<string>`("month" AT TIME ZONE 'UTC')::date::text`.as('month'))
        .select((eb) => [eb.fn.countAll<number>().as('total'), eb.fn.count<number>('items.reviewedId').as('reviewed')])
        .groupBy('items.month')
        .orderBy('items.month', 'desc')
        .execute(),
    );
  }

  /** What is left to review in a month, in the order it was taken */
  @GenerateSql({ params: [dummyScope, '2024-05-01'] })
  getMonthAssets(scope: PrivateScope, month: string) {
    return this.withoutJit((tx) =>
      selectReviewable(tx, scope)
        .where((eb) => eb.and([isInMonth(eb, month), isShownOnce(eb, scope), eb.not(isReviewed(eb))]))
        .$call(withReviewColumns)
        .orderBy('asset.localDateTime', 'asc')
        .orderBy('asset.id', 'asc')
        .execute(),
    );
  }

  /** Photos to review that look blurry or too dark, the worst first. The photos of a stack are listed one by one. */
  @GenerateSql({ params: [dummyScope, dummyThresholds, 100] })
  getLowQualityAssets(scope: PrivateScope, thresholds: ReviewThresholds, limit: number) {
    return this.withoutJit((tx) =>
      selectLowQuality(tx, scope, thresholds)
        .$call(withReviewColumns)
        .innerJoin('asset_quality', 'asset_quality.assetId', 'asset.id')
        .select(['asset_quality.sharpness', 'asset_quality.brightness'])
        .orderBy(
          sql`least(asset_quality.sharpness / ${thresholds.sharpness}::real, asset_quality.brightness / ${thresholds.brightness}::real)`,
          'asc',
        )
        .orderBy('asset.id', 'asc')
        .limit(limit)
        .execute(),
    );
  }

  @GenerateSql({ params: [dummyScope, dummyThresholds] })
  async getLowQualityCount(scope: PrivateScope, thresholds: ReviewThresholds): Promise<number> {
    const { count } = await this.withoutJit((tx) =>
      selectLowQuality(tx, scope, thresholds)
        .select((eb) => eb.fn.countAll<number>().as('count'))
        .executeTakeFirstOrThrow(),
    );
    return count;
  }

  /** Groups the duplicates page would show */
  @GenerateSql({ params: [dummyScope] })
  async getDuplicateCount(scope: PrivateScope): Promise<number> {
    const { count } = await this.db
      .with('groups', (db) =>
        db
          .selectFrom('asset')
          .$call(withDefaultVisibility)
          .$call(withPrivateScope(scope))
          .select('asset.duplicateId')
          .where('asset.ownerId', '=', asUuid(scope.userId))
          .where('asset.duplicateId', 'is not', null)
          .where('asset.deletedAt', 'is', null)
          .where('asset.stackId', 'is', null)
          .groupBy('asset.duplicateId')
          .having((eb) => eb.fn.countAll<number>(), '>', 1),
      )
      .selectFrom('groups')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .executeTakeFirstOrThrow();
    return count;
  }

  /** Marks assets as reviewed and returns the ones that were not before */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  @ChunkedArray()
  async markReviewed(ids: string[]): Promise<string[]> {
    if (ids.length === 0) {
      return [];
    }

    const rows = await this.db
      .insertInto('asset_review')
      .columns(['assetId'])
      // an asset may be deleted for good in the meantime
      .expression((eb) => eb.selectFrom('asset').select('asset.id').where('asset.id', '=', anyUuid(ids)))
      .onConflict((oc) => oc.column('assetId').doNothing())
      .returning('asset_review.assetId')
      .execute();
    return rows.map(({ assetId }) => assetId);
  }

  /** Marks assets as not reviewed and returns the ones that were before */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  @ChunkedArray()
  async unmarkReviewed(ids: string[]): Promise<string[]> {
    if (ids.length === 0) {
      return [];
    }

    const rows = await this.db
      .deleteFrom('asset_review')
      .where('asset_review.assetId', '=', anyUuid(ids))
      .returning('asset_review.assetId')
      .execute();
    return rows.map(({ assetId }) => assetId);
  }

  /** The assets of a month that are reviewed, or that are not */
  @GenerateSql({ params: [dummyScope, '2024-05-01', { isReviewed: false }] })
  async getMonthAssetIds(scope: PrivateScope, month: string, options: { isReviewed: boolean }): Promise<string[]> {
    const rows = await this.withoutJit((tx) =>
      selectReviewable(tx, scope)
        .where((eb) =>
          eb.and([
            isInMonth(eb, month),
            isShownOnce(eb, scope),
            options.isReviewed ? isReviewed(eb) : eb.not(isReviewed(eb)),
          ]),
        )
        .select('asset.id')
        .execute(),
    );
    return rows.map(({ id }) => id);
  }

  /** the stack and view checks look expensive to the planner, and compiling them takes longer than the query */
  private withoutJit<T>(query: (tx: Transaction<DB>) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (tx) => {
      await sql`set local jit = off`.execute(tx);
      return query(tx);
    });
  }
}
