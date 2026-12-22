import 'package:flutter/foundation.dart';
import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/data/server/api_repository.dart';
import 'package:immich_mobile/providers/api.provider.dart';
import 'package:openapi/api.dart';

final faceApiRepositoryProvider = Provider((ref) => FaceApiRepository(ref.watch(apiServiceProvider).facesApi));

class FaceApiRepository extends ApiRepository {
  final FacesApi _api;

  const FaceApiRepository(this._api);

  /// Positions in milliseconds of the sampled video frames each person was detected in within [assetId], keyed by
  /// person id
  Future<Map<String, List<int>>> getVideoFrameTimestamps(String assetId) async {
    final faces = await _api.getFaces(assetId);
    return groupFaceTimestampsByPerson(faces ?? const []);
  }
}

/// Groups the video frame positions (in milliseconds) where each person was seen.
///
/// Only faces detected in a sampled video frame (non-null frameTimestamp) that are assigned to a person are included.
/// Timestamps are distinct and sorted ascending.
@visibleForTesting
Map<String, List<int>> groupFaceTimestampsByPerson(Iterable<AssetFaceResponseDto> faces) {
  final grouped = <String, Set<int>>{};
  for (final face in faces) {
    final personId = face.person?.id;
    final timestamp = face.frameTimestamp.orElse(null);
    if (personId == null || timestamp == null) {
      continue;
    }
    grouped.putIfAbsent(personId, () => <int>{}).add(timestamp);
  }
  return {for (final entry in grouped.entries) entry.key: entry.value.toList()..sort()};
}
