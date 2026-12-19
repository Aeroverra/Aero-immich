import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  // the fork's "AssetOcr" trigger is replaced by upstream's "AssetOcrExtraction", which fires at the same point
  await sql`UPDATE "workflow" SET "trigger" = 'AssetOcrExtraction' WHERE "trigger" = 'AssetOcr';`.execute(db);
  // the fork's "empty" match type of the EXIF and OCR filters is replaced by upstream's "missing"
  await sql`UPDATE "workflow_step" SET "config" = jsonb_set("config", '{matchType}', '"missing"')
WHERE "config"->>'matchType' = 'empty'
  AND "pluginMethodId" IN (SELECT "id" FROM "plugin_method" WHERE "name" IN ('assetExifFilter', 'assetOcrFilter'));`.execute(
    db,
  );
}

export async function down(): Promise<void> {
  // nothing to undo: "AssetOcrExtraction" and "missing" are upstream values, valid without the fork
}
