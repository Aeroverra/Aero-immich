import 'package:drift/drift.dart';
import 'package:immich_mobile/data/db/main/database.dart';
import 'package:immich_mobile/data/db/main/table/user/metadata.drift.dart';
import 'package:immich_mobile/domain/models/user_metadata.model.dart';

@DriftAccessor()
class UserMetadataRepository extends DatabaseAccessor<Drift> {
  UserMetadataRepository(super.attachedDatabase);

  Drift get _db => attachedDatabase;

  Stream<List<UserMetadata>> watchUserMetadata(String userId) {
    final query = _db.userMetadataEntity.select()..where((e) => e.userId.equals(userId));

    return query.map((userMetadata) {
      return userMetadata.toDto();
    }).watch();
  }

  /// Applies a stacks.groupAuto change the server accepted, so the timeline follows before the next sync
  Future<void> setGroupAutoStacks(String userId, bool groupAuto) async {
    await _db.transaction(() async {
      final query = _db.userMetadataEntity.select()
        ..where((e) => e.userId.equals(userId) & e.key.equalsValue(UserMetadataKey.preferences));
      final current = await query.getSingleOrNull();
      final value = <String, Object?>{...?current?.value};
      value['stacks'] = <String, Object?>{...?(value['stacks'] as Map<String, Object?>?), 'groupAuto': groupAuto};

      await _db
          .into(_db.userMetadataEntity)
          .insertOnConflictUpdate(
            UserMetadataEntityCompanion.insert(userId: userId, key: UserMetadataKey.preferences, value: value),
          );
    });
  }

  /// Applies a stackActions.mode change the server accepted, so the choice holds before the next sync
  Future<void> setStackActionMode(String userId, StackActionMode mode) async {
    await _db.transaction(() async {
      final query = _db.userMetadataEntity.select()
        ..where((e) => e.userId.equals(userId) & e.key.equalsValue(UserMetadataKey.preferences));
      final current = await query.getSingleOrNull();
      final value = <String, Object?>{...?current?.value};
      value['stackActions'] = <String, Object?>{
        ...?(value['stackActions'] as Map<String, Object?>?),
        'mode': mode.name,
      };

      await _db
          .into(_db.userMetadataEntity)
          .insertOnConflictUpdate(
            UserMetadataEntityCompanion.insert(userId: userId, key: UserMetadataKey.preferences, value: value),
          );
    });
  }
}

extension UserMetadataDataExtension on UserMetadataEntityData {
  UserMetadata toDto() => switch (key) {
    UserMetadataKey.onboarding => UserMetadata(userId: userId, key: key, onboarding: Onboarding.fromMap(value)),
    UserMetadataKey.preferences => UserMetadata(userId: userId, key: key, preferences: Preferences.fromMap(value)),
    UserMetadataKey.license => UserMetadata(userId: userId, key: key, license: License.fromMap(value)),
  };
}
