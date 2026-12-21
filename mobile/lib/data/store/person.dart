import 'package:collection/collection.dart';
import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/data/server/face.dart';
import 'package:immich_mobile/data/server/person.dart';
import 'package:immich_mobile/data/store/user_metadata.dart';
import 'package:immich_mobile/data/store/util/cache.dart';
import 'package:immich_mobile/domain/models/person.model.dart';
import 'package:immich_mobile/providers/infrastructure/db.provider.dart';
import 'package:immich_mobile/providers/private_mode.provider.dart';
import 'package:logging/logging.dart';

final _log = Logger('PersonStore');

/// People representing collections of faces and assets
///
/// State is stored in the local DB, while mutations are pushed to both HTTP and DB
extension type const PersonStore._(Provider<PersonMutations> _provider) implements Provider<PersonMutations> {
  /// Internal: access through `Store.people`
  static final PersonStore instance = PersonStore._(Provider((ref) => PersonMutations._(ref)));

  /// Get the person specified by [personId]
  ///
  /// **NOTE:** This is only reactive to the local DB
  AutoDisposeStreamProvider<Person?> byId(String personId) => _byIdProvider(personId);

  /// Get the people present in the asset [assetId]
  ///
  /// **NOTE:** This is only reactive to the local DB
  AutoDisposeStreamProvider<List<Person>> forAsset(String assetId) => _forAssetProvider(assetId);

  /// Get all known people, honoring the user's minimum detected face count preference
  ///
  /// **NOTE:** This only hits the local DB
  AutoDisposeStreamProvider<List<Person>> all() => _allProvider;

  /// Positions in milliseconds of the sampled video frames each person was detected in within the video [assetId],
  /// keyed by person id. Empty when the server has none or cannot be reached
  ///
  /// **NOTE:** This is fetched over HTTP and not reactive to changes
  AutoDisposeFutureProvider<Map<String, List<int>>> videoFrameTimestamps(String assetId) =>
      _videoFrameTimestampsProvider(assetId);
}

final _peopleDb = driftProvider.select((db) => db.peopleDatabaseRepository);

final _byIdProvider = StreamProvider.autoDispose.family<Person?, String>(
  (ref, personId) => ref.watch(_peopleDb).watchPerson(personId).distinct(),
);

final _forAssetProvider = StreamProvider.autoDispose.family<List<Person>, String>(
  (ref, assetId) => ref.watch(_peopleDb).watchPeopleForAsset(assetId).distinct(const ListEquality<Person>().equals),
);

final _allProvider = StreamProvider.autoDispose<List<Person>>((ref) async* {
  final prefs = await ref.watch(UserMetadataStore.instance.preferences().future);

  yield* ref
      .watch(_peopleDb)
      .watchAll(minFaces: prefs?.minimumFaces ?? 3, privateFilter: ref.watch(privateModeFilterProvider))
      .distinct(const ListEquality<Person>().equals);
});

final _videoFrameTimestampsProvider = FutureProvider.autoDispose.family<Map<String, List<int>>, String>((
  ref,
  assetId,
) async {
  try {
    return await ref.watch(faceApiRepositoryProvider).getVideoFrameTimestamps(assetId);
  } catch (error, stack) {
    _log.warning('Failed to load the video frame timestamps of $assetId', error, stack);
    return const {};
  }
});

class PersonMutations extends StoreMutations {
  const PersonMutations._(super.ref);

  /// Update a person's name
  Future<int> updateName(String personId, String name) async {
    await read(personApiRepositoryProvider).update(personId, name: name);
    return read(_peopleDb).updateName(personId, name);
  }

  /// Update a person's birthday
  Future<int> updateBirthday(String personId, DateTime birthday) async {
    await read(personApiRepositoryProvider).update(personId, birthday: birthday);
    return read(_peopleDb).updateBirthday(personId, birthday);
  }

  /// Add the person to [assetIds] without a face box. Returns the assets that got the person
  ///
  /// **NOTE:** This only hits HTTP; the new faces reach the local DB with the next sync
  Future<List<String>> addToAssets(String personId, List<String> assetIds) {
    return read(personApiRepositoryProvider).addToAssets(personId, assetIds);
  }

  /// Take the person off [assetIds]; a face of theirs found in the picture stays (reported as kept)
  ///
  /// **NOTE:** This only hits HTTP; the removed faces leave the local DB with the next sync
  Future<({List<String> removed, List<String> kept})> removeFromAssets(String personId, List<String> assetIds) {
    return read(personApiRepositoryProvider).removeFromAssets(personId, assetIds);
  }

  /// For every person on any of [assetIds]: how many of them they are on, and on how many a removal takes them off
  Future<Map<String, ({int count, int removable})>> countOnAssets(List<String> assetIds) {
    return read(personApiRepositoryProvider).getAssetCounts(assetIds);
  }
}
