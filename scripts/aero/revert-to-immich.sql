-- =============================================================================
-- revert-to-immich.sql (Aero-immich fork glue, lives only on `main`)
--
-- One-off cleanup that turns a database migrated by the Aero-immich server
-- image (ghcr.io/aeroverra/immich-server:<tag>-aero) back into a plain
-- upstream Immich database of the same version, so the container can be
-- switched back to ghcr.io/immich-app/immich-server:<tag> without hitting
--
--   Migration "1789200000000-PrivateMode" was already applied to this
--   database but is not in this version of Immich
--
-- (or the same for 1789339001650-AssetDeletedChecksum) on startup, and without schema-drift warnings afterwards.
--
-- The best answer is still "restore the pg_dump you took before the fork
-- image first started". This script is for when that dump is old or missing.
--
-- =============================================================================
-- WHAT IS LOST (irreversible)
-- =============================================================================
--
--   * The private flag of every asset (asset."isPrivate"). Every asset
--     becomes visible again to its owner and to anyone it is shared with.
--   * The private flag of every album (album."isPrivate"). Private albums
--     become ordinary albums.
--   * Private-mode session state (session."privateModeExpiresAt"): every
--     session is simply "not in private mode" afterwards. Sessions themselves
--     are kept; nobody is logged out.
--   * The `privateMode` block of each user's preferences (timeout, sidebar
--     toggle, include-in-memories). Every other preference is kept.
--   * The list of remembered checksums of permanently deleted assets
--     (table asset_deleted_checksum): a re-upload of a previously deleted file
--     is treated like any other upload afterwards. The "Previously deleted"
--     album, if one was created, stays as an ordinary album.
--   * The `deletedReimport` block of each user's preferences (mode, album id).
--   * The fork-only `privateMode.access` permission on API keys. Keys stay and
--     keep every other permission; upstream does not know this value.
--   * The CLIP embeddings of sampled video frames (table smart_search_frame):
--     smart search matches videos on their thumbnail again, as upstream does.
--   * Which faces came from a video frame and at what time
--     (asset_face."frameTimestamp") and the per-asset "frames analyzed" marker
--     (asset_job_status."videoFramesAnalyzedAt"). The faces themselves are kept
--     as ordinary faces with their person unless the session also sets
--     aero.revert_video_faces = 'delete' (see HOW TO RUN, step 3).
--   * The Enhanced video analysis settings (system config
--     machineLearning.videoFrameAnalysis and job.videoFrameAnalysis).
--   * Takeout import history, per-file reports, saved takeout settings and
--     pending larger-version reviews. Imported assets, albums, tags, stacks,
--     edits and `google-photos` asset metadata stay (they are ordinary Immich
--     data). Archive files under UPLOAD_LOCATION/takeouts/ stay on disk;
--     delete that folder by hand if it is not wanted.
--   * The fork-only takeout.* permissions on API keys. Keys stay and keep
--     every other permission.
--   * Video bookmarks (table video_bookmark) and the fork-only videoBookmark.*
--     permissions on API keys. The videos themselves stay.
--   * Which faces only mark a person as being somewhere in a photo or video
--     without a location (asset_face."isWholeAsset", "Add or remove people").
--     The faces themselves stay as ordinary manual faces covering the whole
--     picture, with their person.
--   * "Same person?" questions and their answers (table person_suggestion),
--     including the "different person" answers that facial recognition and
--     merges respect. People and faces stay as the answers left them: merged
--     people stay merged.
--   * Workflow rules extras (feat/workflow-rules): the manual-run flag on
--     workflow logs and the fork-only workflow.run API key permission.
--     Workflows that use a fork-only filter or option (assetDimensionFilter,
--     `inverse` on the file/EXIF/OCR filters, the OCR filter's minY/maxY and
--     its present/missing match types, assetAddTags by tag name) are DISABLED
--     (stock would run them without those filters); the workflows and their
--     logs stay. Since v4 the OCR trigger is upstream's AssetOcrExtraction
--     (1797640000000-WorkflowOcrTriggerUpstream), so OCR workflows that use
--     only upstream options are kept and stay enabled.
--   * The fork-only deletedChecksum.read / deletedChecksum.delete permissions on
--     API keys. Keys stay and keep every other permission.
--   * The Google Takeout import settings (system config `takeout`).
--   * Workflow filter groups (core plugin method assetFilterGroup,
--     feat/workflow-any-of): workflows that use a group are DISABLED, because
--     stock drops the method and its steps; the workflows and their logs stay.
--   * Workflows on people (feat/workflow-person-tags): workflows that run when
--     the people of an asset change, or that use the people filter, the "Tag
--     by people" action or the remove tags action are DISABLED, because stock
--     has neither the trigger nor these methods; the workflows and their logs
--     stay. Tags they already added or removed stay as they are.
--   * Rotations of videos and of the video part of motion photos (asset_edit
--     rows and the edited asset_file rows of videos, feat/video-rotate). The
--     videos play unrotated again; the <id>_edited.mp4 files stay in the
--     encoded-video folder until removed by hand. Photo edits are untouched.
--   * Video transcripts (tables asset_transcript and asset_transcript_segment,
--     feat/video-transcription) and the Video transcription settings (system
--     config machineLearning.videoTranscription and job.videoTranscription).
--     The videos themselves stay; spoken words search and captions are gone.
--   * Rotated face retry (feat/rotated-face-retry): the face candidates the
--     retry stored (table asset_face_candidate), the date each asset was
--     checked (asset_job_status."facesRotationCheckedAt") and its settings
--     (system config machineLearning.facialRecognition.rotationRetry). Faces
--     the retry found are ordinary faces: they and their people stay.
--   * Video frame people (feat/video-frame-people): the date faces were last
--     looked for in each video's frames
--     (asset_job_status."videoFrameFacesDetectedAt") and the nightly task for
--     missed videos (system config nightlyTasks.missingVideoFrames). Faces and
--     people found in video frames are ordinary faces and people: they stay.
--   * Workflow people events (feat/workflow-people-events): the people of each
--     asset as its workflows last heard about them (table
--     workflow_asset_person). Workflows with the person change filter stay but
--     are disabled.
--   * Workflow placeholders and inverse filters (feat/workflow-flex): workflows
--     that use them stay but are disabled, stock would run them on the wrong
--     assets. Tags and albums they made stay.
--
-- Nothing else is touched. Photos, videos, albums, people, sharing, users,
-- API keys (apart from the fork permissions), jobs, the library on disk: all
-- untouched. The script only drops
-- the objects the fork migrations created (server/src/schema/migrations-aero;
-- the main ones are listed below) and the rows that record those migrations.
--
-- The fork migrations it reverses (server/src/schema/migrations-aero on `main`):
--
--   1789200000000-PrivateMode
--     columns   asset."isPrivate", album."isPrivate", session."privateModeExpiresAt"
--     index     asset_owner_private_idx
--     functions album_asset_private_after_insert, album_asset_private_after_delete,
--               asset_private_after_update
--     triggers  album_asset_private_after_insert  ON album_asset
--               album_asset_private_after_delete  ON album_asset
--               asset_private_after_update        ON asset
--     rows      7 migration_overrides rows (function_*, trigger_*, index_*)
--   1789250000000-PrivateModeSyncCompat
--     replaces the three function bodies and their migration_overrides rows;
--     creates nothing new
--   1789339001650-AssetDeletedChecksum
--     table     asset_deleted_checksum (primary key + foreign key to "user",
--               both dropped with the table; no migration_overrides rows)
--
--   1789427237337-VideoFrameAnalysis
--     columns   asset_face."frameTimestamp", asset_job_status."videoFramesAnalyzedAt"
--     table     smart_search_frame (primary key, foreign key to asset and the
--               vector index clip_frame_index go with the table; no
--               migration_overrides rows, no functions or triggers)
--
--   1790600000000-TakeoutImport
--     tables    takeout_folder, takeout_settings, takeout_upload, takeout_export,
--               takeout_part, takeout_entry, takeout_run, takeout_run_file,
--               takeout_larger_version (their keys, foreign keys and indexes go
--               with the tables; no functions, triggers, types,
--               migration_overrides rows or config keys)
--
--   1790700000000-TakeoutSinglePass
--     columns   on takeout_entry, takeout_part, takeout_export, takeout_run and
--               takeout_run_file (they go with those tables; no functions,
--               triggers, types, migration_overrides rows or config keys)
--
--   1790800000000-VideoBookmarks
--     table     video_bookmark (primary key, foreign keys to asset and "user",
--               indexes and the updatedAt trigger go with the table)
--     rows      1 migration_overrides row (trigger_video_bookmark_updatedAt)
--
--   1790900000000-WholeAssetFaces
--     column    asset_face."isWholeAsset" (no functions, triggers, indexes,
--               migration_overrides rows or config keys)
--
--   1791100000000-PersonSuggestions
--     table     person_suggestion (primary key, foreign keys to "user",
--               person_group and asset_face, indexes and the updatedAt trigger
--               go with the table)
--     rows      3 migration_overrides rows (trigger_person_suggestion_updatedAt,
--               index_person_suggestion_ownerId_faceId_target_uq,
--               index_person_suggestion_ownerId_personGroupId_target_uq)
--     config    machineLearning.personSuggestions
--
--   1791200000000-WorkflowManualRuns
--     column    workflow_log."isManual" (plus data fixes: workflows using
--               fork-only steps/options or the AssetOcr trigger are disabled,
--               AssetOcr becomes AssetMetadataExtraction, workflow.run is
--               removed from API keys)
--
--   1791300000000-VideoTranscription
--     tables    asset_transcript, asset_transcript_segment (keys, the foreign
--               keys to asset and asset_transcript and the trigram index
--               asset_transcript_segment_text_idx go with the tables)
--     rows      1 migration_overrides row (index_asset_transcript_segment_text_idx)
--     config    machineLearning.videoTranscription, job.videoTranscription
--
--   1797640000000-WorkflowOcrTriggerUpstream (v4)
--     data only: the fork's AssetOcr trigger became upstream's
--     AssetOcrExtraction, and the EXIF/OCR filters' `empty` match type became
--     upstream's `missing`. Both are upstream values, so only the row in
--     kysely_migrations goes (the OCR filter's `missing` is still fork-only and
--     disables its workflow, see 5p).
--
--   1797700000000-FaceRotationRetry
--     table     asset_face_candidate (its keys, the foreign key to asset and
--               the index asset_face_candidate_assetId_idx go with the table)
--     column    asset_job_status."facesRotationCheckedAt"
--     config    machineLearning.facialRecognition.rotationRetry
--
--   1797800000000-VideoFrameFacesDetectedAt
--     column    asset_job_status."videoFrameFacesDetectedAt"
--     config    nightlyTasks.missingVideoFrames
--
--   1797900000000-WorkflowAssetPeople
--     table     workflow_asset_person (its keys and the foreign keys go with
--               the table; no functions, triggers, migration_overrides rows or
--               config keys)
--
-- The script is idempotent (IF EXISTS everywhere) and transactional: it
-- either finishes completely or leaves the database exactly as it was.
--
-- =============================================================================
-- HOW TO RUN
-- =============================================================================
--
-- 1. Stop the server container. The script takes ACCESS EXCLUSIVE locks on
--    asset, album and session; a running server would block or race it.
--
--        docker compose stop immich-server
--
-- 2. Take a pg_dump NOW. If anything goes wrong this is the way back.
--
--        docker compose exec database pg_dump -U postgres -d immich \
--          > aero-pre-revert-$(date +%F).sql
--
--    (adjust -U / -d to DB_USERNAME / DB_DATABASE_NAME from your .env)
--
-- 3. Copy the script into the postgres container and run it. The extra -c
--    flag sets the data-loss acknowledgement; the safety check at the top of
--    the script refuses to run without it. Both statements share one psql
--    session, so the session setting made by -c is visible to the -f script.
--
--        docker compose cp scripts/aero/revert-to-immich.sql database:/tmp/
--        docker compose exec database psql -U postgres -d immich \
--          -v ON_ERROR_STOP=1 \
--          -c "SET aero.revert_token = 'i_accept_data_loss';" \
--          -f /tmp/revert-to-immich.sql
--
--    Faces found on video frames (Enhanced video analysis) are kept as
--    ordinary faces by default. To delete them instead, add
--        -c "SET aero.revert_video_faces = 'delete';"
--    before -f.
--
--    ON_ERROR_STOP=1 matters: without it psql keeps going past the first
--    error. The whole script is wrapped in BEGIN/COMMIT, so a mid-script
--    failure rolls everything back either way.
--
-- 4. In docker-compose.yml point the server image back at upstream, at the
--    SAME upstream version the fork image was built from (the fork tag
--    v4.0.0-aero.1 was built from upstream v4.0.0):
--
--        image: ghcr.io/immich-app/immich-server:v4.0.0
--
--    then `docker compose up -d immich-server`. The log should show
--    "Finished running migrations" with no migration names and
--    "No schema drift detected". A newer upstream version also works (it
--    just runs its own newer migrations); an OLDER one does not, since
--    Immich never supports downgrading.
--
-- =============================================================================

\set ON_ERROR_STOP on

BEGIN;

-- -----------------------------------------------------------------------------
-- Safety check. Refuses to run unless the session has
--   SET aero.revert_token = 'i_accept_data_loss';
-- (see HOW TO RUN, step 3).
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF current_setting('aero.revert_token', true) IS DISTINCT FROM 'i_accept_data_loss' THEN
    RAISE EXCEPTION USING
      MESSAGE = 'revert-to-immich.sql refused: read the header, then run psql with -c "SET aero.revert_token = ''i_accept_data_loss'';" before -f.',
      HINT = 'Stop the server container and take a pg_dump first.';
  END IF;
  IF coalesce(current_setting('aero.revert_video_faces', true), '') NOT IN ('', 'keep', 'delete') THEN
    RAISE EXCEPTION 'aero.revert_video_faces must be ''keep'' (default) or ''delete'', got %', current_setting('aero.revert_video_faces', true);
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 1. Triggers (they reference the functions dropped in step 2).
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS "asset_private_after_update" ON "asset";
DROP TRIGGER IF EXISTS "album_asset_private_after_delete" ON "album_asset";
DROP TRIGGER IF EXISTS "album_asset_private_after_insert" ON "album_asset";

-- -----------------------------------------------------------------------------
-- 2. Trigger functions. Upstream's schema-drift check does not ignore extra
--    functions, so leaving these would produce a drift warning on every boot.
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS asset_private_after_update();
DROP FUNCTION IF EXISTS album_asset_private_after_delete();
DROP FUNCTION IF EXISTS album_asset_private_after_insert();

-- -----------------------------------------------------------------------------
-- 3. Index (partial index on asset."isPrivate"; dropping the column would
--    remove it too, but being explicit keeps the audit trail obvious).
-- -----------------------------------------------------------------------------
DROP INDEX IF EXISTS "asset_owner_private_idx";

-- -----------------------------------------------------------------------------
-- 4. Columns. This is the data loss: the private flags and the per-session
--    private-mode expiry.
-- -----------------------------------------------------------------------------
ALTER TABLE "session" DROP COLUMN IF EXISTS "privateModeExpiresAt";
ALTER TABLE "album" DROP COLUMN IF EXISTS "isPrivate";
ALTER TABLE "asset" DROP COLUMN IF EXISTS "isPrivate";

-- -----------------------------------------------------------------------------
-- 5. User preferences. The fork stores its settings under the `privateMode`
--    key of the preferences JSON in user_metadata. Upstream would ignore the
--    key and drop it on the next save; removing it here leaves the row
--    exactly as upstream would have written it.
-- -----------------------------------------------------------------------------
UPDATE "user_metadata"
   SET "value" = "value" - 'privateMode'
 WHERE "key" = 'preferences'
   AND "value" ? 'privateMode';

-- -----------------------------------------------------------------------------
-- 5b. Previously deleted files (1789339001650-AssetDeletedChecksum): the
--     remembered checksums and the `deletedReimport` preference block. The
--     table has no dependents; its constraints go with it.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "asset_deleted_checksum";

UPDATE "user_metadata"
   SET "value" = "value" - 'deletedReimport'
 WHERE "key" = 'preferences'
   AND "value" ? 'deletedReimport';

-- -----------------------------------------------------------------------------
-- 5c. API key permission `privateMode.access` (no migration: permissions are a
--     varchar array). Upstream validates permissions against its own enum, so
--     an unknown value would break listing and editing the key.
-- -----------------------------------------------------------------------------
UPDATE "api_key"
   SET "permissions" = array_remove("permissions", 'privateMode.access')
 WHERE 'privateMode.access' = ANY("permissions");

-- the "Previously deleted" list permissions of feat/deleted-hash (no migration either)
UPDATE "api_key"
   SET "permissions" = array_remove(array_remove("permissions", 'deletedChecksum.read'), 'deletedChecksum.delete')
 WHERE "permissions" && ARRAY['deletedChecksum.read', 'deletedChecksum.delete']::varchar[];

-- -----------------------------------------------------------------------------
-- 5d. Automatic stacks (1789424597544-AutoStacks): the exclusion list of photos
--     the user took out of automatic stacks, the per-asset "evaluated" marker,
--     the capture time index, the per-user opt-in and the job settings. The
--     automatic stacks themselves stay as ordinary stacks upstream shows as is.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "stack_auto_exclusion";
ALTER TABLE "asset_job_status" DROP COLUMN IF EXISTS "autoStackedAt";
DROP INDEX IF EXISTS "asset_ownerId_fileCreatedAt_idx";

UPDATE "user_metadata"
   SET "value" = "value" - 'autoStack'
 WHERE "key" = 'preferences'
   AND "value" ? 'autoStack';

-- the "include stacked items" choice for bulk actions (no migration)
UPDATE "user_metadata"
   SET "value" = "value" - 'stackActions'
 WHERE "key" = 'preferences'
   AND "value" ? 'stackActions';

-- camera group stacking on upload (feat/camera-group-stacks, no migration)
UPDATE "user_metadata"
   SET "value" = "value" - 'cameraGroups'
 WHERE "key" = 'preferences'
   AND "value" ? 'cameraGroups';

-- -----------------------------------------------------------------------------
-- 5e. Face attributes and image quality (1789423484887-FaceAttributes): scores
--     computed by the fork machine-learning image; faces and people are not
--     touched.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "asset_face_attribute";
DROP TABLE IF EXISTS "asset_quality";

-- -----------------------------------------------------------------------------
-- 5f. Stack source (1789422771385-StackSource): manual or automatic, the
--     grouping preference and the sync checkpoints of the fork-only StacksV2
--     entities (the type column is a varchar, upstream ignores nothing it does
--     not know, so the rows go).
-- -----------------------------------------------------------------------------
ALTER TABLE "stack" DROP COLUMN IF EXISTS "source";
DROP TYPE IF EXISTS "stack_source_enum";

UPDATE "user_metadata"
   SET "value" = "value" - 'stacks'
 WHERE "key" = 'preferences'
   AND "value" ? 'stacks';

DELETE FROM "session_sync_checkpoint"
 WHERE "type" IN ('StackV2', 'PartnerStackV2', 'PartnerStackBackfillV2');

-- -----------------------------------------------------------------------------
-- 5h. Enhanced video analysis (1789427237337-VideoFrameAnalysis): frame
--     embeddings, the frame timestamp of faces found on video frames and the
--     per-asset marker. Faces found on frames are kept as ordinary faces unless
--     the session sets aero.revert_video_faces = 'delete'. That delete has to
--     run BEFORE the column is dropped, since the column is the only way to
--     tell those faces apart. face_search rows go with the faces (ON DELETE
--     CASCADE), person."faceAssetId" is set to NULL (ON DELETE SET NULL), and
--     the asset_face_audit trigger records the deletes so clients drop them.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  cleared integer;
  deleted integer;
BEGIN
  IF current_setting('aero.revert_video_faces', true) = 'delete'
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'asset_face' AND column_name = 'frameTimestamp'
     ) THEN
    -- people whose feature photo is a frame face: clear the thumbnail so upstream's
    -- missing-thumbnail job picks a remaining face (media.service handleQueueGenerateThumbnails)
    EXECUTE $q$
      UPDATE "person"
         SET "thumbnailPath" = ''
       WHERE "faceAssetId" IN (SELECT "id" FROM "asset_face" WHERE "frameTimestamp" IS NOT NULL)
    $q$;
    GET DIAGNOSTICS cleared = ROW_COUNT;
    EXECUTE $q$ DELETE FROM "asset_face" WHERE "frameTimestamp" IS NOT NULL $q$;
    GET DIAGNOSTICS deleted = ROW_COUNT;
    RAISE NOTICE 'revert-to-immich: deleted % video frame face(s), cleared the thumbnail of % person(s)', deleted, cleared;
  END IF;
END $$;

DROP TABLE IF EXISTS "smart_search_frame";
ALTER TABLE "asset_face" DROP COLUMN IF EXISTS "frameTimestamp";
ALTER TABLE "asset_job_status" DROP COLUMN IF EXISTS "videoFramesAnalyzedAt";

-- -----------------------------------------------------------------------------
-- 5i. Custom views (1789612652772-CustomViews): saved views, their tag rules,
--     the active view per session, hidden tags and the sync audit tables for
--     tags and views. Tags and tag_asset rows stay (upstream feature); only
--     the fork columns, triggers and audit tables go.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "view_tag";
DROP TABLE IF EXISTS "view_tag_audit";
DROP TABLE IF EXISTS "view_audit";
DROP TABLE IF EXISTS "tag_audit";
DROP TABLE IF EXISTS "tag_asset_audit";
ALTER TABLE "session" DROP COLUMN IF EXISTS "viewId";
ALTER TABLE "session" DROP COLUMN IF EXISTS "viewExpiresAt";
DROP TABLE IF EXISTS "view";
DROP TRIGGER IF EXISTS "tag_delete_audit" ON "tag";
DROP TRIGGER IF EXISTS "tag_asset_delete_audit" ON "tag_asset";
DROP TRIGGER IF EXISTS "tag_asset_after_insert" ON "tag_asset";
DROP TRIGGER IF EXISTS "tag_asset_after_delete" ON "tag_asset";
DROP FUNCTION IF EXISTS tag_delete_audit();
DROP FUNCTION IF EXISTS tag_asset_delete_audit();
DROP FUNCTION IF EXISTS tag_asset_after_insert();
DROP FUNCTION IF EXISTS tag_asset_after_delete();
DROP FUNCTION IF EXISTS view_delete_audit();
DROP FUNCTION IF EXISTS view_tag_delete_audit();
ALTER TABLE "tag" DROP COLUMN IF EXISTS "isHidden";
DROP INDEX IF EXISTS "tag_asset_updateId_idx";
ALTER TABLE "tag_asset" DROP COLUMN IF EXISTS "updateId";
DROP TYPE IF EXISTS "view_access_enum";
DROP TYPE IF EXISTS "view_private_assets_enum";
DROP TYPE IF EXISTS "view_tag_mode_enum";
UPDATE "api_key"
   SET "permissions" = array_remove(array_remove(array_remove(array_remove("permissions",
       'view.create'), 'view.read'), 'view.update'), 'view.delete')
 WHERE "permissions" && ARRAY['view.create', 'view.read', 'view.update', 'view.delete']::varchar[];
DELETE FROM "session_sync_checkpoint"
 WHERE "type" IN ('TagV1', 'TagDeleteV1', 'TagAssetV1', 'TagAssetDeleteV1',
                  'ViewV1', 'ViewDeleteV1', 'ViewTagV1', 'ViewTagDeleteV1');

-- the customViews preference group (lock trigger; no migration, preferences are JSON)
UPDATE "user_metadata"
   SET "value" = "value" - 'customViews'
 WHERE "key" = 'preferences'
   AND "value" ? 'customViews';

-- -----------------------------------------------------------------------------
-- 5j. Album view state (1789670000000-CustomViewsAlbumState): which albums the
--     default view hides for clients without the views flag, and the trigger
--     that keeps album.updatedAt when only the sync cursor is bumped.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "album_view_state";
DROP TABLE IF EXISTS "album_view_state_checkpoint";
DROP TRIGGER IF EXISTS "album_updatedAt_preserve" ON "album";
DROP FUNCTION IF EXISTS preserve_updated_at();

-- -----------------------------------------------------------------------------
-- 5k. Takeout import (1790600000000-TakeoutImport, 1790700000000-TakeoutSinglePass): import history, per-file
--     reports, saved takeout settings and larger-version reviews. 9 tables,
--     dropped children first; no functions, triggers, types,
--     migration_overrides rows or config keys. Imported assets stay.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "takeout_larger_version";
DROP TABLE IF EXISTS "takeout_run_file";
DROP TABLE IF EXISTS "takeout_run";
DROP TABLE IF EXISTS "takeout_entry";
DROP TABLE IF EXISTS "takeout_part";
DROP TABLE IF EXISTS "takeout_export";
DROP TABLE IF EXISTS "takeout_upload";
DROP TABLE IF EXISTS "takeout_settings";
DROP TABLE IF EXISTS "takeout_folder";
UPDATE "api_key"
   SET "permissions" = array_remove(array_remove(array_remove(array_remove("permissions",
       'takeout.read'), 'takeout.upload'), 'takeout.run'), 'takeout.delete')
 WHERE "permissions" && ARRAY['takeout.read', 'takeout.upload', 'takeout.run', 'takeout.delete']::varchar[];

-- -----------------------------------------------------------------------------
-- 5l. Video bookmarks (1790800000000-VideoBookmarks): the bookmarks every user
--     set on videos. Its trigger, keys and indexes go with the table.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "video_bookmark";
UPDATE "api_key"
   SET "permissions" = array_remove(array_remove(array_remove(array_remove("permissions",
       'videoBookmark.create'), 'videoBookmark.read'), 'videoBookmark.update'), 'videoBookmark.delete')
 WHERE "permissions" && ARRAY['videoBookmark.create', 'videoBookmark.read', 'videoBookmark.update', 'videoBookmark.delete']::varchar[];

-- -----------------------------------------------------------------------------
-- 5m. Whole-asset people marks (1790900000000-WholeAssetFaces): only the flag
--     goes. The marks stay as manual faces covering the whole picture, the way
--     upstream stores any hand-drawn face, so people stay on their photos and
--     videos.
-- -----------------------------------------------------------------------------
ALTER TABLE "asset_face" DROP COLUMN IF EXISTS "isWholeAsset";

-- -----------------------------------------------------------------------------
-- 5n. Video rotation (feat/video-rotate, no migration): stock only edits
--     images, so it forgets the edits and edited files of videos.
-- -----------------------------------------------------------------------------
DELETE FROM "asset_file" WHERE "isEdited" AND "assetId" IN (SELECT "id" FROM "asset" WHERE "type" = 'VIDEO');
DELETE FROM "asset_edit" WHERE "assetId" IN (SELECT "id" FROM "asset" WHERE "type" = 'VIDEO');

-- -----------------------------------------------------------------------------
-- 5o. Same person? questions (1791100000000-PersonSuggestions): the questions
--     and every answer. Its trigger, keys and indexes go with the table.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "person_suggestion";

-- -----------------------------------------------------------------------------
-- 5p. Workflow rules (feat/workflow-rules, 1791200000000-WorkflowManualRuns,
--     1797640000000-WorkflowOcrTriggerUpstream): the manual run flag on workflow logs, the workflow.run
--     API key permission and step options that stock Immich does not know. Since v4 the OCR trigger
--     (AssetOcrExtraction), the OCR filter assetOcrFilter (minScore, matchScope) and the EXIF filter's
--     missing/present are upstream; what stays fork-only is the method assetDimensionFilter, `inverse`
--     on the file/EXIF/OCR filters, the OCR filter's minY/maxY and present/missing match types, and
--     assetAddTags by tag name. Stock re-imports its own core plugin on boot and deletes the methods it
--     does not ship (plugin.repository upsert), which deletes their steps (ON DELETE CASCADE), and its
--     plugin does not apply options it does not know. Either way the workflow would run its actions on far
--     more assets than before, so every workflow that relies on something fork-only is disabled first.
--     The workflows and their logs stay.
-- -----------------------------------------------------------------------------
UPDATE "workflow"
   SET "enabled" = false
 WHERE "id" IN (
      SELECT "workflow_step"."workflowId"
        FROM "workflow_step"
        JOIN "plugin_method" ON "plugin_method"."id" = "workflow_step"."pluginMethodId"
       WHERE "plugin_method"."name" = 'assetDimensionFilter'
          OR ("plugin_method"."name" IN ('assetFileFilter', 'assetExifFilter', 'assetOcrFilter')
              AND (("workflow_step"."config" ->> 'inverse') = 'true'
                   OR ("workflow_step"."config" ->> 'matchType') = 'empty'))
          OR ("plugin_method"."name" = 'assetOcrFilter'
              AND ("workflow_step"."config" ?| ARRAY['minY', 'maxY']
                   OR ("workflow_step"."config" ->> 'matchType') IN ('present', 'missing')))
          OR ("plugin_method"."name" = 'assetAddTags'
              AND "workflow_step"."config" ? 'tagName'
              AND jsonb_array_length(COALESCE("workflow_step"."config" -> 'tags', '[]'::jsonb)) = 0)
    );
-- a database that never ran 1797640000000-WorkflowOcrTriggerUpstream: map the fork trigger the way it does
UPDATE "workflow" SET "trigger" = 'AssetOcrExtraction' WHERE "trigger" = 'AssetOcr';
ALTER TABLE "workflow_log" DROP COLUMN IF EXISTS "isManual";
UPDATE "api_key"
   SET "permissions" = array_remove("permissions", 'workflow.run')
 WHERE 'workflow.run' = ANY("permissions");

-- -----------------------------------------------------------------------------
-- 5q. Workflow filter groups (feat/workflow-any-of, no migration): the core plugin method assetFilterGroup,
--     whose step config holds other filter steps. Stock re-imports its own core plugin on boot and drops the
--     method, which deletes its steps (ON DELETE CASCADE), so every workflow with a group is disabled first:
--     without its filters it would run its actions on far more assets. The workflows and their logs stay.
-- -----------------------------------------------------------------------------
UPDATE "workflow"
   SET "enabled" = false
 WHERE "id" IN (
      SELECT "workflow_step"."workflowId"
        FROM "workflow_step"
        JOIN "plugin_method" ON "plugin_method"."id" = "workflow_step"."pluginMethodId"
       WHERE "plugin_method"."name" = 'assetFilterGroup'
    );

-- -----------------------------------------------------------------------------
-- 5s. Workflows on people (feat/workflow-person-tags, no migration): the trigger AssetPeopleChanged, the core
--     plugin methods assetPersonFilter, assetPersonTags and assetRemoveTags, and the checkpoint of the people
--     change watcher in system_metadata. Stock re-imports its own core plugin on boot and drops the methods,
--     which deletes their steps (ON DELETE CASCADE), and it does not know the trigger, so every workflow that
--     uses one of them is disabled first and moved to a trigger stock knows (as the fork did for its first
--     OCR trigger). A person filter inside a filter group is covered by 5q. The workflows and their logs stay.
-- -----------------------------------------------------------------------------
UPDATE "workflow"
   SET "enabled" = false
 WHERE "trigger" = 'AssetPeopleChanged'
    OR "id" IN (
      SELECT "workflow_step"."workflowId"
        FROM "workflow_step"
        JOIN "plugin_method" ON "plugin_method"."id" = "workflow_step"."pluginMethodId"
       WHERE "plugin_method"."name" IN ('assetPersonFilter', 'assetPersonTags', 'assetRemoveTags')
    );
UPDATE "workflow" SET "trigger" = 'AssetMetadataExtraction' WHERE "trigger" = 'AssetPeopleChanged';
DELETE FROM "system_metadata" WHERE "key" = 'workflow-people-change-state';

-- -----------------------------------------------------------------------------
-- 5r. Video transcription (1791300000000-VideoTranscription): every transcript
--     and its lines. Keys and the trigram index go with the tables.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "asset_transcript_segment";
DROP TABLE IF EXISTS "asset_transcript";

-- -----------------------------------------------------------------------------
-- 5t. Rotated face retry (1797700000000-FaceRotationRetry): the face candidates
--     the retry stored and the date each asset was checked. Keys and the index
--     go with the table. Faces the retry found are ordinary faces and stay.
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS "asset_face_candidate";
ALTER TABLE "asset_job_status" DROP COLUMN IF EXISTS "facesRotationCheckedAt";

-- -----------------------------------------------------------------------------
-- 5u. Video frame people (1797800000000-VideoFrameFacesDetectedAt): the date
--     faces were last looked for in each video's frames. Faces and people
--     found in video frames are ordinary faces and people and stay.
-- -----------------------------------------------------------------------------
ALTER TABLE "asset_job_status" DROP COLUMN IF EXISTS "videoFrameFacesDetectedAt";

-- -----------------------------------------------------------------------------
-- 5v. Workflow people events (1797900000000-WorkflowAssetPeople): the people of
--     each asset as its workflows last heard about them, and the core plugin
--     method assetPeopleChangeFilter. Stock re-imports its own core plugin on
--     boot and drops the method, which deletes its steps (ON DELETE CASCADE), so
--     every workflow that uses it is disabled first (5s already disables the
--     ones on the AssetPeopleChanged trigger and moves them to a trigger stock
--     knows; this covers the filter on another trigger). The filter inside a
--     filter group is covered by 5q. The workflows and their logs stay.
-- -----------------------------------------------------------------------------
UPDATE "workflow"
   SET "enabled" = false
 WHERE "id" IN (
      SELECT "workflow_step"."workflowId"
        FROM "workflow_step"
        JOIN "plugin_method" ON "plugin_method"."id" = "workflow_step"."pluginMethodId"
       WHERE "plugin_method"."name" = 'assetPeopleChangeFilter'
    );
DROP TABLE IF EXISTS "workflow_asset_person";

-- -----------------------------------------------------------------------------
-- 5w. Workflow placeholders and inverse filters (feat/workflow-flex, no
--     migration). Stock has these filters without `inverse` and would run the
--     actions on exactly the assets that were left out, and it would make one
--     album that is really called "{year}", so workflows that rely on either
--     are disabled (tag names are covered by 5p). The workflows stay.
--     The fork's core plugin has a higher version than the one of upstream
--     v4.0.0 (2.0.2). Stock looks for a stored plugin with its own version,
--     does not find it, and fails to import its plugin because the name is
--     taken: it would keep running the fork's plugin. With its own version on
--     the row it replaces the plugin and prunes the methods it does not have.
-- -----------------------------------------------------------------------------
UPDATE "workflow"
   SET "enabled" = false
 WHERE "id" IN (
      SELECT "workflow_step"."workflowId"
        FROM "workflow_step"
        JOIN "plugin_method" ON "plugin_method"."id" = "workflow_step"."pluginMethodId"
       WHERE ("plugin_method"."name" IN ('assetLocationFilter', 'assetDateFilter', 'assetTypeFilter', 'assetTagFilter')
              AND ("workflow_step"."config" ->> 'inverse') = 'true')
          OR ("plugin_method"."name" = 'assetAddToAlbums'
              AND ("workflow_step"."config" ->> 'albumName') ~ '\{\s*(year|month|day|city|state|country|type|camera|person|personAdded|personRemoved)\s*\}')
    );
UPDATE "plugin" SET "version" = '2.0.2' WHERE "name" = 'immich-plugin-core' AND "version" = '2.0.3';

-- -----------------------------------------------------------------------------
-- 5g. System config keys of the features above. Upstream validates the stored
--     config against its own schema.
-- -----------------------------------------------------------------------------
UPDATE "system_metadata"
   SET "value" = "value" #- '{machineLearning,autoStack}'
                         #- '{machineLearning,faceAttributes}'
                         #- '{job,faceAttributes}'
                         #- '{nightlyTasks,autoStack}'
                         #- '{machineLearning,videoFrameAnalysis}'
                         #- '{job,videoFrameAnalysis}'
                         #- '{machineLearning,personSuggestions}'
                         #- '{machineLearning,videoTranscription}'
                         #- '{job,videoTranscription}'
                         #- '{takeout}'
                         #- '{machineLearning,facialRecognition,rotationRetry}'
                         #- '{nightlyTasks,missingVideoFrames}'
 WHERE "key" = 'system-config';

-- -----------------------------------------------------------------------------
-- 6. migration_overrides rows. Immich's sql-tools compares these against the
--    code's overrides during the drift check; rows for objects the code no
--    longer declares must go.
-- -----------------------------------------------------------------------------
DELETE FROM "migration_overrides"
 WHERE "name" IN (
   'function_album_asset_private_after_insert',
   'function_album_asset_private_after_delete',
   'function_asset_private_after_update',
   'trigger_album_asset_private_after_insert',
   'trigger_album_asset_private_after_delete',
   'trigger_asset_private_after_update',
   'index_asset_owner_private_idx',
   'function_tag_delete_audit',
   'function_tag_asset_delete_audit',
   'function_tag_asset_after_insert',
   'function_tag_asset_after_delete',
   'function_view_delete_audit',
   'function_view_tag_delete_audit',
   'trigger_view_delete_audit',
   'trigger_view_updatedAt',
   'index_view_ownerId_isDefault_uidx',
   'trigger_tag_delete_audit',
   'trigger_tag_asset_after_delete',
   'trigger_tag_asset_after_insert',
   'trigger_tag_asset_delete_audit',
   'trigger_view_tag_delete_audit',
   'function_preserve_updated_at',
   'trigger_album_updatedAt_preserve',
   'trigger_video_bookmark_updatedAt',
   'trigger_person_suggestion_updatedAt',
   'index_person_suggestion_ownerId_faceId_target_uq',
   'index_person_suggestion_ownerId_personGroupId_target_uq',
   'index_asset_transcript_segment_text_idx'
 );

-- -----------------------------------------------------------------------------
-- 7. kysely_migrations rows. With these present, upstream's migrator aborts on
--    boot with "previously executed migration ... is missing". Only fork
--    migrations are listed; every upstream migration row stays.
--    (scripts/aero/revert-coverage-check.sh asserts this list matches the
--    files in server/src/schema/migrations-aero.)
-- -----------------------------------------------------------------------------
DELETE FROM "kysely_migrations"
 WHERE "name" IN (
   '1789200000000-PrivateMode',
   '1789250000000-PrivateModeSyncCompat',
   '1789339001650-AssetDeletedChecksum',
   '1789422771385-StackSource',
   '1789423484887-FaceAttributes',
   '1789424597544-AutoStacks',
   '1789427237337-VideoFrameAnalysis',
   '1789612652772-CustomViews',
   '1789665000000-CustomViewsLivePhotos',
   '1789670000000-CustomViewsAlbumState',
   '1790600000000-TakeoutImport',
   '1790700000000-TakeoutSinglePass',
   '1790800000000-VideoBookmarks',
   '1790900000000-WholeAssetFaces',
   '1791100000000-PersonSuggestions',
   '1791200000000-WorkflowManualRuns',
   '1791300000000-VideoTranscription',
   '1797640000000-WorkflowOcrTriggerUpstream',
   '1797700000000-FaceRotationRetry',
   '1797800000000-VideoFrameFacesDetectedAt',
   '1797900000000-WorkflowAssetPeople'
 );

-- -----------------------------------------------------------------------------
-- 8. Verify and commit. Any leftover aborts the transaction.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  leftover text;
BEGIN
  SELECT string_agg(item, ', ') INTO leftover
  FROM (
    SELECT 'column ' || table_name || '.' || column_name AS item
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND (table_name, column_name) IN (('asset', 'isPrivate'), ('album', 'isPrivate'), ('session', 'privateModeExpiresAt'))
    UNION ALL
    SELECT 'function ' || proname
      FROM pg_proc
     WHERE pronamespace = current_schema()::regnamespace
       AND proname IN ('asset_private_after_update', 'album_asset_private_after_delete', 'album_asset_private_after_insert')
    UNION ALL
    SELECT 'trigger ' || tgname
      FROM pg_trigger
     WHERE NOT tgisinternal
       AND tgname IN ('asset_private_after_update', 'album_asset_private_after_delete', 'album_asset_private_after_insert')
    UNION ALL
    SELECT 'index ' || indexname
      FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname = 'asset_owner_private_idx'
    UNION ALL
    SELECT 'migration_overrides ' || name
      FROM migration_overrides
     WHERE name LIKE '%\_private\_%' ESCAPE '\'
        OR name IN ('function_tag_delete_audit', 'function_tag_asset_delete_audit', 'function_tag_asset_after_insert', 'function_tag_asset_after_delete', 'function_view_delete_audit', 'function_view_tag_delete_audit', 'trigger_view_delete_audit', 'trigger_view_updatedAt', 'index_view_ownerId_isDefault_uidx', 'trigger_tag_delete_audit', 'trigger_tag_asset_after_delete', 'trigger_tag_asset_after_insert', 'trigger_tag_asset_delete_audit', 'trigger_view_tag_delete_audit', 'function_preserve_updated_at', 'trigger_album_updatedAt_preserve', 'trigger_video_bookmark_updatedAt', 'trigger_person_suggestion_updatedAt', 'index_person_suggestion_ownerId_faceId_target_uq', 'index_person_suggestion_ownerId_personGroupId_target_uq', 'index_asset_transcript_segment_text_idx')
    UNION ALL
    SELECT 'kysely_migrations ' || name
      FROM kysely_migrations
     WHERE name LIKE '%PrivateMode%'
        OR name LIKE '%AssetDeletedChecksum%'
        OR name LIKE '%-StackSource'
        OR name LIKE '%-FaceAttributes'
        OR name LIKE '%-AutoStacks'
        OR name LIKE '%-VideoFrameAnalysis'
        OR name LIKE '%-CustomViews'
        OR name LIKE '%-CustomViewsLivePhotos'
        OR name LIKE '%-CustomViewsAlbumState'
        OR name LIKE '%-TakeoutImport'
        OR name LIKE '%-TakeoutSinglePass'
        OR name LIKE '%-VideoBookmarks'
        OR name LIKE '%-WholeAssetFaces'
        OR name LIKE '%-PersonSuggestions'
        OR name LIKE '%-WorkflowManualRuns'
        OR name LIKE '%-VideoTranscription'
        OR name LIKE '%-WorkflowOcrTriggerUpstream'
        OR name LIKE '%-FaceRotationRetry'
        OR name LIKE '%-VideoFrameFacesDetectedAt'
        OR name LIKE '%-WorkflowAssetPeople'
    UNION ALL
    SELECT 'user_metadata preferences.privateMode for user ' || "userId"
      FROM user_metadata
     WHERE key = 'preferences'
       AND value ? 'privateMode'
    UNION ALL
    SELECT 'table ' || table_name
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name IN ('asset_deleted_checksum', 'workflow_asset_person')
    UNION ALL
    SELECT 'user_metadata preferences.deletedReimport for user ' || "userId"
      FROM user_metadata
     WHERE key = 'preferences'
       AND value ? 'deletedReimport'
    UNION ALL
    SELECT 'api_key privateMode.access permission on key ' || "id"
      FROM api_key
     WHERE 'privateMode.access' = ANY("permissions")
    UNION ALL
    SELECT 'table ' || table_name
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name IN ('stack_auto_exclusion', 'asset_face_attribute', 'asset_quality')
    UNION ALL
    SELECT 'column ' || table_name || '.' || column_name
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND (table_name, column_name) IN (('stack', 'source'), ('asset_job_status', 'autoStackedAt'))
    UNION ALL
    SELECT 'type ' || typname
      FROM pg_type
     WHERE typnamespace = current_schema()::regnamespace
       AND typname = 'stack_source_enum'
    UNION ALL
    SELECT 'index ' || indexname
      FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname = 'asset_ownerId_fileCreatedAt_idx'
    UNION ALL
    SELECT 'user_metadata preferences.' || k || ' for user ' || "userId"
      FROM user_metadata, unnest(ARRAY['stacks', 'autoStack', 'stackActions', 'cameraGroups', 'customViews']) AS k
     WHERE key = 'preferences'
       AND value ? k
    UNION ALL
    SELECT 'session_sync_checkpoint ' || "type"
      FROM session_sync_checkpoint
     WHERE "type" IN ('StackV2', 'PartnerStackV2', 'PartnerStackBackfillV2')
    UNION ALL
    SELECT 'table ' || table_name
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'smart_search_frame'
    UNION ALL
    SELECT 'column ' || table_name || '.' || column_name
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND (table_name, column_name) IN (('asset_face', 'frameTimestamp'), ('asset_job_status', 'videoFramesAnalyzedAt'))
    UNION ALL
    SELECT 'index ' || indexname
      FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname = 'clip_frame_index'
    UNION ALL
    SELECT 'system-config ' || array_to_string(k, '.')
      FROM system_metadata,
           (VALUES (ARRAY['machineLearning', 'videoFrameAnalysis']), (ARRAY['job', 'videoFrameAnalysis'])) AS paths(k)
     WHERE key = 'system-config'
       AND value #> k IS NOT NULL
    UNION ALL
    SELECT 'table ' || table_name
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name IN ('view', 'view_tag', 'view_audit', 'view_tag_audit', 'tag_audit', 'tag_asset_audit', 'album_view_state', 'album_view_state_checkpoint')
    UNION ALL
    SELECT 'column ' || table_name || '.' || column_name
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND (table_name, column_name) IN (('session', 'viewId'), ('session', 'viewExpiresAt'), ('tag', 'isHidden'), ('tag_asset', 'updateId'))
    UNION ALL
    SELECT 'function ' || proname
      FROM pg_proc
     WHERE pronamespace = current_schema()::regnamespace
       AND proname IN ('tag_delete_audit', 'tag_asset_delete_audit', 'tag_asset_after_insert', 'tag_asset_after_delete',
                       'view_delete_audit', 'view_tag_delete_audit', 'preserve_updated_at')
    UNION ALL
    SELECT 'type ' || typname
      FROM pg_type
     WHERE typnamespace = current_schema()::regnamespace
       AND typname IN ('view_access_enum', 'view_private_assets_enum', 'view_tag_mode_enum')
    UNION ALL
    SELECT 'api_key view permission on key ' || "id"
      FROM api_key
     WHERE "permissions" && ARRAY['view.create', 'view.read', 'view.update', 'view.delete']::varchar[]
    UNION ALL
    SELECT 'table ' || table_name
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name IN ('takeout_folder', 'takeout_settings', 'takeout_upload', 'takeout_export', 'takeout_part',
                          'takeout_entry', 'takeout_run', 'takeout_run_file', 'takeout_larger_version')
    UNION ALL
    SELECT 'api_key takeout permission on key ' || "id"
      FROM api_key
     WHERE "permissions" && ARRAY['takeout.read', 'takeout.upload', 'takeout.run', 'takeout.delete']::varchar[]
    UNION ALL
    SELECT 'table ' || table_name
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'video_bookmark'
    UNION ALL
    SELECT 'api_key videoBookmark permission on key ' || "id"
      FROM api_key
     WHERE "permissions" && ARRAY['videoBookmark.create', 'videoBookmark.read', 'videoBookmark.update', 'videoBookmark.delete']::varchar[]
    UNION ALL
    SELECT 'column ' || table_name || '.' || column_name
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'asset_face'
       AND column_name = 'isWholeAsset'
    UNION ALL
    SELECT 'table ' || table_name
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'person_suggestion'
    UNION ALL
    SELECT 'column ' || table_name || '.' || column_name
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'workflow_log'
       AND column_name = 'isManual'
    UNION ALL
    SELECT 'api_key workflow.run permission on key ' || "id"
      FROM api_key
     WHERE 'workflow.run' = ANY("permissions")
    UNION ALL
    SELECT 'api_key deletedChecksum permission on key ' || "id"
      FROM api_key
     WHERE "permissions" && ARRAY['deletedChecksum.read', 'deletedChecksum.delete']::varchar[]
    UNION ALL
    SELECT 'workflow ' || "id" || ' still on the fork trigger AssetOcr'
      FROM workflow
     WHERE "trigger" = 'AssetOcr'
    UNION ALL
    SELECT 'system-config ' || array_to_string(k, '.')
      FROM system_metadata,
           (VALUES (ARRAY['takeout']), (ARRAY['machineLearning', 'videoTranscription']), (ARRAY['job', 'videoTranscription']),
                   (ARRAY['machineLearning', 'personSuggestions']), (ARRAY['machineLearning', 'autoStack']),
                   (ARRAY['machineLearning', 'faceAttributes']), (ARRAY['job', 'faceAttributes']),
                   (ARRAY['nightlyTasks', 'autoStack']),
                   (ARRAY['machineLearning', 'facialRecognition', 'rotationRetry']),
                   (ARRAY['nightlyTasks', 'missingVideoFrames'])) AS paths(k)
     WHERE key = 'system-config'
       AND value #> k IS NOT NULL
    UNION ALL
    SELECT 'workflow ' || "id" || ' still on the fork trigger AssetPeopleChanged'
      FROM workflow
     WHERE "trigger" = 'AssetPeopleChanged'
    UNION ALL
    SELECT 'system_metadata ' || "key"
      FROM system_metadata
     WHERE "key" = 'workflow-people-change-state'
    UNION ALL
    SELECT 'table ' || table_name
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name IN ('asset_transcript', 'asset_transcript_segment')
    UNION ALL
    SELECT 'table ' || table_name
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'asset_face_candidate'
    UNION ALL
    SELECT 'column ' || table_name || '.' || column_name
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'asset_job_status'
       AND column_name IN ('facesRotationCheckedAt', 'videoFrameFacesDetectedAt')
  ) AS leftovers;

  IF leftover IS NOT NULL THEN
    RAISE EXCEPTION 'revert-to-immich: fork objects still present after cleanup, rolling back: %', leftover;
  END IF;

  RAISE NOTICE 'revert-to-immich: done. Point the server image at ghcr.io/immich-app/immich-server:<same upstream version> and start it.';
END $$;

COMMIT;
