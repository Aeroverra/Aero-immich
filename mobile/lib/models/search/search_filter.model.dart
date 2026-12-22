import 'package:freezed_annotation/freezed_annotation.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/models/person.model.dart';
import 'package:immich_mobile/domain/models/tag.model.dart';
import 'package:immich_mobile/utils/option.dart';

part 'search_filter.model.freezed.dart';

@freezed
abstract class SearchLocationFilter with _$SearchLocationFilter {
  const SearchLocationFilter._();

  const factory SearchLocationFilter({String? country, String? state, String? city}) = _SearchLocationFilter;
}

@freezed
abstract class SearchCameraFilter with _$SearchCameraFilter {
  const SearchCameraFilter._();

  const factory SearchCameraFilter({String? make, String? model}) = _SearchCameraFilter;
}

@freezed
abstract class SearchDateFilter with _$SearchDateFilter {
  const SearchDateFilter._();

  const factory SearchDateFilter({DateTime? takenBefore, DateTime? takenAfter}) = _SearchDateFilter;
}

/// Upload date bounds: the Google Photos upload time for assets imported from Google Photos, else the Immich upload time
@freezed
abstract class SearchUploadDateFilter with _$SearchUploadDateFilter {
  const factory SearchUploadDateFilter({DateTime? uploadedAfter, DateTime? uploadedBefore}) = _SearchUploadDateFilter;
}

@freezed
abstract class SearchRatingFilter with _$SearchRatingFilter {
  const SearchRatingFilter._();

  /// [rating]: none = no filter; some(null) = filter for unrated; some(1-5) = filter for that rating
  // TODO(agg23): Switch to enum
  const factory SearchRatingFilter({@Default(Option.none()) Option<int?> rating}) = _SearchRatingFilter;
}

@freezed
abstract class SearchDisplayFilters with _$SearchDisplayFilters {
  const factory SearchDisplayFilters({
    required bool isNotInAlbum,
    required bool isArchive,
    required bool isFavorite,
    required bool hasNoTags,
  }) = _SearchDisplayFilters;
}

/// Which private assets a search returns; only meaningful while the session's private mode is on
enum SearchPrivateFilter {
  all,
  onlyPrivate,
  notPrivate;

  /// The `isPrivate` value the search DTOs expect: null = no filter, true = only private, false = exclude private
  bool? get isPrivate => switch (this) {
    SearchPrivateFilter.all => null,
    SearchPrivateFilter.onlyPrivate => true,
    SearchPrivateFilter.notPrivate => false,
  };
}

@freezed
abstract class SearchFilter with _$SearchFilter {
  const SearchFilter._();

  const factory SearchFilter({
    String? context,
    String? filename,
    String? description,
    String? ocr,
    String? language,
    String? assetId,
    Set<Tag>? tags,
    // photos with any of these tags (or their child tags) are left out
    Set<Tag>? excludeTags,
    // video length bounds in milliseconds; either one keeps the search to videos
    int? minDuration,
    int? maxDuration,
    // only assets in all of these albums, whoever added them
    List<String>? albumIds,
    // assets in any of these albums are left out
    List<String>? excludeAlbumIds,
    required Set<Person> people,
    // photos that show any of these people are left out
    @Default({}) Set<Person> excludedPeople,
    // with people picked: true = nobody else in the photo, false = someone else too; faces without a name count
    bool? onlyPeople,
    // true = photos with a face, false = without any (the picked people and other face options do not apply)
    bool? hasPeople,
    // true = someone named in the photo, false = nobody named, faces or not (the picked people do not apply)
    bool? hasNamedFaces,
    // true = a face nobody has named, false = no such face
    bool? hasUnnamedFaces,
    required SearchLocationFilter location,
    required SearchCameraFilter camera,
    required SearchDateFilter date,
    required SearchRatingFilter rating,
    required SearchDisplayFilters display,
    required AssetType mediaType,
    @Default(SearchPrivateFilter.all) SearchPrivateFilter private,
    @Default(SearchUploadDateFilter()) SearchUploadDateFilter uploaded,
  }) = _SearchFilter;

  bool get isEmpty {
    return (context == null || (context != null && context!.isEmpty)) &&
        (filename == null || (filename!.isEmpty)) &&
        (description == null || (description!.isEmpty)) &&
        (assetId == null || (assetId!.isEmpty)) &&
        (ocr == null || (ocr!.isEmpty)) &&
        (tags?.isEmpty ?? true) &&
        (excludeTags?.isEmpty ?? true) &&
        minDuration == null &&
        maxDuration == null &&
        (albumIds ?? []).isEmpty &&
        (excludeAlbumIds ?? []).isEmpty &&
        people.isEmpty &&
        excludedPeople.isEmpty &&
        hasPeople == null &&
        hasNamedFaces == null &&
        hasUnnamedFaces == null &&
        location.country == null &&
        location.state == null &&
        location.city == null &&
        camera.make == null &&
        camera.model == null &&
        date.takenBefore == null &&
        date.takenAfter == null &&
        uploaded.uploadedAfter == null &&
        uploaded.uploadedBefore == null &&
        display.isNotInAlbum == false &&
        display.isArchive == false &&
        display.isFavorite == false &&
        display.hasNoTags == false &&
        rating.rating.isNone &&
        mediaType == AssetType.other &&
        private == SearchPrivateFilter.all;
  }
}
