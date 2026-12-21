import 'package:drift/drift.dart';

// Aero fork drift schema versions. Read this before adding a fork drift step.
//
// Version numbers:
//   - Every schema version below [kForkFirstSchemaVersion] belongs to upstream Immich (v4.0.0 ends at 37).
//   - The fork's own steps sit on top of upstream's, in branch order, one version per step:
//       38  feat/private-mode        remote_asset_entity.is_private, remote_album_entity.is_private,
//                                    idx_remote_asset_owner_private (fork step 32 on v3.2.2)
//       39  feat/stack-view-toggle   stack_entity.source (fork step 33 on v3.2.2)
//       40  feat/custom-views        tag_entity, tag_asset_entity, view_entity, view_tag_entity, their indexes,
//                                    idx_remote_asset_live_photo_video_id (fork steps 34 and 35 on v3.2.2)
//     A later fork branch takes the next free number (41, 42, ...), adds its fromXToY step in
//     database.dart and adds its fork-only table or column to [kForkSchemaMarkers] below.
//   - When an upstream update brings new versions of its own, upstream keeps its numbers, every fork step
//     moves up above them (same order) and [kForkFirstSchemaVersion] moves to the first fork step.
//
// Databases of older fork builds:
//   A phone that ran an older fork build has a user_version below [kForkFirstSchemaVersion] whose
//   number belongs to upstream steps that database never ran (the v3.2.2 based fork used 32-35 for its own
//   steps, upstream v4 uses them for other changes), and it already holds fork tables or columns, so it
//   cannot be migrated step by step. Such a database is recognised by a fork-only object
//   ([isOldForkSchema]), never by its number, and recreated empty at the current schema
//   ([dropAllSchemaObjects] + Migrator.createAll in Drift.migration).
//   The local database is a sync cache: like the "reset database" action, the store goes with it, so the
//   app starts logged out and the next login (a new session) runs a full sync.
//   This works the same for any later renumbering: a database of the previous fork numbering still has a
//   fork marker while its user_version is below the new [kForkFirstSchemaVersion].

/// The first schema version that belongs to the fork. Every version below it is upstream's.
const int kForkFirstSchemaVersion = 38;

/// A table, or a column of a table, that only a fork schema has.
class ForkSchemaMarker {
  final String table;
  final String? column;

  const ForkSchemaMarker.table(this.table) : column = null;

  const ForkSchemaMarker.column(this.table, String this.column);
}

/// One or more fork-only objects per fork step. Any of them on a database whose user_version is below
/// [kForkFirstSchemaVersion] marks a database written by an older fork build.
const List<ForkSchemaMarker> kForkSchemaMarkers = [
  // 38 feat/private-mode
  ForkSchemaMarker.column('remote_asset_entity', 'is_private'),
  ForkSchemaMarker.column('remote_album_entity', 'is_private'),
  // 39 feat/stack-view-toggle
  ForkSchemaMarker.column('stack_entity', 'source'),
  // 40 feat/custom-views
  ForkSchemaMarker.table('view_entity'),
  ForkSchemaMarker.table('tag_entity'),
];

/// Whether the database was written by an older fork build whose version number cannot be trusted:
/// [userVersion] is below [kForkFirstSchemaVersion] but a fork-only table or column already exists.
Future<bool> isOldForkSchema(DatabaseConnectionUser db, int userVersion) async {
  if (userVersion >= kForkFirstSchemaVersion) {
    return false;
  }

  for (final marker in kForkSchemaMarkers) {
    final column = marker.column;
    final query = column == null
        ? db.customSelect(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
            variables: [Variable.withString(marker.table)],
          )
        : db.customSelect(
            'SELECT 1 FROM pragma_table_info(?) WHERE name = ?',
            variables: [Variable.withString(marker.table), Variable.withString(column)],
          );
    if ((await query.get()).isNotEmpty) {
      return true;
    }
  }
  return false;
}

/// Drops every view, trigger and table of the database (indexes go with their tables), leaving it empty for
/// Migrator.createAll. Run it inside the migration transaction with foreign keys off.
Future<void> dropAllSchemaObjects(DatabaseConnectionUser db) async {
  const query =
      "SELECT type, name FROM sqlite_master WHERE type IN ('view', 'trigger', 'table') AND name NOT LIKE 'sqlite_%'";
  final rows = await db.customSelect(query).get();

  // views and triggers first, they reference tables
  for (final type in const ['view', 'trigger', 'table']) {
    for (final row in rows.where((row) => row.read<String>('type') == type)) {
      final name = row.read<String>('name').replaceAll('"', '""');
      await db.customStatement('DROP ${type.toUpperCase()} IF EXISTS "$name"');
    }
  }
}
