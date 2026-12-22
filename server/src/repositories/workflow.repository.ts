import { WorkflowTrigger } from '@immich/plugin-sdk';
import { Injectable } from '@nestjs/common';
import { sql, type ExpressionBuilder, type Insertable, type Kysely, type Updateable } from 'kysely';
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
import { anyUuid, withTags } from 'src/utils/database.js';

export type WorkflowStepUpsert = Omit<Insertable<WorkflowStepTable>, 'workflowId' | 'order'>;

export type WorkflowPerson = { id: string; name: string };

/** what to change in the stored people of an asset: the people to add or rename, and the ids of the ones to take out */
export type WorkflowAssetPeopleUpdate = { assetId: string; upsert: WorkflowPerson[]; remove: string[] };

/** the people of the asset owner that have a visible face or mark in the asset */
const withPeople = (eb: ExpressionBuilder<DB, 'asset'>) =>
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
  ).as('people');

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
  the assets whose people may have changed between the two checkpoints: a face was added, given to a person, taken
  from one, hidden or removed (also by merging people), or one of their people was deleted. Other writes touch the
  face rows too (a tag change does), so this is only where to look: getAssetPeopleChanges tells what changed. The
  newest change and the number of changes tell whether an asset that was looked at before has changed again since
  */
  @GenerateSql({ params: [{ afterId: DummyValue.UUID, untilId: DummyValue.UUID }] })
  getAssetsWithPeopleChanges({ afterId, untilId }: { afterId: string; untilId: string }) {
    return this.db
      .selectFrom((eb) =>
        eb
          .selectFrom('asset_face')
          .select(['asset_face.assetId', 'asset_face.updateId as changeId'])
          .where('asset_face.updateId', '>', afterId)
          .where('asset_face.updateId', '<=', untilId)
          .unionAll((eb) =>
            eb
              .selectFrom('asset_face_audit')
              .select(['asset_face_audit.assetId', 'asset_face_audit.id as changeId'])
              .where('asset_face_audit.id', '>', afterId)
              .where('asset_face_audit.id', '<=', untilId),
          )
          .unionAll((eb) =>
            eb
              .selectFrom('person_audit')
              .innerJoin('asset_face', (join) =>
                join
                  .onRef('asset_face.personGroupId', '=', 'person_audit.personGroupId')
                  .onRef('asset_face.ownerId', '=', 'person_audit.ownerId'),
              )
              .select(['asset_face.assetId', 'person_audit.id as changeId'])
              .where('person_audit.id', '>', afterId)
              .where('person_audit.id', '<=', untilId),
          )
          .as('change'),
      )
      .select((eb) => [
        'change.assetId',
        eb.fn.max(sql<string>`"change"."changeId"::text`).as('lastChangeId'),
        eb.fn.countAll<string>().as('changes'),
      ])
      .groupBy('change.assetId')
      .execute();
  }

  /**
  the people in these assets now and the people their workflows last heard about. A person that is gone keeps the
  name it had. Assets in the trash and hidden assets (the video of a live photo) are not for workflows
  */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  getAssetPeopleChanges(assetIds: string[]) {
    if (assetIds.length === 0) {
      return Promise.resolve([]);
    }

    return this.db
      .selectFrom('asset')
      .select(['asset.id as assetId', 'asset.ownerId'])
      .select((eb) => [
        eb
          .and([eb('asset.deletedAt', 'is', null), eb('asset.visibility', '!=', AssetVisibility.Hidden)])
          .as('isActive'),
        withPeople(eb),
        jsonArrayFrom(
          eb
            .selectFrom('workflow_asset_person')
            .leftJoin('person', (join) =>
              join
                .onRef('person.personGroupId', '=', 'workflow_asset_person.personGroupId')
                .onRef('person.ownerId', '=', 'asset.ownerId'),
            )
            .select((eb) => [
              'workflow_asset_person.personGroupId as id',
              'workflow_asset_person.name as storedName',
              eb.fn.coalesce('person.name', 'workflow_asset_person.name').as('name'),
            ])
            .whereRef('workflow_asset_person.assetId', '=', 'asset.id')
            .orderBy('workflow_asset_person.personGroupId', 'asc'),
        ).as('previous'),
      ])
      .where('asset.id', '=', anyUuid(assetIds))
      .execute();
  }

  /** stores the people of assets as their workflows have now heard about them */
  async updateAssetPeople(updates: WorkflowAssetPeopleUpdate[]) {
    const remove = updates.flatMap(({ assetId, remove }) => remove.map((id) => ({ assetId, id })));
    const upsert = updates.flatMap(({ assetId, upsert }) => upsert.map((person) => ({ assetId, ...person })));
    if (remove.length === 0 && upsert.length === 0) {
      return;
    }

    await this.db.transaction().execute(async (tx) => {
      if (remove.length > 0) {
        await tx
          .deleteFrom('workflow_asset_person')
          .where(
            sql<boolean>`("workflow_asset_person"."assetId", "workflow_asset_person"."personGroupId") in (select * from unnest(${remove.map(({ assetId }) => assetId)}::uuid[], ${remove.map(({ id }) => id)}::uuid[]))`,
          )
          .execute();
      }

      if (upsert.length > 0) {
        await tx
          .insertInto('workflow_asset_person')
          .columns(['assetId', 'personGroupId', 'name'])
          .expression(
            sql<{
              assetId: string;
              personGroupId: string;
              name: string;
            }>`select * from unnest(${upsert.map(({ assetId }) => assetId)}::uuid[], ${upsert.map(({ id }) => id)}::uuid[], ${upsert.map(({ name }) => name)}::text[])`,
          )
          .onConflict((oc) =>
            oc.columns(['assetId', 'personGroupId']).doUpdateSet((eb) => ({ name: eb.ref('excluded.name') })),
          )
          .execute();
      }
    });
  }

  /**
  stores the people of every asset as they are now. While no workflow listens the changes are not followed, so the
  first workflow starts from the people that are there, and none of them is news to it
  */
  @GenerateSql()
  async resetAssetPeople() {
    await this.db.transaction().execute(async (tx) => {
      await tx.deleteFrom('workflow_asset_person').execute();
      await tx
        .insertInto('workflow_asset_person')
        .columns(['assetId', 'personGroupId', 'name'])
        .expression((eb) =>
          eb
            .selectFrom('asset_face')
            .innerJoin('person', (join) =>
              join
                .onRef('person.personGroupId', '=', 'asset_face.personGroupId')
                .onRef('person.ownerId', '=', 'asset_face.ownerId'),
            )
            .select(['asset_face.assetId', 'person.personGroupId', 'person.name'])
            .where('asset_face.deletedAt', 'is', null)
            .where('asset_face.isVisible', 'is', true)
            .distinct(),
        )
        .execute();
    });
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
    return this.db
      .selectFrom('asset')
      .select((eb) => [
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
        withPeople(eb),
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
