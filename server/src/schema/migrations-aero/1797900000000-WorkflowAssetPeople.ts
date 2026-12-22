import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  // the people of an asset as its workflows last heard about them, to tell who was added and who was removed
  await sql`CREATE TABLE "workflow_asset_person" (
  "assetId" uuid NOT NULL,
  "personGroupId" uuid NOT NULL,
  "name" character varying NOT NULL DEFAULT '',
  CONSTRAINT "workflow_asset_person_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "workflow_asset_person_pkey" PRIMARY KEY ("assetId", "personGroupId")
);`.execute(db);

  // the people that are in the assets today are not news to a workflow
  await sql`INSERT INTO "workflow_asset_person" ("assetId", "personGroupId", "name")
  SELECT DISTINCT "asset_face"."assetId", "person"."personGroupId", "person"."name"
  FROM "asset_face"
  INNER JOIN "person"
    ON "person"."personGroupId" = "asset_face"."personGroupId"
    AND "person"."ownerId" = "asset_face"."ownerId"
  WHERE "asset_face"."deletedAt" IS NULL
    AND "asset_face"."isVisible" IS TRUE;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "workflow_asset_person";`.execute(db);
}
