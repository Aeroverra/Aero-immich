import 'dart:async';

import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/data/store.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/services/search.service.dart';
import 'package:immich_mobile/infrastructure/repositories/remote_asset.repository.dart';
import 'package:immich_mobile/models/search/search_filter.model.dart';
import 'package:immich_mobile/providers/infrastructure/db.provider.dart';
import 'package:immich_mobile/providers/infrastructure/search.provider.dart';

final searchPreFilterProvider = NotifierProvider<SearchFilterProvider, SearchFilter?>(SearchFilterProvider.new);

class SearchFilterProvider extends Notifier<SearchFilter?> {
  @override
  SearchFilter? build() {
    return null;
  }

  void setFilter(SearchFilter? filter) {
    state = filter;
  }

  void clear() {
    state = null;
  }
}

class SearchState {
  final List<BaseAsset> assets;
  final int? nextPage;
  final bool isLoading;

  /// Where smart search matched in the videos of [assets] that matched on a sampled frame: the position of that frame
  /// in milliseconds, by remote id
  final Map<String, int> matchedFrames;

  const SearchState({this.assets = const [], this.nextPage = 1, this.isLoading = false, this.matchedFrames = const {}});
}

/// Where smart search matched in a video of the current results, by its remote id. Null when the video matched on its
/// thumbnail or is not in the results.
final searchVideoMatchProvider = Provider.autoDispose.family<Duration?, String>((ref, remoteId) {
  final frameTimestamp = ref.watch(paginatedSearchProvider.select((state) => state.matchedFrames[remoteId]));
  return frameTimestamp == null ? null : Duration(milliseconds: frameTimestamp);
});

final paginatedSearchProvider = StateNotifierProvider<PaginatedSearchNotifier, SearchState>(
  (ref) => PaginatedSearchNotifier(
    ref.watch(searchServiceProvider),
    ref.watch(driftProvider).remoteAssetRepository,
    groupAutoStacks: () => ref.read(Store.userMetadata.preferences()).valueOrNull?.groupAutoStacks ?? true,
  ),
);

class PaginatedSearchNotifier extends StateNotifier<SearchState> {
  final SearchService _searchService;
  final RemoteAssetRepository _remoteAssetRepository;
  final bool Function() _groupAutoStacks;
  final _assetCountController = StreamController<int>.broadcast();

  StreamSubscription<Set<String>>? _deletedIdsSubscription;
  List<BaseAsset> _results = const [];
  int? _nextPage = 1;
  Map<String, int> _matchedFrames = const {};

  /// [groupAutoStacks] says whether automatic stacks show once too; without it they do, like the default preference
  PaginatedSearchNotifier(this._searchService, this._remoteAssetRepository, {bool Function()? groupAutoStacks})
    : _groupAutoStacks = groupAutoStacks ?? (() => true),
      super(const SearchState());

  Stream<int> get assetCount => _assetCountController.stream.distinct();

  Future<void> search(SearchFilter filter) async {
    if (state.nextPage == null || state.isLoading) {
      return;
    }

    state = SearchState(
      assets: state.assets,
      nextPage: state.nextPage,
      isLoading: true,
      matchedFrames: state.matchedFrames,
    );

    final result = await _searchService.search(
      filter,
      state.nextPage!,
      // every stack the search listed so far, also of results deleted since
      shownStackIds: {
        for (final asset in _results)
          if (asset case RemoteAsset(:final stackId?)) stackId,
      },
      groupAutoStacks: _groupAutoStacks(),
    );

    if (!mounted) {
      return;
    }

    if (result == null) {
      state = SearchState(assets: state.assets, nextPage: state.nextPage, matchedFrames: state.matchedFrames);
      return;
    }

    _results = [..._results, ...result.assets];
    _nextPage = result.nextPage;
    _matchedFrames = {..._matchedFrames, ...result.matchedFrames};
    _watchDeletedIds(filter.display.isArchive ? AssetVisibility.archive : AssetVisibility.timeline);
  }

  void clear() {
    unawaited(_deletedIdsSubscription?.cancel());
    _deletedIdsSubscription = null;
    _results = const [];
    _nextPage = 1;
    _matchedFrames = const {};
    _emit(const {});
  }

  void _watchDeletedIds(AssetVisibility visibility) {
    unawaited(_deletedIdsSubscription?.cancel());

    final ids = _results.whereType<RemoteAsset>().map((asset) => asset.id);
    _deletedIdsSubscription = _remoteAssetRepository.watchDeletedAssetIds(ids, visibility).listen(_emit);
  }

  void _emit(Set<String> deletedIds) {
    final visible = deletedIds.isEmpty
        ? _results
        : _results.where((asset) => asset is! RemoteAsset || !deletedIds.contains(asset.id)).toList(growable: false);

    state = SearchState(assets: visible, nextPage: _nextPage, matchedFrames: _matchedFrames);
    _assetCountController.add(visible.length);
  }

  @override
  void dispose() {
    unawaited(_deletedIdsSubscription?.cancel());
    unawaited(_assetCountController.close());
    super.dispose();
  }
}
