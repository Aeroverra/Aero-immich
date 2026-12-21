import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/domain/models/album/album.model.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/models/custom_view.model.dart';
import 'package:immich_mobile/domain/services/search.service.dart';
import 'package:immich_mobile/models/search/search_filter.model.dart';
import 'package:immich_mobile/presentation/pages/search/paginated_search.provider.dart';
import 'package:immich_mobile/presentation/pages/search/search.page.dart';
import 'package:immich_mobile/providers/custom_view.provider.dart';
import 'package:immich_mobile/providers/infrastructure/album.provider.dart';
import 'package:immich_mobile/providers/infrastructure/db.provider.dart';
import 'package:immich_mobile/providers/infrastructure/remote_album.provider.dart';
import 'package:immich_mobile/providers/infrastructure/search.provider.dart';
import 'package:immich_mobile/providers/private_mode.provider.dart';
import 'package:immich_mobile/providers/server_info.provider.dart';
import 'package:mocktail/mocktail.dart';

import '../../unit/factories/remote_album_factory.dart';
import '../../unit/presentation/presentation_context.dart';

/// Server info whose features arrive after the page is built, like on a slow or late connection
class DelayedServerInfoNotifier extends ServerInfoNotifier {
  DelayedServerInfoNotifier(super.serverInfoService);

  void enableSmartSearch() => state = state.copyWith(serverFeatures: state.serverFeatures.copyWith(smartSearch: true));
}

class _MockSearchService extends Mock implements SearchService {}

/// The user's albums without a database behind them
class _FakeRemoteAlbumNotifier extends RemoteAlbumNotifier {
  _FakeRemoteAlbumNotifier(this._albums);

  final List<RemoteAlbum> _albums;

  @override
  RemoteAlbumState build() => RemoteAlbumState(albums: _albums);

  @override
  Future<void> refresh() async {}
}

/// Flips the session state without talking to the server
class _TestPrivateModeNotifier extends PrivateModeNotifier {
  _TestPrivateModeNotifier(super.ref, {required bool enabled}) {
    state = enabled;
  }

  void set(bool enabled) => state = enabled;

  @override
  Future<void> refresh() async {}
}

/// The custom view a test switches to; none by default
final _appliedView = StateProvider<CustomView?>((ref) => null);

/// The page reads the custom view providers, which hang off the server info and private mode these tests override in
/// a nested scope, so they are overridden there too: no switcher, and the applied view follows [_appliedView]. Pushed
/// from a listener like the private mode below, so the page's reaction (a new search) does not run in a build.
final _customViewOverrides = [
  customViewsSupportedProvider.overrideWithValue(false),
  switchableViewsProvider.overrideWithValue(const <CustomView>[]),
  appliedViewProvider.overrideWith((ref) {
    ref.listen(_appliedView, (_, view) => ref.state = view);
    return ref.read(_appliedView);
  }),
];

void main() {
  late PresentationContext context;

  setUpAll(() {
    registerFallbackValue(
      const SearchFilter(
        people: {},
        location: SearchLocationFilter(),
        camera: SearchCameraFilter(),
        date: SearchDateFilter(),
        rating: SearchRatingFilter(),
        display: SearchDisplayFilters(isNotInAlbum: false, isArchive: false, isFavorite: false, hasNoTags: false),
        mediaType: AssetType.other,
      ),
    );
  });

  setUp(() async => context = await PresentationContext.create());

  tearDown(() async => context.dispose());

  final contextSearchIcon = find.byIcon(Icons.image_search_rounded);
  final filenameSearchIcon = find.byIcon(Icons.abc_rounded);

  Future<DelayedServerInfoNotifier> pumpSearchPage(WidgetTester tester) async {
    final serverInfo = DelayedServerInfoNotifier(context.service.serverInfo);
    await tester.pumpTestWidget(
      context,
      const SearchPage(),
      overrides: [serverInfoProvider.overrideWith((ref) => serverInfo), ..._customViewOverrides],
    );
    return serverInfo;
  }

  testWidgets('uses context search once smart search is reported by the server', (tester) async {
    final serverInfo = await pumpSearchPage(tester);
    expect(filenameSearchIcon, findsOneWidget);

    serverInfo.enableSmartSearch();
    await tester.pumpAndSettle();

    expect(contextSearchIcon, findsOneWidget);
    expect(filenameSearchIcon, findsNothing);
  });

  testWidgets('keeps the search type selected by the user', (tester) async {
    final serverInfo = await pumpSearchPage(tester);

    await tester.tap(find.byIcon(Icons.more_vert_rounded));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.text_snippet_outlined));
    await tester.pumpAndSettle();

    serverInfo.enableSmartSearch();
    await tester.pumpAndSettle();

    expect(find.byIcon(Icons.text_snippet_outlined), findsOneWidget);
    expect(contextSearchIcon, findsNothing);
  });

  testWidgets('the filter chips stay put when dragged up and down', (tester) async {
    await pumpSearchPage(tester);
    final chipList = find.byKey(const Key('search_filter_chip_list'));
    final top = tester.getTopLeft(chipList).dy;

    // inside the vertical scroll view a drag on them scrolled them away, and the result grid never gave them back
    expect(
      find.ancestor(of: chipList, matching: find.byWidgetPredicate((w) => w is Scrollable && w.axis == Axis.vertical)),
      findsNothing,
    );
    await tester.drag(chipList, const Offset(0, -300));
    await tester.pumpAndSettle();
    expect(tester.getTopLeft(chipList).dy, top);
  });

  group('private mode', () {
    late _MockSearchService searchService;
    late _TestPrivateModeNotifier privateMode;

    final privateChip = find.byKey(const Key('private_chip'));
    final suggestions = find.text('Search for your photos and videos');

    setUp(() {
      searchService = _MockSearchService();
      when(() => searchService.search(any(), any())).thenAnswer((_) async => null);
    });

    Future<void> pumpPrivateSearchPage(WidgetTester tester, {required bool privateModeEnabled}) async {
      // Wide enough that every filter chip in the horizontal list is laid out
      tester.view.physicalSize = const Size(1600, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);

      await tester.pumpTestWidget(
        context,
        const SearchPage(),
        overrides: [
          privateModeProvider.overrideWith(
            (ref) => privateMode = _TestPrivateModeNotifier(ref, enabled: privateModeEnabled),
          ),
          // the context pins the state to a value, follow the notifier so it can be flipped. Pushed from a listener,
          // as a watch in this nested scope would only recompute while the scope rebuilds, where the page's reaction
          // (clearing the search) may not modify providers
          isPrivateModeProvider.overrideWith((ref) {
            ref.listen(privateModeProvider, (_, enabled) => ref.state = enabled);
            return ref.read(privateModeProvider);
          }),
          serverInfoProvider.overrideWith((ref) => ServerInfoNotifier(context.service.serverInfo)),
          searchServiceProvider.overrideWithValue(searchService),
          paginatedSearchProvider.overrideWith(
            (ref) => PaginatedSearchNotifier(searchService, ref.watch(driftProvider).remoteAssetRepository),
          ),
          ..._customViewOverrides,
        ],
      );
    }

    testWidgets('private chip is absent while private mode is off', (tester) async {
      await pumpPrivateSearchPage(tester, privateModeEnabled: false);

      expect(find.byKey(const Key('media_type_chip')), findsOneWidget);
      expect(privateChip, findsNothing);
    });

    testWidgets('private chip shows while private mode is on', (tester) async {
      await pumpPrivateSearchPage(tester, privateModeEnabled: true);

      expect(privateChip, findsOneWidget);
      expect(find.descendant(of: privateChip, matching: find.text('Private')), findsOneWidget);
    });

    testWidgets('turning private mode off clears the private filter and searches again', (tester) async {
      await pumpPrivateSearchPage(tester, privateModeEnabled: true);

      await tester.tap(privateChip);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('private_only')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('search_filter_apply')));
      await tester.pumpAndSettle();

      final sent = verify(() => searchService.search(captureAny(), 1)).captured.single as SearchFilter;
      expect(sent.private, SearchPrivateFilter.onlyPrivate);
      expect(find.descendant(of: privateChip, matching: find.text('Only private')), findsOneWidget);
      expect(suggestions, findsNothing);

      privateMode.set(false);
      await tester.pumpAndSettle();

      // The filter is empty again, so the page is back to its suggestions instead of stale private results
      expect(privateChip, findsNothing);
      expect(suggestions, findsOneWidget);
      verifyNever(() => searchService.search(any(), any()));

      privateMode.set(true);
      await tester.pumpAndSettle();

      expect(privateChip, findsOneWidget);
      expect(find.descendant(of: privateChip, matching: find.text('Private')), findsOneWidget);
      expect(find.descendant(of: privateChip, matching: find.text('Only private')), findsNothing);
    });

    testWidgets('switching the custom view searches again with the same filter', (tester) async {
      await pumpPrivateSearchPage(tester, privateModeEnabled: true);
      final container = ProviderScope.containerOf(tester.element(find.byType(SearchPage)));

      // nothing to search yet, so a switch has nothing to refresh
      container.read(_appliedView.notifier).state = const CustomView(id: 'gym', ownerId: 'me', name: 'Gym');
      await tester.pumpAndSettle();
      verifyNever(() => searchService.search(any(), any()));

      await tester.tap(privateChip);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('private_only')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('search_filter_apply')));
      await tester.pumpAndSettle();
      final first = verify(() => searchService.search(captureAny(), 1)).captured.single as SearchFilter;

      container.read(_appliedView.notifier).state = const CustomView(id: 'family', ownerId: 'me', name: 'Family');
      await tester.pumpAndSettle();

      final again = verify(() => searchService.search(captureAny(), 1)).captured.single as SearchFilter;
      expect(again, first);
    });
  });

  group('album and upload date filters', () {
    late _MockSearchService searchService;

    final suggestions = find.text('Search for your photos and videos');

    setUp(() {
      searchService = _MockSearchService();
      when(() => searchService.search(any(), any())).thenAnswer((_) async => null);
    });

    Future<void> pumpFilterSearchPage(WidgetTester tester) async {
      // Wide enough that every filter chip in the horizontal list is laid out
      tester.view.physicalSize = const Size(1600, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);

      final me = context.currentUser.id;
      await tester.pumpTestWidget(
        context,
        const SearchPage(),
        overrides: [
          serverInfoProvider.overrideWith((ref) => ServerInfoNotifier(context.service.serverInfo)),
          searchServiceProvider.overrideWithValue(searchService),
          paginatedSearchProvider.overrideWith(
            (ref) => PaginatedSearchNotifier(searchService, ref.watch(driftProvider).remoteAssetRepository),
          ),
          remoteAlbumProvider.overrideWith(
            () => _FakeRemoteAlbumNotifier([
              RemoteAlbumFactory.create(id: 'trip', name: 'Trip', ownerId: me),
              RemoteAlbumFactory.create(id: 'work', name: 'Work', ownerId: me),
            ]),
          ),
          ..._customViewOverrides,
        ],
      );
    }

    SearchFilter sentFilter() => verify(() => searchService.search(captureAny(), 1)).captured.last as SearchFilter;

    testWidgets('the albums chip searches in the picked albums and leaves out the others', (tester) async {
      await pumpFilterSearchPage(tester);
      final albumChip = find.byKey(const Key('album_chip'));

      await tester.tap(albumChip);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Trip'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Not in these albums'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Work'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('search_filter_apply')));
      await tester.pumpAndSettle();

      final sent = sentFilter();
      expect(sent.albumIds, ['trip']);
      expect(sent.excludeAlbumIds, ['work']);
      expect(find.descendant(of: albumChip, matching: find.text('Trip · Not in Work')), findsOneWidget);

      await tester.tap(albumChip);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Clear'));
      await tester.pumpAndSettle();

      // nothing else is set, so the page is back to its suggestions
      expect(suggestions, findsOneWidget);
      expect(find.descendant(of: albumChip, matching: find.text('Albums')), findsOneWidget);
    });

    testWidgets('the uploaded chip searches from the start of the first day to the end of the last', (tester) async {
      await pumpFilterSearchPage(tester);
      final uploadedChip = find.byKey(const Key('uploaded_chip'));

      await tester.tap(uploadedChip);
      await tester.pumpAndSettle();
      expect(find.textContaining('Google Photos'), findsOneWidget);
      await tester.tap(find.text('Last month'));
      await tester.pumpAndSettle();

      final now = DateTime.now();
      final sent = sentFilter();
      expect(sent.uploaded.uploadedAfter, DateTime(now.year, now.month - 1, 1));
      expect(sent.uploaded.uploadedBefore, DateTime(now.year, now.month, now.day, 23, 59, 59, 999));
      expect(sent.date, const SearchDateFilter());
      expect(
        find.descendant(of: uploadedChip, matching: find.textContaining(RegExp(r'^Uploaded\W*Last month$'))),
        findsOneWidget,
      );
    });
  });
}
