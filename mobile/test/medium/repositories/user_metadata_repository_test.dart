import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/data/db/main/dao/user_metadata.dart';
import 'package:immich_mobile/data/db/main/table/user/metadata.drift.dart';
import 'package:immich_mobile/domain/models/user_metadata.model.dart';

import '../repository_context.dart';

void main() {
  late MediumRepositoryContext ctx;
  late UserMetadataRepository sut;
  late String userId;

  setUp(() async {
    ctx = MediumRepositoryContext();
    sut = ctx.db.userMetadataRepository;
    userId = (await ctx.newUser()).id;
  });

  tearDown(() async {
    await ctx.dispose();
  });

  group('stack action mode', () {
    test('asks while no preferences are synced', () {
      expect(const Preferences().stackActionMode, StackActionMode.ask);
    });

    test('reads the mode from the synced preferences', () {
      final preferences = Preferences.fromMap({
        'stackActions': {'mode': 'primary'},
      });

      expect(preferences.stackActionMode, StackActionMode.primary);
    });

    test('falls back to asking for an unknown mode', () {
      final preferences = Preferences.fromMap({
        'stackActions': {'mode': 'something-new'},
      });

      expect(preferences.stackActionMode, StackActionMode.ask);
    });

    test('stores a new mode and keeps the other synced preferences', () async {
      await ctx.db
          .into(ctx.db.userMetadataEntity)
          .insert(
            UserMetadataEntityCompanion.insert(
              userId: userId,
              key: UserMetadataKey.preferences,
              value: {
                'tags': {'enabled': true},
              },
            ),
          );

      await sut.setStackActionMode(userId, StackActionMode.stack);

      final preferences = (await sut.watchUserMetadata(userId).first).single.preferences!;
      expect(preferences.stackActionMode, StackActionMode.stack);
      expect(preferences.tagsEnabled, isTrue);
    });

    test('stores a mode while no preferences are synced yet', () async {
      await sut.setStackActionMode(userId, StackActionMode.primary);

      final preferences = (await sut.watchUserMetadata(userId).first).single.preferences!;
      expect(preferences.stackActionMode, StackActionMode.primary);
    });
  });
}
