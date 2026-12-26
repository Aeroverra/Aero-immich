import { Injectable } from '@nestjs/common';
import { sql, type ExpressionBuilder, type Insertable, type Kysely, type NotNull } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { PetSpecies, SourceType, VectorIndex } from 'src/enum.js';
import { probes } from 'src/repositories/database.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetFaceTable } from 'src/schema/tables/asset-face.table.js';
import { PetSearchTable } from 'src/schema/tables/pet-search.table.js';
import { anyUuid } from 'src/utils/database.js';

export interface PetSearchOptions {
  clusterGroupId: string;
  embedding: string;
  species: PetSpecies;
  modelName: string;
  maxDistance: number;
  numResults: number;
  hasPerson?: boolean;
  excludePersonGroupIds?: string[];
  /** leaves out the pets that were not born yet at this date */
  minBirthDate?: Date;
}

export interface RefreshPets {
  facesToAdd: (Insertable<AssetFaceTable> & { id: string })[];
  faceIdsToRemove: string[];
  /** faces that stay, but are not recognized as a pet any more */
  faceIdsToClear: string[];
  embeddings: Insertable<PetSearchTable>[];
}

const isInClusterGroup = (eb: ExpressionBuilder<DB, 'asset_face'>, clusterGroupId: string) =>
  eb.exists(
    eb
      .selectFrom('asset')
      .innerJoin('user', 'user.id', 'asset.ownerId')
      .whereRef('asset.id', '=', 'asset_face.assetId')
      .where('user.clusterGroupId', '=', clusterGroupId),
  );

@Injectable()
export class PetRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({
    params: [
      {
        facesToAdd: [],
        faceIdsToRemove: [DummyValue.UUID],
        faceIdsToClear: [DummyValue.UUID],
        embeddings: [
          {
            faceId: DummyValue.UUID,
            embedding: DummyValue.VECTOR,
            species: PetSpecies.Dog,
            modelName: DummyValue.STRING,
          },
        ],
      },
    ],
  })
  async refresh({ facesToAdd, faceIdsToRemove, faceIdsToClear, embeddings }: RefreshPets): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      if (facesToAdd.length > 0) {
        await trx.insertInto('asset_face').values(facesToAdd).execute();
      }

      if (embeddings.length > 0) {
        await trx
          .insertInto('pet_search')
          .values(embeddings)
          .onConflict((oc) =>
            oc.column('faceId').doUpdateSet((eb) => ({
              embedding: eb.ref('excluded.embedding'),
              species: eb.ref('excluded.species'),
              modelName: eb.ref('excluded.modelName'),
            })),
          )
          .execute();
      }

      if (faceIdsToRemove.length > 0) {
        await trx.deleteFrom('asset_face').where('asset_face.id', '=', anyUuid(faceIdsToRemove)).execute();
      }

      if (faceIdsToClear.length > 0) {
        await trx.deleteFrom('pet_search').where('pet_search.faceId', '=', anyUuid(faceIdsToClear)).execute();
      }
    });
  }

  /** Forgets everything pet detection found, faces drawn by hand or read from metadata stay */
  @GenerateSql()
  async deleteDetected(): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom('asset_face')
        .where('asset_face.sourceType', '=', SourceType.MachineLearning)
        .where('asset_face.id', 'in', (eb) => eb.selectFrom('pet_search').select('pet_search.faceId'))
        .execute();
      await trx.deleteFrom('pet_search').execute();
      await trx
        .updateTable('asset_job_status')
        .set({ petsDetectedAt: null })
        .where('petsDetectedAt', 'is not', null)
        .execute();
    });
  }

  /**
  Takes the detected pets the model has read off the pet they were recognized as. Faces drawn by hand or read from
  metadata stay, and so do pets another model has read, which cannot be recognized until they are read again.
  */
  @GenerateSql({ params: [DummyValue.STRING, DummyValue.UUID] })
  async unassignDetected(modelName: string, clusterGroupId?: string): Promise<void> {
    await this.db
      .updateTable('asset_face')
      .set({ personGroupId: null })
      .where('asset_face.sourceType', '=', SourceType.MachineLearning)
      .where('asset_face.personGroupId', 'is not', null)
      .where('asset_face.id', 'in', (eb) =>
        eb.selectFrom('pet_search').select('pet_search.faceId').where('pet_search.modelName', '=', modelName),
      )
      .$if(!!clusterGroupId, (qb) => qb.where((eb) => isInClusterGroup(eb, clusterGroupId!)))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.STRING, DummyValue.UUID], stream: true })
  streamUnassigned(modelName: string, clusterGroupId?: string) {
    return this.db
      .selectFrom('asset_face')
      .innerJoin('pet_search', 'pet_search.faceId', 'asset_face.id')
      .select('asset_face.id')
      .where('pet_search.modelName', '=', modelName)
      .where('asset_face.sourceType', '=', SourceType.MachineLearning)
      .where('asset_face.personGroupId', 'is', null)
      .where('asset_face.deletedAt', 'is', null)
      .where('asset_face.isVisible', 'is', true)
      .$if(!!clusterGroupId, (qb) => qb.where((eb) => isInClusterGroup(eb, clusterGroupId!)))
      .stream();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getForRecognition(faceId: string) {
    return this.db
      .selectFrom('asset_face')
      .innerJoin('pet_search', 'pet_search.faceId', 'asset_face.id')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .innerJoin('user', 'user.id', 'asset.ownerId')
      .select([
        'asset_face.id',
        'asset_face.assetId',
        'asset_face.personGroupId',
        'asset_face.sourceType',
        'pet_search.embedding',
        'pet_search.species',
        'pet_search.modelName',
        'asset.ownerId',
        'asset.visibility',
        'asset.fileCreatedAt',
        'user.clusterGroupId',
      ])
      .where('asset_face.id', '=', faceId)
      .where('asset_face.deletedAt', 'is', null)
      .executeTakeFirst();
  }

  /** The pets that were found on an asset beside the given one: one animal is not in a picture twice */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  async getOthersOnAsset(assetId: string, faceId: string): Promise<string[]> {
    const faces = await this.db
      .selectFrom('asset_face')
      .innerJoin('pet_search', 'pet_search.faceId', 'asset_face.id')
      .select('asset_face.personGroupId')
      .distinct()
      .where('asset_face.assetId', '=', assetId)
      .where('asset_face.id', '!=', faceId)
      .where('asset_face.personGroupId', 'is not', null)
      .where('asset_face.deletedAt', 'is', null)
      .$narrowType<{ personGroupId: NotNull }>()
      .execute();

    return faces.map(({ personGroupId }) => personGroupId);
  }

  @GenerateSql({
    params: [
      {
        clusterGroupId: DummyValue.UUID,
        embedding: DummyValue.VECTOR,
        species: PetSpecies.Dog,
        modelName: DummyValue.STRING,
        maxDistance: 0.5,
        numResults: 3,
        hasPerson: true,
        excludePersonGroupIds: [DummyValue.UUID],
        minBirthDate: DummyValue.DATE,
      },
    ],
  })
  search({
    clusterGroupId,
    embedding,
    species,
    modelName,
    maxDistance,
    numResults,
    hasPerson,
    excludePersonGroupIds,
    minBirthDate,
  }: PetSearchOptions) {
    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Pet])}`.execute(trx);
      return trx
        .with('cte', (qb) =>
          qb
            .selectFrom('asset_face')
            .innerJoin('asset', 'asset.id', 'asset_face.assetId')
            .innerJoin('pet_search', 'pet_search.faceId', 'asset_face.id')
            .select([
              'asset_face.id',
              'asset_face.assetId',
              'asset_face.personGroupId',
              sql<number>`pet_search.embedding <=> ${embedding}`.as('distance'),
            ])
            .where('asset.ownerId', 'in', (eb) =>
              eb.selectFrom('user').select('user.id').where('user.clusterGroupId', '=', clusterGroupId),
            )
            .where('asset.deletedAt', 'is', null)
            .where('asset_face.deletedAt', 'is', null)
            .where('pet_search.species', '=', species)
            .where('pet_search.modelName', '=', modelName)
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

  /** Makes a person a pet, or changes its species. Its detected pets follow, the detector can take a cat for a dog */
  @GenerateSql({ params: [DummyValue.UUID, PetSpecies.Dog] })
  async setSpecies(personGroupId: string, species: PetSpecies): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('person_group_pet')
        .values({ personGroupId, species })
        .onConflict((oc) => oc.column('personGroupId').doUpdateSet({ species }))
        .execute();
      await trx
        .updateTable('pet_search')
        .from('asset_face')
        .set({ species })
        .whereRef('asset_face.id', '=', 'pet_search.faceId')
        .where('asset_face.personGroupId', '=', personGroupId)
        .where('pet_search.species', '!=', species)
        .execute();
    });
  }

  /** Makes a pet a person. Detected pets that were deleted from it leave, so restoring one does not bring it back */
  @GenerateSql({ params: [DummyValue.UUID] })
  async removeSpecies(personGroupId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('person_group_pet').where('personGroupId', '=', personGroupId).execute();
      await trx
        .updateTable('asset_face')
        .set({ personGroupId: null })
        .where('asset_face.personGroupId', '=', personGroupId)
        .where('asset_face.deletedAt', 'is not', null)
        .where('asset_face.id', 'in', (eb) => eb.selectFrom('pet_search').select('pet_search.faceId'))
        .execute();
    });
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async hasDetected(personGroupId: string): Promise<boolean> {
    const face = await this.db
      .selectFrom('asset_face')
      .innerJoin('pet_search', 'pet_search.faceId', 'asset_face.id')
      .select('asset_face.id')
      .where('asset_face.personGroupId', '=', personGroupId)
      .where('asset_face.deletedAt', 'is', null)
      .limit(1)
      .executeTakeFirst();

    return !!face;
  }
}
