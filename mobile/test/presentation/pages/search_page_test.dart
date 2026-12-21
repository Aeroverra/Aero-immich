import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/services/search.service.dart';
import 'package:immich_mobile/models/search/search_filter.model.dart';
import 'package:immich_mobile/presentation/pages/search/paginated_search.provider.dart';
import 'package:immich_mobile/presentation/pages/search/search.page.dart';
import 'package:immich_mobile/providers/infrastructure/db.provider.dart';
import 'package:immich_mobile/providers/infrastructure/search.provider.dart';
import 'package:immich_mobile/providers/private_mode.provider.dart';
import 'package:immich_mobile/providers/server_info.provider.dart';
import 'package:mocktail/mocktail.dart';

import '../../unit/presentation/presentation_context.dart';

/// Server info whose features arrive after the page is built, like on a slow or late connection
class DelayedServerInfoNotifier extends ServerInfoNotifier {
  DelayedServerInfoNotifier(super.serverInfoService);

  void enableSmartSearch() => state = state.copyWith(serverFeatures: state.serverFeatures.copyWith(smartSearch: true));
}

class _MockSearchService extends Mock implements SearchService {}

/// Flips the session state without talking to the server
class _TestPrivateModeNotifier extends PrivateModeNotifier {
  _TestPrivateModeNotifier(super.ref, {required bool enabled}) {
    state = enabled;
  }

  void set(bool enabled) => state = enabled;

  @override
  Future<void> refresh() async {}
}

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
      overrides: [serverInfoProvider.overrideWith((ref) => serverInfo)],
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
  });
}
