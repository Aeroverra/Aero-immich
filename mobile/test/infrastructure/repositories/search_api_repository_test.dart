import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/models/person.model.dart';
import 'package:immich_mobile/domain/models/tag.model.dart';
import 'package:immich_mobile/infrastructure/repositories/search_api.repository.dart';
import 'package:immich_mobile/models/search/search_filter.model.dart';
import 'package:mocktail/mocktail.dart';
import 'package:openapi/api.dart' hide SearchFilter;

class _MockSearchApi extends Mock implements SearchApi {}

void main() {
  late _MockSearchApi api;
  late SearchApiRepository repo;

  const filter = SearchFilter(
    people: {},
    location: SearchLocationFilter(),
    camera: SearchCameraFilter(),
    date: SearchDateFilter(),
    rating: SearchRatingFilter(),
    display: SearchDisplayFilters(isNotInAlbum: false, isArchive: false, isFavorite: false, hasNoTags: false),
    mediaType: AssetType.other,
  );

  setUpAll(() {
    registerFallbackValue(MetadataSearchDto());
    registerFallbackValue(SmartSearchDto());
  });

  setUp(() {
    api = _MockSearchApi();
    repo = SearchApiRepository(api);
    when(
      () => api.searchAssets(
        any(),
        key: any(named: 'key'),
        slug: any(named: 'slug'),
        abortTrigger: any(named: 'abortTrigger'),
      ),
    ).thenAnswer((_) async => null);
    when(() => api.searchSmart(any(), abortTrigger: any(named: 'abortTrigger'))).thenAnswer((_) async => null);
  });

  MetadataSearchDto sentMetadata() => verify(
    () => api.searchAssets(
      captureAny(),
      key: any(named: 'key'),
      slug: any(named: 'slug'),
      abortTrigger: any(named: 'abortTrigger'),
    ),
  ).captured.single;

  SmartSearchDto sentSmart() =>
      verify(() => api.searchSmart(captureAny(), abortTrigger: any(named: 'abortTrigger'))).captured.single;

  group('metadata search', () {
    test('omits isPrivate when the private filter is all', () async {
      await repo.search(filter, 1);

      expect(sentMetadata().isPrivate.isPresent, isFalse);
    });

    test('sends isPrivate true for only private', () async {
      await repo.search(filter.copyWith(private: SearchPrivateFilter.onlyPrivate), 1);

      expect(sentMetadata().isPrivate, const Optional<bool?>.present(true));
    });

    test('sends isPrivate false for not private', () async {
      await repo.search(filter.copyWith(private: SearchPrivateFilter.notPrivate), 1);

      expect(sentMetadata().isPrivate, const Optional<bool?>.present(false));
    });
  });

  group('excluded tags', () {
    const work = Tag(id: 'work', value: 'Work');
    const holiday = Tag(id: 'holiday', value: 'Holiday');

    test('sends excluded tags next to the included ones, for both searches', () async {
      final tagged = filter.copyWith(tags: {work}, excludeTags: {holiday});

      await repo.search(tagged, 1);
      await repo.search(tagged.copyWith(context: 'sunset'), 1);

      expect(sentMetadata().excludeTagIds.value, ['holiday']);
      expect(sentSmart().excludeTagIds.value, ['holiday']);
    });

    test('omits excluded tags when there are none or the search is for untagged assets', () async {
      await repo.search(filter.copyWith(excludeTags: {}), 1);
      expect(sentMetadata().excludeTagIds.isPresent, isFalse);

      final untagged = filter.copyWith(excludeTags: {holiday}, display: filter.display.copyWith(hasNoTags: true));
      await repo.search(untagged, 1);
      expect(sentMetadata().excludeTagIds.isPresent, isFalse);
    });
  });

  group('video length', () {
    test('sends the bounds that are set and leaves the others out', () async {
      await repo.search(filter.copyWith(minDuration: 30000), 1);
      await repo.search(filter.copyWith(context: 'sunset', minDuration: 30000, maxDuration: 300000), 1);

      final metadata = sentMetadata();
      expect(metadata.minDuration, const Optional<int?>.present(30000));
      expect(metadata.maxDuration.isPresent, isFalse);
      final smart = sentSmart();
      expect(smart.minDuration, const Optional<int?>.present(30000));
      expect(smart.maxDuration, const Optional<int?>.present(300000));
    });
  });

  group('albums', () {
    test('sends the albums to search in and the ones to leave out, for both searches', () async {
      final albums = filter.copyWith(albumIds: ['trip'], excludeAlbumIds: ['work', 'receipts']);

      await repo.search(albums, 1);
      await repo.search(albums.copyWith(context: 'sunset'), 1);

      final metadata = sentMetadata();
      expect(metadata.albumIds.value, ['trip']);
      expect(metadata.excludeAlbumIds.value, ['work', 'receipts']);
      final smart = sentSmart();
      expect(smart.albumIds.value, ['trip']);
      expect(smart.excludeAlbumIds.value, ['work', 'receipts']);
    });

    test('leaves both out when no album is picked, never sending null', () async {
      await repo.search(filter.copyWith(albumIds: [], excludeAlbumIds: []), 1);
      await repo.search(filter.copyWith(context: 'sunset'), 1);

      final metadata = sentMetadata();
      expect(metadata.albumIds.isPresent, isFalse);
      expect(metadata.excludeAlbumIds.isPresent, isFalse);
      final smart = sentSmart();
      expect(smart.albumIds.isPresent, isFalse);
      expect(smart.excludeAlbumIds.isPresent, isFalse);
    });

    test('leaves the albums out while searching for assets outside every album', () async {
      final notInAlbum = filter.copyWith(
        albumIds: ['trip'],
        excludeAlbumIds: ['work'],
        display: filter.display.copyWith(isNotInAlbum: true),
      );

      await repo.search(notInAlbum, 1);

      final metadata = sentMetadata();
      expect(metadata.isNotInAlbum, const Optional<bool?>.present(true));
      expect(metadata.albumIds.isPresent, isFalse);
      expect(metadata.excludeAlbumIds.isPresent, isFalse);
    });
  });

  group('upload date', () {
    final after = DateTime(2024, 3, 1);
    final before = DateTime(2024, 3, 31, 23, 59, 59, 999);

    test('sends the upload date bounds next to the taken date, for both searches', () async {
      final uploaded = filter.copyWith(
        date: SearchDateFilter(takenAfter: DateTime(2020)),
        uploaded: SearchUploadDateFilter(uploadedAfter: after, uploadedBefore: before),
      );

      await repo.search(uploaded, 1);
      await repo.search(uploaded.copyWith(context: 'sunset'), 1);

      final metadata = sentMetadata();
      expect(metadata.uploadedAfter.value, after);
      expect(metadata.uploadedBefore.value, before);
      expect(metadata.takenAfter.value, DateTime(2020));
      final smart = sentSmart();
      expect(smart.uploadedAfter.value, after);
      expect(smart.uploadedBefore.value, before);
    });

    test('sends only the bound that is set', () async {
      await repo.search(filter.copyWith(uploaded: SearchUploadDateFilter(uploadedAfter: after)), 1);

      final metadata = sentMetadata();
      expect(metadata.uploadedAfter.value, after);
      expect(metadata.uploadedBefore.isPresent, isFalse);
    });

    test('leaves the upload date out when it is not set', () async {
      await repo.search(filter, 1);
      await repo.search(filter.copyWith(context: 'sunset'), 1);

      final metadata = sentMetadata();
      expect(metadata.uploadedAfter.isPresent, isFalse);
      expect(metadata.uploadedBefore.isPresent, isFalse);
      final smart = sentSmart();
      expect(smart.uploadedAfter.isPresent, isFalse);
      expect(smart.uploadedBefore.isPresent, isFalse);
    });
  });

  group('people and faces', () {
    const ann = Person(id: 'ann', name: 'Ann');

    test('sends both sides of the face options with the people, for both searches', () async {
      final picked = filter.copyWith(people: {ann}, onlyPeople: false, hasNamedFaces: true, hasUnnamedFaces: false);

      await repo.search(picked, 1);
      await repo.search(picked.copyWith(context: 'sunset'), 1);

      final metadata = sentMetadata();
      expect(metadata.personIds.value, ['ann']);
      expect(metadata.onlyPersonIds, const Optional<bool?>.present(false));
      expect(metadata.hasNamedFaces, const Optional<bool?>.present(true));
      expect(metadata.hasUnnamedFaces, const Optional<bool?>.present(false));
      expect(metadata.hasPeople.isPresent, isFalse);
      final smart = sentSmart();
      expect(smart.personIds.value, ['ann']);
      expect(smart.onlyPersonIds, const Optional<bool?>.present(false));
      expect(smart.hasNamedFaces, const Optional<bool?>.present(true));
      expect(smart.hasUnnamedFaces, const Optional<bool?>.present(false));
    });

    test('leaves only these people out without people', () async {
      await repo.search(filter.copyWith(onlyPeople: true), 1);

      expect(sentMetadata().onlyPersonIds.isPresent, isFalse);
    });

    test('sends no people alone, setting everything else aside', () async {
      await repo.search(
        filter.copyWith(people: {ann}, onlyPeople: true, hasUnnamedFaces: true, hasNamedFaces: true, hasPeople: false),
        1,
      );

      final metadata = sentMetadata();
      expect(metadata.hasPeople, const Optional<bool?>.present(false));
      expect(metadata.personIds.value, isEmpty);
      expect(metadata.onlyPersonIds.isPresent, isFalse);
      expect(metadata.hasNamedFaces.isPresent, isFalse);
      expect(metadata.hasUnnamedFaces.isPresent, isFalse);
    });

    test('sets the people aside for no named people but keeps unnamed faces', () async {
      await repo.search(
        filter.copyWith(people: {ann}, onlyPeople: true, hasNamedFaces: false, hasUnnamedFaces: true),
        1,
      );

      final metadata = sentMetadata();
      expect(metadata.personIds.value, isEmpty);
      expect(metadata.onlyPersonIds.isPresent, isFalse);
      expect(metadata.hasNamedFaces, const Optional<bool?>.present(false));
      expect(metadata.hasUnnamedFaces, const Optional<bool?>.present(true));
    });

    test('sends the left out people next to the picked ones, for both searches', () async {
      const bob = Person(id: 'bob', name: 'Bob');
      final picked = filter.copyWith(people: {ann}, excludedPeople: {bob});

      await repo.search(picked, 1);
      await repo.search(picked.copyWith(context: 'sunset'), 1);

      final metadata = sentMetadata();
      expect(metadata.personIds.value, ['ann']);
      expect(metadata.excludePersonIds.value, ['bob']);
      expect(sentSmart().excludePersonIds.value, ['bob']);
    });

    test('leaves the left out people out when there are none or they do not apply, never sending null', () async {
      const bob = Person(id: 'bob', name: 'Bob');

      await repo.search(filter, 1);
      expect(sentMetadata().excludePersonIds.isPresent, isFalse);

      await repo.search(filter.copyWith(excludedPeople: {bob}, hasPeople: false), 1);
      expect(sentMetadata().excludePersonIds.isPresent, isFalse);

      await repo.search(filter.copyWith(excludedPeople: {bob}, hasNamedFaces: false), 1);
      expect(sentMetadata().excludePersonIds.isPresent, isFalse);
    });

    test('counts left out people as a filter', () {
      const bob = Person(id: 'bob', name: 'Bob');

      expect(filter.isEmpty, isTrue);
      expect(filter.copyWith(excludedPeople: {bob}).isEmpty, isFalse);
    });
  });

  group('smart search', () {
    final smartFilter = filter.copyWith(context: 'sunset');

    test('omits isPrivate when the private filter is all', () async {
      await repo.search(smartFilter, 1);

      expect(sentSmart().isPrivate.isPresent, isFalse);
    });

    test('sends isPrivate true for only private', () async {
      await repo.search(smartFilter.copyWith(private: SearchPrivateFilter.onlyPrivate), 1);

      expect(sentSmart().isPrivate, const Optional<bool?>.present(true));
    });

    test('sends isPrivate false for not private', () async {
      await repo.search(smartFilter.copyWith(private: SearchPrivateFilter.notPrivate), 1);

      expect(sentSmart().isPrivate, const Optional<bool?>.present(false));
    });
  });
}
