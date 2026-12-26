import { Kysely, sql } from 'kysely';
import { getVectorExtension } from 'src/repositories/database.repository.js';
import { vectorIndexQuery } from 'src/utils/database.js';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "pet_search" (
  "faceId" uuid NOT NULL,
  "embedding" halfvec(512) NOT NULL,
  "species" character varying NOT NULL,
  "modelName" character varying NOT NULL,
  CONSTRAINT "pet_search_faceId_fkey" FOREIGN KEY ("faceId") REFERENCES "asset_face" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "pet_search_pkey" PRIMARY KEY ("faceId")
);`.execute(db);
  await sql`ALTER TABLE "pet_search" SET (toast_tuple_target = 8160)`.execute(db);

  const vectorExtension = await getVectorExtension(db);
  await sql.raw(vectorIndexQuery({ vectorExtension, table: 'pet_search', indexName: 'pet_index' })).execute(db);

  await sql`CREATE TABLE "person_group_pet" (
  "personGroupId" uuid NOT NULL,
  "species" character varying NOT NULL,
  CONSTRAINT "person_group_pet_personGroupId_fkey" FOREIGN KEY ("personGroupId") REFERENCES "person_group" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "person_group_pet_pkey" PRIMARY KEY ("personGroupId")
);`.execute(db);
  await sql`ALTER TABLE "asset_job_status" ADD "petsDetectedAt" timestamp with time zone;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  // detected pets would be left as faces of people, and pets made by the detection as people without a face
  await sql`
    DELETE FROM "person"
    WHERE "personGroupId" IN (SELECT "personGroupId" FROM "person_group_pet")
      AND NOT EXISTS (
        SELECT FROM "asset_face"
        WHERE "asset_face"."personGroupId" = "person"."personGroupId"
          AND ("asset_face"."sourceType" != 'machine-learning'
            OR NOT EXISTS (SELECT FROM "pet_search" WHERE "pet_search"."faceId" = "asset_face"."id"))
      )`.execute(db);
  await sql`
    DELETE FROM "asset_face"
    WHERE "sourceType" = 'machine-learning' AND "id" IN (SELECT "faceId" FROM "pet_search")`.execute(db);
  await sql`DROP TABLE "pet_search";`.execute(db);
  await sql`DROP TABLE "person_group_pet";`.execute(db);
  await sql`ALTER TABLE "asset_job_status" DROP COLUMN "petsDetectedAt";`.execute(db);
}
