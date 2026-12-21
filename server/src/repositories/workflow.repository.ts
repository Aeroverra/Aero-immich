import { WorkflowTrigger } from '@immich/plugin-sdk';
import { Injectable } from '@nestjs/common';
import { sql, type Insertable, type Kysely, type Updateable } from 'kysely';
import { jsonArrayFrom, jsonObjectFrom } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { columns } from 'src/database.js';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { WorkflowGetLogsDto, WorkflowSearchDto } from 'src/dtos/workflow.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { WorkflowLogTable } from 'src/schema/tables/workflow-log.table.js';
import { WorkflowStepTable } from 'src/schema/tables/workflow-step.table.js';
import { WorkflowTable } from 'src/schema/tables/workflow.table.js';
import { withTags } from 'src/utils/database.js';

export type WorkflowStepUpsert = Omit<Insertable<WorkflowStepTable>, 'workflowId' | 'order'>;

@Injectable()
export class WorkflowRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  private queryBuilder(db?: Kysely<DB>) {
    return (db ?? this.db)
      .selectFrom('workflow')
      .select([
        'workflow.id',
        'workflow.name',
        'workflow.description',
        'workflow.trigger',
        'workflow.enabled',
        'workflow.createdAt',
        'workflow.updatedAt',
        'workflow.logging',
      ])
      .select((eb) => [
        jsonArrayFrom(
          eb
            .selectFrom('workflow_step')
            .innerJoin('plugin_method', 'plugin_method.id', 'workflow_step.pluginMethodId')
            .innerJoin('plugin', 'plugin.id', 'plugin_method.pluginId')
            .whereRef('workflow.id', '=', 'workflow_step.workflowId')
            .select([
              'plugin.name as pluginName',
              'plugin_method.name as methodName',
              'workflow_step.config',
              'workflow_step.enabled',
            ])
            .orderBy('workflow_step.order', 'asc'),
        ).as('steps'),
      ]);
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  search(dto: WorkflowSearchDto & { userId?: string }) {
    return this.queryBuilder()
      .$if(!!dto.id, (qb) => qb.where('id', '=', dto.id!))
      .$if(!!dto.userId, (qb) => qb.where('ownerId', '=', dto.userId!))
      .$if(!!dto.trigger, (qb) => qb.where('trigger', '=', dto.trigger!))
      .$if(dto.enabled !== undefined, (qb) => qb.where('enabled', '=', dto.enabled!))
      .orderBy('createdAt', 'desc')
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  get(id: string) {
    return this.queryBuilder().where('id', '=', id).executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getForWorkflowRun(id: string, options?: { includeDisabled?: boolean }) {
    return this.db
      .selectFrom('workflow')
      .select(['workflow.id', 'workflow.ownerId', 'workflow.name', 'workflow.trigger', 'workflow.logging'])
      .select((eb) => [
        jsonArrayFrom(
          eb
            .selectFrom('workflow_step')
            .innerJoin('plugin_method', 'plugin_method.id', 'workflow_step.pluginMethodId')
            .whereRef('workflow_step.workflowId', '=', 'workflow.id')
            .where('workflow_step.enabled', '=', true)
            .orderBy('workflow_step.order', 'asc')
            .select([
              'workflow_step.id',
              'workflow_step.config',
              'plugin_method.pluginId as pluginId',
              'plugin_method.name as methodName',
              'plugin_method.types as types',
              'plugin_method.hostFunctions',
              'plugin_method.allowedHosts',
              'plugin_method.uiHints',
            ]),
        ).as('steps'),
      ])
      .where('id', '=', id)
      .$if(!options?.includeDisabled, (qb) => qb.where('enabled', '=', true))
      .executeTakeFirst();
  }

  create(dto: Insertable<WorkflowTable>, steps?: WorkflowStepUpsert[]) {
    return this.db.transaction().execute(async (tx) => {
      const { id } = await tx.insertInto('workflow').values(dto).returning(['id']).executeTakeFirstOrThrow();
      return this.replaceAndReturn(tx, id, steps);
    });
  }

  update(id: string, dto: Updateable<WorkflowTable>, steps?: WorkflowStepUpsert[]) {
    return this.db.transaction().execute(async (tx) => {
      if (dto.logging === false) {
        await tx.deleteFrom('workflow_log').where('workflowId', '=', id).execute();
      }
      if (Object.values(dto).some((prop) => prop !== undefined)) {
        await tx.updateTable('workflow').set(dto).where('id', '=', id).executeTakeFirstOrThrow();
      }
      return this.replaceAndReturn(tx, id, steps);
    });
  }

  @GenerateSql({ params: [DummyValue.UUID, { result: undefined }] })
  getLogs(id: string, dto: WorkflowGetLogsDto) {
    return this.db
      .selectFrom('workflow_log')
      .select([
        'workflow_log.id',
        'workflow_log.createdAt',
        'workflow_log.result',
        'workflow_log.workflowId',
        'workflow_log.workflowStepId',
        'workflow_log.triggerDataId',
        'workflow_log.runId',
        'workflow_log.isManual',
      ])
      .where('workflow_log.workflowId', '=', id)
      .select((eb) => [
        jsonObjectFrom(
          eb
            .selectFrom('workflow_step')
            .whereRef('workflow_step.id', '=', 'workflow_log.workflowStepId')
            .innerJoin('plugin_method', 'plugin_method.id', 'workflow_step.pluginMethodId')
            .select(['plugin_method.pluginId', 'plugin_method.name as methodName', 'workflow_step.order']),
        ).as('step'),
      ])
      .$if(dto.result !== undefined, (qb) => qb.where('workflow_log.result', '=', dto.result!))
      .$if(dto.before !== undefined, (qb) => qb.where('workflow_log.createdAt', '<', dto.before!))
      .orderBy('workflow_log.createdAt', 'desc')
      .limit(dto.limit)
      .execute();
  }

  log(dto: Insertable<WorkflowLogTable>) {
    return this.db.insertInto('workflow_log').values(dto).execute();
  }

  async updateStep(id: string, dto: Updateable<WorkflowStepTable>) {
    await this.db.updateTable('workflow_step').where('workflow_step.id', '=', id).set(dto).execute();
  }

  private async replaceAndReturn(tx: Kysely<DB>, workflowId: string, steps?: WorkflowStepUpsert[]) {
    if (steps) {
      await tx.deleteFrom('workflow_step').where('workflowId', '=', workflowId).execute();
      if (steps.length > 0) {
        await tx
          .insertInto('workflow_step')
          .values(
            steps.map((step, i) => ({
              workflowId,
              enabled: step.enabled ?? true,
              pluginMethodId: step.pluginMethodId,
              config: step.config,
              order: i,
            })),
          )
          .returningAll()
          .execute();
      }
    }

    return this.queryBuilder(tx).where('id', '=', workflowId).executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async delete(id: string) {
    await this.db.deleteFrom('workflow').where('id', '=', id).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, WorkflowTrigger.AssetOcrExtraction] })
  getForAssetV1(assetId: string, trigger: WorkflowTrigger) {
    return this.assetV1QueryBuilder(trigger).where('asset.id', '=', assetId).executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [[DummyValue.UUID], WorkflowTrigger.AssetOcrExtraction] })
  getForAssetsV1(assetIds: string[], trigger: WorkflowTrigger) {
    if (assetIds.length === 0) {
      return Promise.resolve([]);
    }

    return this.assetV1QueryBuilder(trigger).where('asset.id', 'in', assetIds).execute();
  }

  /** the enabled workflows of every user that run on the trigger */
  @GenerateSql({ params: [WorkflowTrigger.AssetPeopleChanged] })
  getEnabledByTrigger(trigger: WorkflowTrigger) {
    return this.db
      .selectFrom('workflow')
      .select(['workflow.id', 'workflow.ownerId'])
      .where('workflow.trigger', '=', trigger)
      .where('workflow.enabled', '=', true)
      .execute();
  }

  /**
  a uuid v7 of a few seconds ago, up to which face and person changes are looked at: a transaction that is still open
  can commit rows with an older id than rows that are already visible, so the newest ones wait for the next look
  */
  @GenerateSql()
  async getPeopleChangeCheckpoint() {
    const { id } = await this.db
      .selectNoFrom((eb) => eb.fn<string>('immich_uuid_v7', [sql.raw<Date>("now() - interval '5 seconds'")]).as('id'))
      .executeTakeFirstOrThrow();
    return id;
  }

  /**
  the assets of these users whose people may have changed between the two checkpoints: a face was added, given to a
  person, taken from one, hidden or removed (also by merging people), or one of their people was deleted. The newest
  change and the number of changes tell whether an asset that was looked at before has changed again since
  */
  @GenerateSql({ params: [{ afterId: DummyValue.UUID, untilId: DummyValue.UUID, ownerIds: [DummyValue.UUID] }] })
  getAssetsWithPeopleChanges({ afterId, untilId, ownerIds }: { afterId: string; untilId: string; ownerIds: string[] }) {
    if (ownerIds.length === 0) {
      return Promise.resolve([]);
    }

    return this.db
      .selectFrom((eb) =>
        eb
          .selectFrom('asset_face')
          .select(['asset_face.assetId', 'asset_face.ownerId', 'asset_face.updateId as changeId'])
          .where('asset_face.updateId', '>', afterId)
          .where('asset_face.updateId', '<=', untilId)
          .where('asset_face.ownerId', 'in', ownerIds)
          .where('asset_face.assetDeletedAt', 'is', null)
          .where('asset_face.assetVisibility', '!=', AssetVisibility.Hidden)
          .unionAll((eb) =>
            eb
              .selectFrom('asset_face_audit')
              .innerJoin('asset', 'asset.id', 'asset_face_audit.assetId')
              .select(['asset.id as assetId', 'asset.ownerId', 'asset_face_audit.id as changeId'])
              .where('asset_face_audit.id', '>', afterId)
              .where('asset_face_audit.id', '<=', untilId)
              .where('asset.ownerId', 'in', ownerIds)
              .where('asset.deletedAt', 'is', null)
              .where('asset.visibility', '!=', AssetVisibility.Hidden),
          )
          .unionAll((eb) =>
            eb
              .selectFrom('person_audit')
              .innerJoin('asset_face', (join) =>
                join
                  .onRef('asset_face.personGroupId', '=', 'person_audit.personGroupId')
                  .onRef('asset_face.ownerId', '=', 'person_audit.ownerId'),
              )
              .select(['asset_face.assetId', 'asset_face.ownerId', 'person_audit.id as changeId'])
              .where('person_audit.id', '>', afterId)
              .where('person_audit.id', '<=', untilId)
              .where('person_audit.ownerId', 'in', ownerIds)
              .where('asset_face.assetDeletedAt', 'is', null)
              .where('asset_face.assetVisibility', '!=', AssetVisibility.Hidden),
          )
          .as('change'),
      )
      .select((eb) => [
        'change.assetId',
        'change.ownerId',
        eb.fn.max(sql<string>`"change"."changeId"::text`).as('lastChangeId'),
        eb.fn.countAll<string>().as('changes'),
      ])
      .groupBy(['change.assetId', 'change.ownerId'])
      .execute();
  }

  /** after a merge, the steps of the user that were set up with the merged person use the person it became */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, DummyValue.UUID] })
  async replacePersonInSteps(ownerId: string, oldPersonId: string, newPersonId: string) {
    await this.db
      .updateTable('workflow_step')
      .set({
        config: sql`replace("workflow_step"."config"::text, ${oldPersonId}::text, ${newPersonId}::text)::jsonb`,
      })
      .where('workflow_step.workflowId', 'in', (eb) =>
        eb.selectFrom('workflow').select('workflow.id').where('workflow.ownerId', '=', ownerId),
      )
      .where(sql<string>`"workflow_step"."config"::text`, 'like', `%${oldPersonId}%`)
      .execute();
  }

  /** the assets of a user that a manual run goes through, newest first */
  @GenerateSql({ params: [DummyValue.UUID], stream: true })
  streamForRun(ownerId: string) {
    return this.runAssetsQueryBuilder(ownerId)
      .select(['asset.id'])
      .orderBy('asset.fileCreatedAt', 'desc')
      .orderBy('asset.id', 'desc')
      .stream();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getRunAssetCount(ownerId: string) {
    const { count } = await this.runAssetsQueryBuilder(ownerId)
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .executeTakeFirstOrThrow();
    return count;
  }

  private runAssetsQueryBuilder(ownerId: string) {
    return this.db
      .selectFrom('asset')
      .where('asset.ownerId', '=', ownerId)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', '!=', AssetVisibility.Hidden);
  }

  private assetV1QueryBuilder(trigger: WorkflowTrigger) {
    return this.db.selectFrom('asset').select((eb) => [
      ...columns.workflowAssetV1,
      withTags,
      jsonObjectFrom(
        eb
          .selectFrom('asset_exif')
          .select([
            'asset_exif.make',
            'asset_exif.model',
            'asset_exif.orientation',
            'asset_exif.dateTimeOriginal',
            'asset_exif.modifyDate',
            'asset_exif.exifImageWidth',
            'asset_exif.exifImageHeight',
            'asset_exif.fileSizeInByte',
            'asset_exif.lensModel',
            'asset_exif.fNumber',
            'asset_exif.focalLength',
            'asset_exif.iso',
            'asset_exif.latitude',
            'asset_exif.longitude',
            'asset_exif.city',
            'asset_exif.state',
            'asset_exif.country',
            'asset_exif.description',
            'asset_exif.fps',
            'asset_exif.exposureTime',
            'asset_exif.livePhotoCID',
            'asset_exif.timeZone',
            'asset_exif.projectionType',
            'asset_exif.profileDescription',
            'asset_exif.colorspace',
            'asset_exif.bitsPerSample',
            'asset_exif.autoStackId',
            'asset_exif.rating',
            'asset_exif.tags',
            'asset_exif.updatedAt',
          ])
          .whereRef('asset_exif.assetId', '=', 'asset.id'),
      ).as('exifInfo'),
      jsonArrayFrom(
        eb
          .selectFrom('asset_face')
          .innerJoin('person', (join) =>
            join
              .onRef('person.personGroupId', '=', 'asset_face.personGroupId')
              .onRef('person.ownerId', '=', 'asset_face.ownerId'),
          )
          .select(['person.personGroupId as id', 'person.name'])
          .whereRef('asset_face.assetId', '=', 'asset.id')
          .where('asset_face.deletedAt', 'is', null)
          .where('asset_face.isVisible', 'is', true)
          .groupBy(['person.personGroupId', 'person.name'])
          .orderBy('person.personGroupId', 'asc'),
      ).as('people'),
      ...(trigger === WorkflowTrigger.AssetOcrExtraction
        ? [
            jsonArrayFrom(
              eb
                .selectFrom('asset_ocr')
                .select([
                  'asset_ocr.text',
                  'asset_ocr.textScore',
                  'asset_ocr.boxScore',
                  'asset_ocr.x1',
                  'asset_ocr.y1',
                  'asset_ocr.x2',
                  'asset_ocr.y2',
                  'asset_ocr.x3',
                  'asset_ocr.y3',
                  'asset_ocr.x4',
                  'asset_ocr.y4',
                ])
                .whereRef('asset_ocr.assetId', '=', 'asset.id')
                .where('isVisible', '=', true)
                .orderBy('asset_ocr.y1', 'asc')
                .orderBy('asset_ocr.x1', 'asc'),
            ).as('ocr'),
          ]
        : []),
    ]);
  }
}
