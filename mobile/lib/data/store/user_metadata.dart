import 'package:collection/collection.dart';
import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/data/store/util/cache.dart';
import 'package:immich_mobile/domain/models/user_metadata.model.dart';
import 'package:immich_mobile/providers/infrastructure/db.provider.dart';
import 'package:immich_mobile/providers/infrastructure/user.provider.dart';
// TODO(rewrite): Remove once the current user is a store entry of its own
import 'package:immich_mobile/providers/user.provider.dart';

/// Server held metadata about the current user; their preferences, onboarding state and license
///
/// State is stored in the local DB, and is written by server sync and the mutations below
extension type const UserMetadataStore._(Provider<UserMetadataMutations> _provider)
    implements Provider<UserMetadataMutations> {
  static final UserMetadataStore instance = UserMetadataStore._(Provider((ref) => UserMetadataMutations._(ref)));

  /// The current user's server side preferences, or `null` if they have not synced yet
  ///
  /// **NOTE:** This is only reactive to the local DB
  StreamProvider<Preferences?> preferences() => _preferencesProvider;

  /// When the app locks private mode again, "lock when leaving the app" until the preference is known
  Provider<LockTrigger> privateModeLockTrigger() => _privateModeLockTriggerProvider;

  /// When the app returns to the default view again, "lock when the screen turns off" until the preference is known
  Provider<LockTrigger> customViewLockTrigger() => _customViewLockTriggerProvider;

  /// The synced privateMode.timeoutMinutes, the fallback the app times a backgrounded session out with
  Provider<int> privateModeTimeoutMinutes() => _privateModeTimeoutMinutesProvider;
}

final _preferencesProvider = StreamProvider<Preferences?>((ref) {
  final userId = ref.watch(currentUserProvider.select((user) => user?.id));
  if (userId == null) {
    return Stream.value(null);
  }

  final repository = driftProvider.select((db) => db.userMetadataRepository);
  return ref
      .watch(repository)
      .watchUserMetadata(userId)
      .map((metadataList) => metadataList.firstWhereOrNull((metadata) => metadata.preferences != null)?.preferences);
});

final _privateModeLockTriggerProvider = Provider<LockTrigger>(
  (ref) => ref.watch(
    _preferencesProvider.select((value) => value.valueOrNull?.privateModeLockTrigger ?? LockTrigger.appPause),
  ),
);

final _customViewLockTriggerProvider = Provider<LockTrigger>(
  (ref) => ref.watch(
    _preferencesProvider.select((value) => value.valueOrNull?.customViewLockTrigger ?? LockTrigger.screenOff),
  ),
);

final _privateModeTimeoutMinutesProvider = Provider<int>(
  (ref) => ref.watch(_preferencesProvider.select((value) => value.valueOrNull?.privateModeTimeoutMinutes ?? 30)),
);

class UserMetadataMutations extends StoreMutations {
  const UserMetadataMutations._(super.ref);

  /// Save stacks.groupAuto on the server, then in the local preferences so the timeline follows before the next sync
  Future<void> setGroupAutoStacks(bool groupAuto) async {
    await read(userApiRepositoryProvider).updateGroupAutoStacks(groupAuto);
    final userId = read(currentUserProvider)?.id;
    if (userId != null) {
      await read(driftProvider).userMetadataRepository.setGroupAutoStacks(userId, groupAuto);
    }
  }

  /// Save stackActions.mode on the server, then in the local preferences so the choice holds before the next sync
  Future<void> setStackActionMode(StackActionMode mode) async {
    await read(userApiRepositoryProvider).setStackActionMode(mode);
    final userId = read(currentUserProvider)?.id;
    if (userId != null) {
      await read(driftProvider).userMetadataRepository.setStackActionMode(userId, mode);
    }
  }

  /// Save privateMode.lockTrigger on the server, then locally so the app locks the new way before the next sync
  Future<void> setPrivateModeLockTrigger(LockTrigger trigger) async {
    await read(userApiRepositoryProvider).updatePrivateModeLockTrigger(trigger);
    final userId = read(currentUserProvider)?.id;
    if (userId != null) {
      await read(driftProvider).userMetadataRepository.setPrivateModeLockTrigger(userId, trigger);
    }
  }

  /// Save customViews.lockTrigger on the server, then locally so the app resets the view the new way before the next
  /// sync
  Future<void> setCustomViewLockTrigger(LockTrigger trigger) async {
    await read(userApiRepositoryProvider).updateCustomViewLockTrigger(trigger);
    final userId = read(currentUserProvider)?.id;
    if (userId != null) {
      await read(driftProvider).userMetadataRepository.setCustomViewLockTrigger(userId, trigger);
    }
  }
}
