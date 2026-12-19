import 'dart:async';

import 'package:drift/drift.dart';
import 'package:immich_mobile/data/db/main/database.dart';
import 'package:immich_mobile/data/db/main/table/local/asset.dart';
import 'package:immich_mobile/data/db/main/table/remote/asset.dart';
import 'package:immich_mobile/data/db/main/table/remote/asset.drift.dart';
import 'package:immich_mobile/data/db/util/private_mode_filter.dart';
import 'package:immich_mobile/domain/models/album/album.model.dart';
import 'package:immich_mobile/domain/models/asset/base_asset.model.dart';
import 'package:immich_mobile/domain/models/map.model.dart';
import 'package:immich_mobile/domain/models/private_mode.model.dart';
import 'package:immich_mobile/domain/models/stack.model.dart';
import 'package:immich_mobile/domain/models/timeline.model.dart';
import 'package:immich_mobile/domain/services/timeline.service.dart';
import 'package:immich_mobile/infrastructure/repositories/map.repository.dart';
import 'package:immich_mobile/infrastructure/repositories/timeline.repository.drift.dart';
import 'package:intl/intl.dart';
import 'package:stream_transform/stream_transform.dart';

@DriftAccessor()
class TimelineRepository extends DatabaseAccessor<Drift> with $TimelineRepositoryMixin {
  TimelineRepository(super.attachedDatabase);

  Drift get _db => attachedDatabase;

  Stream<List<String>> watchTimelineUserIds(String userId) {
    final query = _db.partnerEntity.selectOnly()
      ..addColumns([_db.partnerEntity.sharedById])
      ..where(_db.partnerEntity.inTimeline.equals(true) & _db.partnerEntity.sharedWithId.equals(userId));

    return query
        .map((row) => row.read(_db.partnerEntity.sharedById)!)
        .watch()
        // Add current user ID to the list
        .map((users) => users..add(userId));
  }

  /// [groupAutoStacks] false lists the assets of automatic stacks individually, manual stacks stay collapsed
  TimelineQuery main(
    List<String> userIds,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => (
    bucketSource: () =>
        _watchMainBucket(userIds, groupBy: groupBy, privateFilter: privateFilter, groupAutoStacks: groupAutoStacks),
    assetSource: (offset, count) => _getMainBucketAssets(
      userIds,
      offset: offset,
      count: count,
      privateFilter: privateFilter,
      groupAutoStacks: groupAutoStacks,
    ),
    origin: TimelineOrigin.main,
  );

  Stream<List<Bucket>> _watchMainBucket(
    List<String> userIds, {
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) {
    if (groupBy == GroupAssetsBy.none || groupBy == GroupAssetsBy.auto) {
      throw UnsupportedError("$groupBy is not supported for watchMainBucket");
    }

    return _db.mergedAssetDrift
        .mergedBucket(
          userIds: userIds,
          groupBy: groupBy.index,
          groupAutoStacks: groupAutoStacks,
          viewActive: privateFilter.restrictingView != null,
          showLocal: privateFilter.showsLocalOnly,
          member_filter: (_, _, member) => member.privateFilter(privateFilter),
          asset_filter: (asset, _) => asset.privateFilter(privateFilter),
        )
        .map((row) {
          final date = row.bucketDate!.truncateDate(groupBy);
          return TimeBucket(date: date, assetCount: row.assetCount);
        })
        .watch();
  }

  Future<List<BaseAsset>> _getMainBucketAssets(
    List<String> userIds, {
    required int offset,
    required int count,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) {
    return _db.mergedAssetDrift
        .mergedAsset(
          userIds: userIds,
          limit: (_) => Limit(count, offset),
          groupAutoStacks: groupAutoStacks,
          viewActive: privateFilter.restrictingView != null,
          showLocal: privateFilter.showsLocalOnly,
          member_filter: (_, _, member) => member.privateFilter(privateFilter),
          asset_filter: (asset, _) => asset.privateFilter(privateFilter),
        )
        .map(
          (row) => row.remoteId != null && row.ownerId != null
              ? RemoteAsset(
                  id: row.remoteId!,
                  localId: row.localId,
                  name: row.name,
                  ownerId: row.ownerId!,
                  checksum: row.checksum,
                  type: row.type,
                  createdAt: row.createdAt,
                  updatedAt: row.updatedAt,
                  uploadedAt: row.uploadedAt,
                  thumbHash: row.thumbHash,
                  width: row.width,
                  height: row.height,
                  isFavorite: row.isFavorite,
                  durationMs: row.durationMs,
                  livePhotoVideoId: row.livePhotoVideoId,
                  stackId: row.stackId,
                  isEdited: row.isEdited,
                  isPrivate: row.isPrivate,
                )
              : LocalAsset(
                  id: row.localId!,
                  remoteId: row.remoteId,
                  name: row.name,
                  checksum: row.checksum,
                  type: row.type,
                  createdAt: row.createdAt,
                  updatedAt: row.updatedAt,
                  width: row.width,
                  height: row.height,
                  isFavorite: row.isFavorite,
                  durationMs: row.durationMs,
                  orientation: row.orientation,
                  playbackStyle: AssetPlaybackStyle.values[row.playbackStyle],
                  cloudId: row.iCloudId,
                  latitude: row.latitude,
                  longitude: row.longitude,
                  adjustmentTime: row.adjustmentTime,
                  isEdited: row.isEdited,
                ),
        )
        .get();
  }

  TimelineQuery localAlbum(String albumId, GroupAssetsBy groupBy) => (
    bucketSource: () => _watchLocalAlbumBucket(albumId, groupBy: groupBy),
    assetSource: (offset, count) => _getLocalAlbumBucketAssets(albumId, offset: offset, count: count),
    origin: TimelineOrigin.localAlbum,
  );

  Stream<List<Bucket>> _watchLocalAlbumBucket(String albumId, {GroupAssetsBy groupBy = GroupAssetsBy.day}) {
    if (groupBy == GroupAssetsBy.none) {
      return _db.localAlbumAssetEntity
          .count(where: (row) => row.albumId.equals(albumId))
          .map(_generateBuckets)
          .watchSingle();
    }

    final assetCountExp = _db.localAssetEntity.id.count();
    final dateExp = _db.localAssetEntity.createdAt.dateFmt(groupBy, toLocal: true);

    final query =
        _db.localAssetEntity.selectOnly().join([
            innerJoin(
              _db.localAlbumAssetEntity,
              _db.localAlbumAssetEntity.assetId.equalsExp(_db.localAssetEntity.id),
              useColumns: false,
            ),
          ])
          ..addColumns([assetCountExp, dateExp])
          ..where(_db.localAlbumAssetEntity.albumId.equals(albumId))
          ..groupBy([dateExp])
          ..orderBy([OrderingTerm.desc(dateExp)]);

    return query.map((row) {
      final timeline = row.read(dateExp)!.truncateDate(groupBy);
      final assetCount = row.read(assetCountExp)!;
      return TimeBucket(date: timeline, assetCount: assetCount);
    }).watch();
  }

  Future<List<BaseAsset>> _getLocalAlbumBucketAssets(String albumId, {required int offset, required int count}) {
    final query =
        _db.localAssetEntity.select().join([
            innerJoin(
              _db.localAlbumAssetEntity,
              _db.localAlbumAssetEntity.assetId.equalsExp(_db.localAssetEntity.id),
              useColumns: false,
            ),
            leftOuterJoin(
              _db.remoteAssetEntity,
              _db.localAssetEntity.checksum.equalsExp(_db.remoteAssetEntity.checksum) &
                  _db.remoteAssetEntity.ownerId.isInQuery(
                    _db.selectOnly(_db.authUserEntity)
                      ..addColumns([_db.authUserEntity.id])
                      ..limit(1),
                  ),
              useColumns: false,
            ),
          ])
          ..addColumns([_db.remoteAssetEntity.id])
          ..where(_db.localAlbumAssetEntity.albumId.equals(albumId))
          ..orderBy([OrderingTerm.desc(_db.localAssetEntity.createdAt)])
          ..limit(count, offset: offset);

    return query
        .map((row) => row.readTable(_db.localAssetEntity).toDto(remoteId: row.read(_db.remoteAssetEntity.id)))
        .get();
  }

  TimelineQuery remoteAlbum(
    String albumId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => (
    bucketSource: () => _watchRemoteAlbumBucket(
      albumId,
      groupBy: groupBy,
      privateFilter: privateFilter,
      groupAutoStacks: groupAutoStacks,
    ),
    assetSource: (offset, count) => _getRemoteAlbumBucketAssets(
      albumId,
      groupBy: groupBy,
      offset: offset,
      count: count,
      privateFilter: privateFilter,
      groupAutoStacks: groupAutoStacks,
    ),
    origin: TimelineOrigin.remoteAlbum,
  );

  /// The album's assets the session shows, one per stack
  Expression<bool> _albumAssetFilter(
    $RemoteAssetEntityTable row,
    String albumId,
    PrivateModeFilter privateFilter, {
    required bool groupAutoStacks,
  }) {
    Expression<bool> visible($RemoteAssetEntityTable asset) =>
        asset.deletedAt.isNull() &
        existsQuery(
          _db.remoteAlbumAssetEntity.selectOnly()
            ..addColumns([_db.remoteAlbumAssetEntity.assetId])
            ..where(
              _db.remoteAlbumAssetEntity.assetId.equalsExp(asset.id) &
                  _db.remoteAlbumAssetEntity.albumId.equals(albumId),
            ),
        ) &
        asset.albumPrivateFilter(privateFilter);
    return visible(row) & row.isStackRepresentative(visible, groupAutoStacks: groupAutoStacks);
  }

  Stream<List<Bucket>> _watchRemoteAlbumBucket(
    String albumId, {
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) {
    // A private album is hidden as a whole while the mode is off: no album row, no buckets
    final visibleAlbum = _db.remoteAlbumEntity.select()
      ..where((row) => row.id.equals(albumId) & row.privateFilter(privateFilter));

    if (groupBy == GroupAssetsBy.none) {
      final visibleAssetIds = _db.remoteAssetEntity.selectOnly()
        ..addColumns([_db.remoteAssetEntity.id])
        ..where(_albumAssetFilter(_db.remoteAssetEntity, albumId, privateFilter, groupAutoStacks: groupAutoStacks));
      return visibleAlbum
          .watch()
          .switchMap((albums) {
            if (albums.isEmpty) {
              return Stream.value(const <Bucket>[]);
            }

            return _db.remoteAlbumAssetEntity
                .count(where: (row) => row.albumId.equals(albumId) & row.assetId.isInQuery(visibleAssetIds))
                .map(_generateBuckets)
                .watch()
                .map((results) => results.isNotEmpty ? results.first : const <Bucket>[]);
          })
          .handleError((error) => const <Bucket>[]);
    }

    return visibleAlbum
        .watch()
        .switchMap((albums) {
          if (albums.isEmpty) {
            return Stream.value(const <Bucket>[]);
          }

          final album = albums.first;
          final isAscending = album.order == AlbumAssetOrder.asc;
          final assetCountExp = _db.remoteAssetEntity.id.count();
          final dateExp = _db.remoteAssetEntity.effectiveCreatedAt(groupBy);

          final query = _db.remoteAssetEntity.selectOnly()
            ..addColumns([assetCountExp, dateExp])
            ..join([
              innerJoin(
                _db.remoteAlbumAssetEntity,
                _db.remoteAlbumAssetEntity.assetId.equalsExp(_db.remoteAssetEntity.id),
                useColumns: false,
              ),
            ])
            ..where(
              _db.remoteAlbumAssetEntity.albumId.equals(albumId) &
                  _albumAssetFilter(_db.remoteAssetEntity, albumId, privateFilter, groupAutoStacks: groupAutoStacks),
            )
            ..groupBy([dateExp]);

          if (isAscending) {
            query.orderBy([OrderingTerm.asc(dateExp)]);
          } else {
            query.orderBy([OrderingTerm.desc(dateExp)]);
          }

          return query.map((row) {
            final timeline = row.read(dateExp)!.truncateDate(groupBy);
            final assetCount = row.read(assetCountExp)!;
            return TimeBucket(date: timeline, assetCount: assetCount);
          }).watch();
        })
        // If there's an error (e.g., album was deleted), return empty buckets
        .handleError((error) => const <Bucket>[]);
  }

  Future<List<BaseAsset>> _getRemoteAlbumBucketAssets(
    String albumId, {
    required int offset,
    required int count,
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) async {
    final albumData =
        await (_db.remoteAlbumEntity.select()
              ..where((row) => row.id.equals(albumId) & row.privateFilter(privateFilter)))
            .getSingleOrNull();

    // If album doesn't exist (was deleted) or is private while the mode is off, return empty list
    if (albumData == null) {
      return const <BaseAsset>[];
    }

    final isAscending = albumData.order == AlbumAssetOrder.asc;

    // Correlated subquery picks the first matching local asset by checksum,
    // avoiding fan-out when the same photo exists in multiple device albums (#23273).
    final localId = subqueryExpression<String>(
      _db.localAssetEntity.selectOnly()
        ..addColumns([_db.localAssetEntity.id])
        ..where(_db.localAssetEntity.checksum.equalsExp(_db.remoteAssetEntity.checksum))
        ..limit(1),
    );

    final query =
        _db.remoteAssetEntity.select().addColumns([localId]).join([
          innerJoin(
            _db.remoteAlbumAssetEntity,
            _db.remoteAlbumAssetEntity.assetId.equalsExp(_db.remoteAssetEntity.id),
            useColumns: false,
          ),
        ])..where(
          _db.remoteAlbumAssetEntity.albumId.equals(albumId) &
              _albumAssetFilter(_db.remoteAssetEntity, albumId, privateFilter, groupAutoStacks: groupAutoStacks),
        );

    query.orderBy(
      _assetDateOrder(groupBy, ascending: isAscending).map((order) => order(_db.remoteAssetEntity)).toList(),
    );

    query.limit(count, offset: offset);

    return query.map((row) => row.readTable(_db.remoteAssetEntity).toDto(localId: row.read(localId))).get();
  }

  TimelineQuery fromAssets(List<BaseAsset> assets, TimelineOrigin origin) => (
    bucketSource: () => Stream.value(_generateBuckets(assets.length)),
    assetSource: (offset, count) => Future.value(assets.skip(offset).take(count).toList(growable: false)),
    origin: origin,
  );

  TimelineQuery fromAssetStream(List<BaseAsset> Function() getAssets, Stream<int> assetCount, TimelineOrigin origin) =>
      (
        bucketSource: () async* {
          yield _generateBuckets(getAssets().length);
          yield* assetCount.map(_generateBuckets);
        },
        assetSource: (offset, count) {
          final assets = getAssets();
          return Future.value(assets.skip(offset).take(count).toList(growable: false));
        },
        origin: origin,
      );

  TimelineQuery fromAssetsWithBuckets(List<BaseAsset> assets, TimelineOrigin origin) {
    // Sort assets by date descending and group by day
    final sorted = List<BaseAsset>.from(assets)..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    final Map<DateTime, int> bucketCounts = {};
    for (final asset in sorted) {
      final localTime = asset.createdAt.toLocal();
      final date = DateTime(localTime.year, localTime.month, localTime.day);
      bucketCounts[date] = (bucketCounts[date] ?? 0) + 1;
    }

    final buckets = bucketCounts.entries.map((e) => TimeBucket(date: e.key, assetCount: e.value)).toList();

    return (
      bucketSource: () => Stream.value(buckets),
      assetSource: (offset, count) => Future.value(sorted.skip(offset).take(count).toList(growable: false)),
      origin: origin,
    );
  }

  TimelineQuery remote(
    String ownerId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => _remoteQueryBuilder(
    filter: (row) =>
        row.deletedAt.isNull() & row.visibility.equalsValue(AssetVisibility.timeline) & row.ownerId.equals(ownerId),
    groupBy: groupBy,
    origin: TimelineOrigin.remoteAssets,
    privateFilter: privateFilter,
    collapseStacks: true,
    groupAutoStacks: groupAutoStacks,
  );

  TimelineQuery privateFolder(
    String userId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => _remoteQueryBuilder(
    filter: (row) =>
        row.deletedAt.isNull() &
        row.isPrivate.equals(true) &
        row.ownerId.equals(userId) &
        (row.visibility.equalsValue(AssetVisibility.timeline) | row.visibility.equalsValue(AssetVisibility.archive)),
    groupBy: groupBy,
    origin: TimelineOrigin.privateFolder,
    privateFilter: privateFilter,
    collapseStacks: true,
    groupAutoStacks: groupAutoStacks,
  );

  TimelineQuery recentlyAdded(
    String userId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => _remoteQueryBuilder(
    filter: (row) =>
        row.uploadedAt.isNotNull() &
        row.deletedAt.isNull() &
        row.ownerId.equals(userId) &
        (row.visibility.equalsValue(AssetVisibility.timeline) | row.visibility.equalsValue(AssetVisibility.archive)),
    origin: TimelineOrigin.recentlyAdded,
    groupBy: groupBy,
    sortBy: SortAssetsBy.uploaded,
    privateFilter: privateFilter,
    collapseStacks: true,
    groupAutoStacks: groupAutoStacks,
  );

  /// The user's assets carrying any of [tagIds] (pass a tag with its descendants to include child tags), in the
  /// timeline or the archive
  TimelineQuery tagged(
    String userId,
    Set<String> tagIds,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => _remoteQueryBuilder(
    filter: (row) =>
        row.deletedAt.isNull() &
        row.ownerId.equals(userId) &
        (row.visibility.equalsValue(AssetVisibility.timeline) | row.visibility.equalsValue(AssetVisibility.archive)) &
        existsQuery(
          _db.tagAssetEntity.selectOnly()
            ..addColumns([_db.tagAssetEntity.tagId])
            ..where(_db.tagAssetEntity.assetId.equalsExp(row.id) & _db.tagAssetEntity.tagId.isIn(tagIds)),
        ),
    groupBy: groupBy,
    origin: TimelineOrigin.tag,
    privateFilter: privateFilter,
    collapseStacks: true,
    groupAutoStacks: groupAutoStacks,
  );

  TimelineQuery favorite(
    String userId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => _remoteQueryBuilder(
    filter: (row) =>
        row.deletedAt.isNull() &
        row.isFavorite.equals(true) &
        row.ownerId.equals(userId) &
        (row.visibility.equalsValue(AssetVisibility.timeline) | row.visibility.equalsValue(AssetVisibility.archive)),
    groupBy: groupBy,
    origin: TimelineOrigin.favorite,
    privateFilter: privateFilter,
    collapseStacks: true,
    groupAutoStacks: groupAutoStacks,
  );

  TimelineQuery trash(
    String userId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
  }) => _remoteQueryBuilder(
    filter: (row) => row.deletedAt.isNotNull() & row.ownerId.equals(userId),
    groupBy: groupBy,
    origin: TimelineOrigin.trash,
    joinLocal: true,
    privateFilter: privateFilter,
  );

  TimelineQuery archived(
    String userId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => _remoteQueryBuilder(
    filter: (row) =>
        row.deletedAt.isNull() & row.ownerId.equals(userId) & row.visibility.equalsValue(AssetVisibility.archive),
    groupBy: groupBy,
    origin: TimelineOrigin.archive,
    joinLocal: true,
    privateFilter: privateFilter,
    collapseStacks: true,
    groupAutoStacks: groupAutoStacks,
  );

  TimelineQuery locked(
    String userId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
  }) => _remoteQueryBuilder(
    filter: (row) =>
        row.deletedAt.isNull() & row.visibility.equalsValue(AssetVisibility.locked) & row.ownerId.equals(userId),
    origin: TimelineOrigin.lockedFolder,
    groupBy: groupBy,
    privateFilter: privateFilter,
  );

  TimelineQuery video(
    String userId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => _remoteQueryBuilder(
    filter: (row) =>
        row.deletedAt.isNull() &
        row.type.equalsValue(AssetType.video) &
        row.visibility.equalsValue(AssetVisibility.timeline) &
        row.ownerId.equals(userId),
    origin: TimelineOrigin.video,
    groupBy: groupBy,
    privateFilter: privateFilter,
    collapseStacks: true,
    groupAutoStacks: groupAutoStacks,
  );

  TimelineQuery place(
    String place,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => (
    bucketSource: () =>
        _watchPlaceBucket(place, groupBy: groupBy, privateFilter: privateFilter, groupAutoStacks: groupAutoStacks),
    assetSource: (offset, count) => _getPlaceBucketAssets(
      place,
      groupBy: groupBy,
      offset: offset,
      count: count,
      privateFilter: privateFilter,
      groupAutoStacks: groupAutoStacks,
    ),
    origin: TimelineOrigin.place,
  );

  /// The assets taken in [place] that the session shows, one per stack
  Expression<bool> _placeAssetFilter(
    $RemoteAssetEntityTable row,
    String place,
    PrivateModeFilter privateFilter, {
    required bool groupAutoStacks,
  }) {
    Expression<bool> visible($RemoteAssetEntityTable asset) =>
        asset.deletedAt.isNull() &
        asset.visibility.equalsValue(AssetVisibility.timeline) &
        existsQuery(
          _db.remoteExifEntity.selectOnly()
            ..addColumns([_db.remoteExifEntity.assetId])
            ..where(_db.remoteExifEntity.assetId.equalsExp(asset.id) & _db.remoteExifEntity.city.equals(place)),
        ) &
        asset.privateFilter(privateFilter);
    return visible(row) & row.isStackRepresentative(visible, groupAutoStacks: groupAutoStacks);
  }

  TimelineQuery person(
    String userId,
    String personId,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) => (
    bucketSource: () => _watchPersonBucket(
      userId,
      personId,
      groupBy: groupBy,
      privateFilter: privateFilter,
      groupAutoStacks: groupAutoStacks,
    ),
    assetSource: (offset, count) => _getPersonBucketAssets(
      userId,
      personId,
      groupBy: groupBy,
      offset: offset,
      count: count,
      privateFilter: privateFilter,
      groupAutoStacks: groupAutoStacks,
    ),
    origin: TimelineOrigin.person,
  );

  Stream<List<Bucket>> _watchPlaceBucket(
    String place, {
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) {
    if (groupBy == GroupAssetsBy.none) {
      // TODO: implement GroupAssetBy for place
      throw UnsupportedError("GroupAssetsBy.none is not supported for watchPlaceBucket");
    }

    final assetCountExp = _db.remoteAssetEntity.id.count();
    final dateExp = _db.remoteAssetEntity.effectiveCreatedAt(groupBy);

    final query = _db.remoteAssetEntity.selectOnly()
      ..addColumns([assetCountExp, dateExp])
      ..join([
        innerJoin(
          _db.remoteExifEntity,
          _db.remoteExifEntity.assetId.equalsExp(_db.remoteAssetEntity.id),
          useColumns: false,
        ),
      ])
      ..where(
        _db.remoteExifEntity.city.equals(place) &
            _placeAssetFilter(_db.remoteAssetEntity, place, privateFilter, groupAutoStacks: groupAutoStacks),
      )
      ..groupBy([dateExp])
      ..orderBy([OrderingTerm.desc(dateExp)]);

    return query.map((row) {
      final timeline = row.read(dateExp)!.truncateDate(groupBy);
      final assetCount = row.read(assetCountExp)!;
      return TimeBucket(date: timeline, assetCount: assetCount);
    }).watch();
  }

  Future<List<BaseAsset>> _getPlaceBucketAssets(
    String place, {
    required int offset,
    required int count,
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) {
    final query =
        _db.remoteAssetEntity.select().join([
            innerJoin(
              _db.remoteExifEntity,
              _db.remoteExifEntity.assetId.equalsExp(_db.remoteAssetEntity.id),
              useColumns: false,
            ),
          ])
          ..where(
            _db.remoteExifEntity.city.equals(place) &
                _placeAssetFilter(_db.remoteAssetEntity, place, privateFilter, groupAutoStacks: groupAutoStacks),
          )
          ..orderBy(_assetDateOrder(groupBy).map((order) => order(_db.remoteAssetEntity)).toList())
          ..limit(count, offset: offset);
    return query.map((row) => row.readTable(_db.remoteAssetEntity).toDto()).get();
  }

  /// The assets showing [personId] that the session shows (the user's own, partners' and those in albums), one per
  /// stack
  Expression<bool> _personAssetFilter(
    $RemoteAssetEntityTable row,
    String userId,
    String personId,
    PrivateModeFilter privateFilter, {
    required bool groupAutoStacks,
  }) {
    final faceAssetIds = _db.assetFaceEntity.selectOnly()
      ..addColumns([_db.assetFaceEntity.assetId])
      ..where(
        _db.assetFaceEntity.personId.equals(personId) &
            _db.assetFaceEntity.isVisible.equals(true) &
            _db.assetFaceEntity.deletedAt.isNull(),
      );
    final partnerIds = _db.partnerEntity.selectOnly()
      ..addColumns([_db.partnerEntity.sharedById])
      ..where(_db.partnerEntity.sharedWithId.equals(userId));
    final albumAssetIds = _db.remoteAlbumAssetEntity.selectOnly()..addColumns([_db.remoteAlbumAssetEntity.assetId]);
    Expression<bool> visible($RemoteAssetEntityTable asset) =>
        asset.id.isInQuery(faceAssetIds) &
        (asset.ownerId.equals(userId) | asset.ownerId.isInQuery(partnerIds) | asset.id.isInQuery(albumAssetIds)) &
        asset.deletedAt.isNull() &
        asset.visibility.equalsValue(AssetVisibility.timeline) &
        asset.privateFilter(privateFilter);
    return visible(row) & row.isStackRepresentative(visible, groupAutoStacks: groupAutoStacks);
  }

  Stream<List<Bucket>> _watchPersonBucket(
    String userId,
    String personId, {
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) {
    final filter = _personAssetFilter(
      _db.remoteAssetEntity,
      userId,
      personId,
      privateFilter,
      groupAutoStacks: groupAutoStacks,
    );

    if (groupBy == GroupAssetsBy.none) {
      final query = _db.remoteAssetEntity.selectOnly()
        ..addColumns([_db.remoteAssetEntity.id.count()])
        ..where(filter);

      return query.map((row) {
        final count = row.read(_db.remoteAssetEntity.id.count())!;
        return _generateBuckets(count);
      }).watchSingle();
    }

    final assetCountExp = _db.remoteAssetEntity.id.count();
    final dateExp = _db.remoteAssetEntity.effectiveCreatedAt(groupBy);

    final query = _db.remoteAssetEntity.selectOnly()
      ..addColumns([assetCountExp, dateExp])
      ..where(filter)
      ..groupBy([dateExp])
      ..orderBy([OrderingTerm.desc(dateExp)]);

    return query.map((row) {
      final timeline = row.read(dateExp)!.truncateDate(groupBy);
      final assetCount = row.read(assetCountExp)!;
      return TimeBucket(date: timeline, assetCount: assetCount);
    }).watch();
  }

  Future<List<BaseAsset>> _getPersonBucketAssets(
    String userId,
    String personId, {
    required int offset,
    required int count,
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool groupAutoStacks = true,
  }) {
    final query = _db.remoteAssetEntity.select()
      ..where((row) => _personAssetFilter(row, userId, personId, privateFilter, groupAutoStacks: groupAutoStacks))
      ..orderBy(_assetDateOrder(groupBy))
      ..limit(count, offset: offset);

    return query.map((row) => row.toDto()).get();
  }

  /// Creates a geographic map query that can dynamically filter on changing [TimelineMapOptions]
  /// (most notably the active map bounds)
  TimelineQuery geographicMap(
    List<String> userIds,
    TimelineMapOptions Function() currentOptions,
    Stream<TimelineMapOptions> optionsStream,
    GroupAssetsBy groupBy, {
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
  }) => (
    bucketSource: () => Stream.value(currentOptions())
        .followedBy(optionsStream)
        .switchMap(
          // Any error would kill the stream for all options; make sure the stream stays alive
          (options) =>
              _watchMapBucket(userIds, options, groupBy: groupBy, privateFilter: privateFilter).handleError((_) {}),
        ),
    assetSource: (offset, count) =>
        _getMapBucketAssets(userIds, currentOptions(), offset: offset, count: count, privateFilter: privateFilter),
    origin: TimelineOrigin.map,
  );

  Stream<List<Bucket>> _watchMapBucket(
    List<String> userId,
    TimelineMapOptions options, {
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
  }) {
    if (groupBy == GroupAssetsBy.none) {
      // TODO: Support GroupAssetsBy.none
      throw UnsupportedError("GroupAssetsBy.none is not supported for _watchMapBucket");
    }

    final assetCountExp = _db.remoteAssetEntity.id.count();
    final dateExp = _db.remoteAssetEntity.effectiveCreatedAt(groupBy);

    final query = _db.remoteAssetEntity.selectOnly()
      ..addColumns([assetCountExp, dateExp])
      ..join([
        innerJoin(
          _db.remoteExifEntity,
          _db.remoteExifEntity.assetId.equalsExp(_db.remoteAssetEntity.id),
          useColumns: false,
        ),
      ])
      ..where(
        _db.remoteAssetEntity.ownerId.isIn(userId) &
            _db.remoteExifEntity.inBounds(options.bounds) &
            _db.remoteAssetEntity.visibility.isIn([
              AssetVisibility.timeline.index,
              if (options.includeArchived) AssetVisibility.archive.index,
            ]) &
            _db.remoteAssetEntity.deletedAt.isNull() &
            _db.remoteAssetEntity.privateFilter(privateFilter),
      )
      ..groupBy([dateExp])
      ..orderBy([OrderingTerm.desc(dateExp)]);

    if (options.onlyFavorites) {
      query.where(_db.remoteAssetEntity.isFavorite.equals(true));
    }

    final timeRange = options.timeRange;

    final hasCustomRange = timeRange.from != null || timeRange.to != null;

    if (hasCustomRange) {
      if (timeRange.from != null) {
        query.where(_db.remoteAssetEntity.createdAt.isBiggerOrEqualValue(timeRange.from!));
      }

      if (timeRange.to != null) {
        query.where(_db.remoteAssetEntity.createdAt.isSmallerOrEqualValue(timeRange.to!));
      }
    } else if (options.relativeDays > 0) {
      final cutoffDate = DateTime.now().toUtc().subtract(Duration(days: options.relativeDays));

      query.where(_db.remoteAssetEntity.createdAt.isBiggerOrEqualValue(cutoffDate));
    }

    return query.map((row) {
      final timeline = row.read(dateExp)!.truncateDate(groupBy);
      final assetCount = row.read(assetCountExp)!;
      return TimeBucket(date: timeline, assetCount: assetCount);
    }).watch();
  }

  Future<List<BaseAsset>> _getMapBucketAssets(
    List<String> userId,
    TimelineMapOptions options, {
    required int offset,
    required int count,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
  }) {
    final query =
        _db.remoteAssetEntity.select().join([
            innerJoin(
              _db.remoteExifEntity,
              _db.remoteExifEntity.assetId.equalsExp(_db.remoteAssetEntity.id),
              useColumns: false,
            ),
          ])
          ..where(
            _db.remoteAssetEntity.ownerId.isIn(userId) &
                _db.remoteExifEntity.inBounds(options.bounds) &
                _db.remoteAssetEntity.visibility.isIn([
                  AssetVisibility.timeline.index,
                  if (options.includeArchived) AssetVisibility.archive.index,
                ]) &
                _db.remoteAssetEntity.deletedAt.isNull() &
                _db.remoteAssetEntity.privateFilter(privateFilter),
          )
          ..orderBy([OrderingTerm.desc(_db.remoteAssetEntity.createdAt)])
          ..limit(count, offset: offset);

    if (options.onlyFavorites) {
      query.where(_db.remoteAssetEntity.isFavorite.equals(true));
    }

    final timeRange = options.timeRange;

    final hasCustomRange = timeRange.from != null || timeRange.to != null;

    if (hasCustomRange) {
      if (timeRange.from != null) {
        query.where(_db.remoteAssetEntity.createdAt.isBiggerOrEqualValue(timeRange.from!));
      }

      if (timeRange.to != null) {
        query.where(_db.remoteAssetEntity.createdAt.isSmallerOrEqualValue(timeRange.to!));
      }
    } else if (options.relativeDays > 0) {
      final cutoffDate = DateTime.now().toUtc().subtract(Duration(days: options.relativeDays));

      query.where(_db.remoteAssetEntity.createdAt.isBiggerOrEqualValue(cutoffDate));
    }

    return query.map((row) => row.readTable(_db.remoteAssetEntity).toDto()).get();
  }

  @pragma('vm:prefer-inline')
  TimelineQuery _remoteQueryBuilder({
    required Expression<bool> Function($RemoteAssetEntityTable row) filter,
    required TimelineOrigin origin,
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    bool joinLocal = false,
    SortAssetsBy sortBy = SortAssetsBy.taken,
    PrivateModeFilter privateFilter = PrivateModeFilter.off,
    bool collapseStacks = false,
    bool groupAutoStacks = true,
  }) {
    Expression<bool> visible($RemoteAssetEntityTable row) => filter(row) & row.privateFilter(privateFilter);
    Expression<bool> privateAwareFilter($RemoteAssetEntityTable row) => collapseStacks
        ? visible(row) & row.isStackRepresentative(visible, groupAutoStacks: groupAutoStacks)
        : visible(row);
    return (
      bucketSource: () => _watchRemoteBucket(filter: privateAwareFilter, groupBy: groupBy, sortBy: sortBy),
      assetSource: (offset, count) => _getRemoteAssets(
        filter: privateAwareFilter,
        offset: offset,
        count: count,
        joinLocal: joinLocal,
        sortBy: sortBy,
      ),
      origin: origin,
    );
  }

  Stream<List<Bucket>> _watchRemoteBucket({
    required Expression<bool> Function($RemoteAssetEntityTable row) filter,
    GroupAssetsBy groupBy = GroupAssetsBy.day,
    SortAssetsBy sortBy = SortAssetsBy.taken,
  }) {
    if (groupBy == GroupAssetsBy.none) {
      final query = _db.remoteAssetEntity.count(where: filter);
      return query.map(_generateBuckets).watchSingle();
    }

    final assetCountExp = _db.remoteAssetEntity.id.count();
    final dateExp = _db.remoteAssetEntity.effectiveCreatedAt(groupBy, sortBy: sortBy);

    final query = _db.remoteAssetEntity.selectOnly()
      ..addColumns([assetCountExp, dateExp])
      ..where(filter(_db.remoteAssetEntity))
      ..groupBy([dateExp])
      ..orderBy([OrderingTerm.desc(dateExp)]);

    return query.map((row) {
      final timeline = row.read(dateExp)!.truncateDate(groupBy);
      final assetCount = row.read(assetCountExp)!;
      return TimeBucket(date: timeline, assetCount: assetCount);
    }).watch();
  }

  @pragma('vm:prefer-inline')
  Future<List<BaseAsset>> _getRemoteAssets({
    required Expression<bool> Function($RemoteAssetEntityTable row) filter,
    required int offset,
    required int count,
    bool joinLocal = false,
    SortAssetsBy sortBy = SortAssetsBy.taken,
  }) {
    if (joinLocal) {
      final query =
          _db.remoteAssetEntity.select().join([
              leftOuterJoin(
                _db.localAssetEntity,
                _db.remoteAssetEntity.checksum.equalsExp(_db.localAssetEntity.checksum),
                useColumns: false,
              ),
            ])
            ..addColumns([_db.localAssetEntity.id])
            ..where(filter(_db.remoteAssetEntity))
            ..orderBy([
              OrderingTerm.desc(
                sortBy == SortAssetsBy.uploaded ? _db.remoteAssetEntity.uploadedAt : _db.remoteAssetEntity.createdAt,
              ),
            ])
            ..limit(count, offset: offset);

      return query
          .map((row) => row.readTable(_db.remoteAssetEntity).toDto(localId: row.read(_db.localAssetEntity.id)))
          .get();
    } else {
      final query = _db.remoteAssetEntity.select()
        ..where(filter)
        ..orderBy([(row) => OrderingTerm.desc(sortBy == SortAssetsBy.uploaded ? row.uploadedAt : row.createdAt)])
        ..limit(count, offset: offset);

      return query.map((row) => row.toDto()).get();
    }
  }
}

List<Bucket> _generateBuckets(int count) => count == 0 ? const [] : [Bucket(assetCount: count)];

List<OrderingTerm Function($RemoteAssetEntityTable)> _assetDateOrder(GroupAssetsBy groupBy, {bool ascending = false}) {
  OrderingTerm order(Expression<Object> exp) => ascending ? OrderingTerm.asc(exp) : OrderingTerm.desc(exp);
  return [
    if (groupBy != GroupAssetsBy.none) (row) => order(row.effectiveCreatedAt(groupBy)),
    (row) => order(row.createdAt),
  ];
}

extension on Expression<DateTime> {
  Expression<String> dateFmt(GroupAssetsBy groupBy, {bool toLocal = false}) {
    // DateTimes are stored in UTC, so we need to convert them to local time inside the query before formatting
    // to create the correct time bucket when toLocal is true
    // toLocal is false for remote assets where localDateTime is already in the correct timezone
    final localTimeExp = toLocal ? modify(const DateTimeModifier.localTime()) : this;
    return switch (groupBy) {
      GroupAssetsBy.day || GroupAssetsBy.auto => localTimeExp.date,
      GroupAssetsBy.month => localTimeExp.strftime("%Y-%m"),
      GroupAssetsBy.none => throw ArgumentError("GroupAssetsBy.none is not supported for date formatting"),
    };
  }
}

extension on $RemoteAssetEntityTable {
  /// One tile per stack, like the main timeline: an asset outside a stack, every asset of an automatic stack while
  /// those are listed separately, or the stack's representative among the members that pass [memberFilter] (the view's
  /// own filter): the primary asset when it passes, otherwise the oldest member that does. So a stack shows once, and a
  /// view that leaves out the primary (favorites, videos, a tag) still shows the stack through a member it keeps. A
  /// stack that is not synced (another user's asset in a shared album) has no known primary, its oldest member shows it.
  Expression<bool> isStackRepresentative(
    Expression<bool> Function($RemoteAssetEntityTable member) memberFilter, {
    required bool groupAutoStacks,
  }) {
    final db = attachedDatabase as Drift;
    final member = db.alias(db.remoteAssetEntity, 'stack_member');
    final memberStack = db.alias(db.stackEntity, 'member_stack');
    final representative =
        member.selectOnly().join([
            leftOuterJoin(memberStack, memberStack.id.equalsExp(member.stackId), useColumns: false),
          ])
          ..addColumns([member.id])
          ..where(member.stackId.equalsExp(stackId) & memberFilter(member))
          ..orderBy([
            OrderingTerm.desc(member.id.equalsExp(memberStack.primaryAssetId)),
            OrderingTerm.asc(member.createdAt),
            OrderingTerm.asc(member.id),
          ])
          ..limit(1);

    final autoStack = db.alias(db.stackEntity, 'auto_stack');
    final inAutoStack = existsQuery(
      autoStack.selectOnly()
        ..addColumns([autoStack.id])
        ..where(autoStack.id.equalsExp(stackId) & autoStack.source.equalsValue(StackSource.auto)),
    );

    return stackId.isNull() |
        (groupAutoStacks ? const Constant(false) : inAutoStack) |
        id.equalsExp(subqueryExpression<String>(representative));
  }

  Expression<String> effectiveCreatedAt(GroupAssetsBy groupBy, {SortAssetsBy sortBy = SortAssetsBy.taken}) {
    if (sortBy == SortAssetsBy.uploaded) {
      return uploadedAt.dateFmt(groupBy, toLocal: true);
    }

    return coalesce([localDateTime.dateFmt(groupBy), createdAt.dateFmt(groupBy, toLocal: true)]);
  }
}

extension on String {
  DateTime truncateDate(GroupAssetsBy groupBy) {
    final format = switch (groupBy) {
      GroupAssetsBy.day || GroupAssetsBy.auto => "y-M-d",
      GroupAssetsBy.month => "y-M",
      GroupAssetsBy.none => throw ArgumentError("GroupAssetsBy.none is not supported for date formatting"),
    };
    return DateFormat(format, 'en').parse(this);
  }
}
