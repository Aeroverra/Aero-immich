import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "asset_face_candidate" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "assetId" uuid NOT NULL,
  "imageWidth" integer NOT NULL,
  "imageHeight" integer NOT NULL,
  "boundingBoxX1" integer NOT NULL,
  "boundingBoxY1" integer NOT NULL,
  "boundingBoxX2" integer NOT NULL,
  "boundingBoxY2" integer NOT NULL,
  "score" real NOT NULL,
  "landmarks" real[] NOT NULL,
  "angle" real NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "asset_face_candidate_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "asset_face_candidate_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "asset_face_candidate_assetId_idx" ON "asset_face_candidate" ("assetId");`.execute(db);
  await sql`ALTER TABLE "asset_job_status" ADD "facesRotationCheckedAt" timestamp with time zone;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "asset_face_candidate";`.execute(db);
  await sql`ALTER TABLE "asset_job_status" DROP COLUMN "facesRotationCheckedAt";`.execute(db);
}
