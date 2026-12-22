import 'package:auto_route/auto_route.dart';
import 'package:hooks_riverpod/hooks_riverpod.dart';
import 'package:immich_mobile/data/store.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/models/memory.model.dart';
import 'package:immich_mobile/domain/models/private_mode.model.dart';
import 'package:immich_mobile/domain/models/user.model.dart';
import 'package:immich_mobile/domain/services/asset.service.dart' as beta_asset_service;
import 'package:immich_mobile/domain/services/memory.service.dart';
import 'package:immich_mobile/domain/services/remote_album.service.dart';
import 'package:immich_mobile/domain/services/timeline.service.dart';
import 'package:immich_mobile/presentation/widgets/asset_viewer/asset_viewer.page.dart';
import 'package:immich_mobile/providers/infrastructure/album.provider.dart';
import 'package:immich_mobile/providers/infrastructure/asset.provider.dart' as beta_asset_provider;
import 'package:immich_mobile/providers/infrastructure/db.provider.dart';
import 'package:immich_mobile/providers/infrastructure/timeline.provider.dart';
import 'package:immich_mobile/providers/private_mode.provider.dart';
import 'package:immich_mobile/providers/user.provider.dart';
import 'package:immich_mobile/routing/router.dart';

final deepLinkServiceProvider = Provider(
  (ref) => DeepLinkService(
    ref.watch(timelineFactoryProvider),
    ref.watch(beta_asset_provider.assetServiceProvider),
    ref.watch(remoteAlbumServiceProvider),
    MemoryService(ref.watch(driftProvider).memoryRepository),
    ref.watch(currentUserProvider),
    ref.watch(privateModeFilterProvider),
  ),
);

class DeepLinkService {
  final TimelineFactory _betaTimelineFactory;
  final beta_asset_service.AssetService _betaAssetService;
  final RemoteAlbumService _betaRemoteAlbumService;
  final MemoryService _betaMemoryService;

  final UserDto? _currentUser;
  final PrivateModeFilter _privateFilter;

  const DeepLinkService(
    this._betaTimelineFactory,
    this._betaAssetService,
    this._betaRemoteAlbumService,
    this._betaMemoryService,
    this._currentUser, [
    this._privateFilter = PrivateModeFilter.off,
  ]);

  Future<PageRouteInfo?> handleScheme(PlatformDeepLink link, WidgetRef ref) async {
    // get everything after the scheme, since Uri cannot parse path
    final intent = link.uri.host;
    final queryParams = link.uri.queryParameters;

    return switch (intent) {
      "memory" => await _buildMemoryDeepLink(queryParams['id']),
      "asset" => await _buildAssetDeepLink(queryParams['id'] ?? '', ref),
      "album" => await _buildAlbumDeepLink(queryParams['id'] ?? ''),
      "people" => await _buildPeopleDeepLink(queryParams['id'] ?? '', ref),
      "activity" => await _buildActivityDeepLink(queryParams['albumId'] ?? ''),
      _ => null,
    };
  }

  Future<PageRouteInfo?> handleMyImmichApp(PlatformDeepLink link, WidgetRef ref) async {
    final path = link.uri.path;

    const uuidRegex = r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
    final assetRegex = RegExp('/photos/($uuidRegex)');
    final albumRegex = RegExp('/albums/($uuidRegex)');
    final peopleRegex = RegExp('/people/($uuidRegex)');

    if (assetRegex.hasMatch(path)) {
      final assetId = assetRegex.firstMatch(path)?.group(1) ?? '';
      // /albums/<albumId>/photos/<assetId> links carry the album context,
      // which drives the like/comment UI in the viewer
      final albumId = albumRegex.firstMatch(path)?.group(1);
      return _buildAssetDeepLink(assetId, ref, albumId: albumId);
    }
    if (albumRegex.hasMatch(path)) {
      final albumId = albumRegex.firstMatch(path)?.group(1) ?? '';
      return _buildAlbumDeepLink(albumId);
    }
    if (peopleRegex.hasMatch(path)) {
      final peopleId = peopleRegex.firstMatch(path)?.group(1) ?? '';
      return _buildPeopleDeepLink(peopleId, ref);
    }

    return null;
  }

  Future<PageRouteInfo?> _buildMemoryDeepLink(String? memoryId) async {
    List<Memory> memories = [];

    if (memoryId == null) {
      if (_currentUser == null) {
        return null;
      }

      memories = await _betaMemoryService.getMemoryLane(_currentUser.id, privateFilter: _privateFilter);
    } else {
      final memory = await _betaMemoryService.get(memoryId, privateFilter: _privateFilter);
      if (memory != null) {
        memories = [memory];
      }
    }

    if (memories.isEmpty) {
      return null;
    }

    return MemoryRoute(memories: memories, memoryIndex: 0);
  }

  Future<PageRouteInfo?> _buildAssetDeepLink(String assetId, WidgetRef ref, {String? albumId}) async {
    final asset = await _betaAssetService.getRemoteAsset(assetId);
    // a locked folder asset never opens by link
    if (asset != null && asset.isLocked) {
      return null;
    }

    if (asset != null && await _betaAssetService.isRemoteAssetVisible(assetId, _privateFilter)) {
      return buildAssetViewerRoute(asset, ref, albumId: albumId);
    }

    // private while private mode is off, or hidden by the applied view: ask for the PIN or a view that shows it. While
    // private mode is off a missing asset asks too, so the prompt never tells a private asset from a missing one
    if (asset != null || !_privateFilter.enabled) {
      return HiddenAssetRoute(assetId: assetId, albumId: albumId);
    }
    return null;
  }

  /// The viewer for an asset the session shows, with the album context when [albumId] resolves
  Future<PageRouteInfo> buildAssetViewerRoute(RemoteAsset asset, WidgetRef ref, {String? albumId}) async {
    final album = albumId != null ? await _betaRemoteAlbumService.get(albumId, privateFilter: _privateFilter) : null;

    AssetViewer.setAsset(ref, asset);
    return AssetViewerRoute(
      initialIndex: 0,
      timelineService: _betaTimelineFactory.fromAssets([asset], asset.isTrashed ? .trash : .deepLink),
      currentAlbum: album,
    );
  }

  Future<PageRouteInfo?> _buildAlbumDeepLink(String albumId) async {
    final album = await _betaRemoteAlbumService.get(albumId, privateFilter: _privateFilter);

    if (album == null) {
      return null;
    }

    return RemoteAlbumRoute(album: album);
  }

  Future<PageRouteInfo?> _buildActivityDeepLink(String albumId) async {
    final album = await _betaRemoteAlbumService.get(albumId, privateFilter: _privateFilter);

    if (album == null || album.isActivityEnabled == false) {
      return null;
    }

    return ActivitiesRoute(album: album);
  }

  Future<PageRouteInfo?> _buildPeopleDeepLink(String personId, WidgetRef ref) async {
    final person = await ref.read(Store.people.byId(personId).future);

    if (person == null) {
      return null;
    }

    return PersonRoute(person: person);
  }
}
