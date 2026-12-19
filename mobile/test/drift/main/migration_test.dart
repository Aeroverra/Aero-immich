// dart format width=80
// ignore_for_file: unused_import
import 'package:drift/drift.dart';
import 'package:drift_dev/api/migrations_native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/data/db/main/database.dart';
import 'package:immich_mobile/domain/models/timeline.model.dart';
import 'package:immich_mobile/infrastructure/repositories/timeline.repository.dart';
import 'package:immich_mobile/utils/migration.dart';
import 'package:intl/date_symbol_data_local.dart';

import 'generated/schema.dart';
import 'generated/schema_v1.dart' as v1;
import 'generated/schema_v2.dart' as v2;

void main() {
  driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
  late SchemaVerifier verifier;

  setUpAll(() async {
    verifier = SchemaVerifier(GeneratedHelper());
    await initializeDateFormatting();
  });

  group('simple database migrations', () {
    // These simple tests verify all possible schema updates with a simple (no
    // data) migration. This is a quick way to ensure that written database
    // migrations properly alter the schema.
    const versions = GeneratedHelper.versions;
    for (final (i, fromVersion) in versions.indexed) {
      group('from $fromVersion', () {
        for (final toVersion in versions.skip(i + 1)) {
          test('to $toVersion', () async {
            final schema = await verifier.schemaAt(fromVersion);
            final db = Drift(schema.newConnection());
            await verifier.migrateAndValidate(db, toVersion);
            await db.close();
          });
        }
      });
    }
  });

  // see lib/data/db/main/fork_schema.dart
  group('old fork database', () {
    // A database of the v3.2.2 based fork: upstream v31 plus the fork's
    // private mode step, stamped with a fork version number that upstream v4
    // uses for steps this database never ran
    Future<Drift> openOldForkDatabase(int userVersion) async {
      final schema = await verifier.schemaAt(31);
      schema.rawDatabase.execute('''
        ALTER TABLE remote_asset_entity ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0 CHECK ("is_private" IN (0, 1));
        ALTER TABLE remote_album_entity ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0 CHECK ("is_private" IN (0, 1));
        CREATE INDEX IF NOT EXISTS idx_remote_asset_owner_private ON remote_asset_entity (owner_id, is_private);
        INSERT INTO store_entity (id, string_value) VALUES (1, 'old');
        PRAGMA user_version = $userVersion;
      ''');
      return Drift(schema.newConnection());
    }

    for (final userVersion in [32, 35]) {
      test(
        'at user_version $userVersion is recreated empty at the current schema',
        () async {
          final db = await openOldForkDatabase(userVersion);
          await verifier.migrateAndValidate(db, db.schemaVersion);

          final store = await db
              .customSelect('SELECT * FROM store_entity')
              .get();
          expect(store, isEmpty);
          await db.close();
        },
      );
    }

    test(
      'an upstream database at a fork version number migrates step by step',
      () async {
        final schema = await verifier.schemaAt(35);
        schema.rawDatabase.execute(
          "INSERT INTO store_entity (id, string_value) VALUES (1, 'kept')",
        );
        final db = Drift(schema.newConnection());
        await verifier.migrateAndValidate(db, db.schemaVersion);

        final store = await db.customSelect('SELECT * FROM store_entity').get();
        expect(store, hasLength(1));
        await db.close();
      },
    );
  });

  group('v35 group_date backfill', () {
    Future<List<Bucket>> loadBuckets(Drift db) => TimelineRepository(
      db,
    ).main(const ['user-1'], GroupAssetsBy.day).bucketSource().first;

    test(
      'a created_at clamped by the datetime heal is grouped by the healed date',
      () async {
        final schema = await verifier.schemaAt(33);
        schema.rawDatabase.execute('''
          INSERT INTO local_album_entity (id, name, backup_selection) VALUES ('album-1', 'Camera', 0);
          INSERT INTO local_asset_entity (id, name, type, created_at, updated_at) VALUES ('garbage', 'g.jpg', 1, '+057780-01-01T00:00:00.000Z', '+057780-01-01T00:00:00.000Z'), ('good', 'ok.jpg', 1, '2026-07-24T10:00:00.000Z', '2026-07-24T10:00:00.000Z');
          INSERT INTO local_album_asset_entity (asset_id, album_id) VALUES ('garbage', 'album-1'), ('good', 'album-1');
        ''');

        final db = Drift(schema.newConnection());
        await verifier.migrateAndValidate(db, db.schemaVersion);
        await backfillAssetGroupDates(db);

        final result = await loadBuckets(db);
        expect(result.map((b) => (b as TimeBucket).date.year), [9999, 2026]);
        await db.close();
      },
    );

    test(
      'a created_at heal before the backfill lands in the header day',
      () async {
        final schema = await verifier.schemaAt(33);
        schema.rawDatabase.execute('''
          INSERT INTO local_album_entity (id, name, backup_selection) VALUES ('album-1', 'Camera', 0);
          INSERT INTO local_asset_entity (id, name, type, created_at, updated_at) VALUES ('healed', 'h.jpg', 1, '2027-01-01T00:00:00.000Z', '2026-07-20T10:00:00.000Z');
          INSERT INTO local_album_asset_entity (asset_id, album_id) VALUES ('healed', 'album-1');
        ''');

        final db = Drift(schema.newConnection());
        await verifier.migrateAndValidate(db, db.schemaVersion);

        await db.customStatement(
          "UPDATE local_asset_entity SET created_at = updated_at WHERE julianday(created_at) > julianday(updated_at)",
        );
        await backfillAssetGroupDates(db);

        expect(
          (await loadBuckets(db)).single,
          TimeBucket(date: DateTime(2026, 7, 20), assetCount: 1),
        );
        await db.close();
      },
    );
  });
}
