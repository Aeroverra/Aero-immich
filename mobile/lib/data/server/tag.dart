import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/data/server/api_repository.dart';
import 'package:immich_mobile/domain/models/tag.model.dart';
import 'package:immich_mobile/providers/api.provider.dart';
import 'package:immich_mobile/utils/option.dart';
import 'package:openapi/api.dart';

final tagApiRepositoryProvider = Provider((ref) => TagApiRepository(ref.watch(apiServiceProvider).tagsApi));

class TagApiRepository extends ApiRepository {
  final TagsApi _api;

  const TagApiRepository(this._api);

  /// Apply every tag in [tagIds] to every asset in [assetIds], returning the number of assets successfully tagged
  Future<int> bulkTagAssets(List<String> assetIds, List<String> tagIds) async {
    final response = await _api.bulkTagAssets(TagBulkAssetsDto(assetIds: assetIds, tagIds: tagIds));
    return response?.count ?? 0;
  }

  /// Remove the tag [tagId] from every asset in [assetIds], returning the number of assets successfully untagged
  Future<int> untagAssets(String tagId, List<String> assetIds) async {
    final response = await _api.untagAssets(tagId, BulkIdsDto(ids: assetIds));
    return response?.where((result) => result.success).length ?? 0;
  }

  /// Retrieves all known tags
  Future<List<Tag>> getAll() async {
    final response = await checkNull(_api.getAllTags());
    return response.map(_toTag).toList();
  }

  /// Create the tags named [values], returning the list of successfully created (or pre-existing) tags
  Future<List<Tag>> upsert(List<String> tags) async {
    final response = await checkNull(_api.upsertTags(TagUpsertDto(tags: tags)));
    return response.map(_toTag).toList();
  }

  /// Create the tags named [tags], returning them with their parent, color and hidden flag
  Future<List<TagResponseDto>?> upsertTags(List<String> tags) => _api.upsertTags(TagUpsertDto(tags: tags));

  /// Updates the tag; a [parentId] moves it with its children under that tag, or to the top level with some(null)
  Future<TagResponseDto> updateTag(
    String id, {
    bool? isHidden,
    String? color,
    String? name,
    Option<String?> parentId = const Option.none(),
  }) {
    return checkNull(
      _api.updateTag(
        id,
        TagUpdateDto(
          name: name == null ? const Optional.absent() : Optional.present(name),
          isHidden: isHidden == null ? const Optional.absent() : Optional.present(isHidden),
          color: color == null ? const Optional.absent() : Optional.present(color),
          parentId: parentId.toOptional(),
        ),
      ),
    );
  }

  Future<void> deleteTag(String id) => _api.deleteTag(id);

  /// Ids of [assetIds] the tag was added to
  Future<List<String>> tagAssets(String tagId, List<String> assetIds) async {
    final results = await _api.tagAssets(tagId, BulkIdsDto(ids: assetIds));
    return [
      for (final result in results ?? const <BulkIdResponseDto>[])
        if (result.success) result.id,
    ];
  }

  static Tag _toTag(TagResponseDto dto) => .new(id: dto.id, value: dto.value);
}
