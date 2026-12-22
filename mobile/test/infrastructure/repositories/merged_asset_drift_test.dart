import 'package:drift/drift.dart' hide isNull;
import 'package:flutter_test/flutter_test.dart';
import 'package:immich_mobile/data/db/main/query/merged_asset.drift.dart';
import 'package:immich_mobile/data/db/util/private_mode_filter.dart';
import 'package:immich_mobile/domain/models/private_mode.model.dart';
import 'package:immich_mobile/domain/models/stack.model.dart';
import 'package:immich_mobile/domain/models/timeline.model.dart';

import '../../medium/repository_context.dart';

PrivateModeFilter _filter(bool enabled, String userId) => PrivateModeFilter(enabled: enabled, userId: userId);

void main() {
  late MediumRepositoryContext ctx;
  late String userId;

  setUp(() async {
    ctx = MediumRepositoryContext();
    userId = (await ctx.newUser()).id;
  });

  tearDown(() async {
    await ctx.dispose();
  });

  Future<void> addRemote(String id, {required DateTime createdAt, DateTime? localDateTime}) async {
    await ctx.newRemoteAsset(id: id, ownerId: userId, createdAt: createdAt, localDateTime: localDateTime);
  }

  // the timeline pairs headers to assets by running offset into one flat list
  Future<List<(String, String)>> headerForEachAsset(GroupAssetsBy groupBy) async {
    final buckets = await ctx.db.mergedAssetDrift
        .mergedBucket(
          groupBy: groupBy.index,
          userIds: [userId],
          viewActive: false,
          showLocal: true,
          member_filter: (_, _, member) => member.privateFilter(_filter(false, userId)),
          asset_filter: (asset, _) => asset.privateFilter(_filter(false, userId)),
          groupAutoStacks: true,
        )
        .get();
    final assets = await ctx.db.mergedAssetDrift
        .mergedAsset(
          userIds: [userId],
          limit: (_) => Limit(1000, 0),
          viewActive: false,
          showLocal: true,
          member_filter: (_, _, member) => member.privateFilter(_filter(false, userId)),
          asset_filter: (asset, _) => asset.privateFilter(_filter(false, userId)),
          groupAutoStacks: true,
        )
        .get();

    final pairs = <(String, String)>[];
    var offset = 0;
    for (final bucket in buckets) {
      for (final asset in assets.skip(offset).take(bucket.assetCount)) {
        pairs.add(((asset.remoteId ?? asset.localId)!, bucket.bucketDate!));
      }
      offset += bucket.assetCount;
    }
    return pairs;
  }

  group('automatic stacks', () {
    final date = DateTime(2024, 1, 1, 12);

    Future<void> addStack(String id, List<String> assetIds, StackSource source) async {
      for (final assetId in assetIds) {
        await ctx.newRemoteAsset(id: assetId, ownerId: userId, createdAt: date, stackId: id);
      }
      await ctx.newStack(id: id, ownerId: userId, primaryAssetId: assetIds.first, source: source);
    }

    Future<void> seedStacks() async {
      await addRemote('single', createdAt: date);
      await addStack('manual', ['manual-1', 'manual-2'], StackSource.manual);
      await addStack('auto', ['auto-1', 'auto-2', 'auto-3'], StackSource.auto);
    }

    Future<List<MergedAssetResult>> assets({required bool groupAutoStacks}) => ctx.db.mergedAssetDrift
        .mergedAsset(
          userIds: [userId],
          limit: (_) => Limit(10, 0),
          viewActive: false,
          showLocal: true,
          member_filter: (_, _, member) => member.privateFilter(_filter(false, userId)),
          asset_filter: (asset, _) => asset.privateFilter(_filter(false, userId)),
          groupAutoStacks: groupAutoStacks,
        )
        .get();

    Future<int> assetCount({required bool groupAutoStacks}) async {
      final buckets = await ctx.db.mergedAssetDrift
          .mergedBucket(
            groupBy: GroupAssetsBy.day.index,
            userIds: [userId],
            viewActive: false,
            showLocal: true,
            member_filter: (_, _, member) => member.privateFilter(_filter(false, userId)),
            asset_filter: (asset, _) => asset.privateFilter(_filter(false, userId)),
            groupAutoStacks: groupAutoStacks,
          )
          .get();
      return buckets.fold<int>(0, (sum, bucket) => sum + bucket.assetCount);
    }

    test('are collapsed to their primary asset like manual stacks while grouped', () async {
      await seedStacks();

      final rows = await assets(groupAutoStacks: true);
      expect(rows.map((row) => row.remoteId), unorderedEquals(['single', 'manual-1', 'auto-1']));
      expect(rows.firstWhere((row) => row.remoteId == 'auto-1').stackId, 'auto');
      expect(rows.firstWhere((row) => row.remoteId == 'manual-1').stackId, 'manual');
      expect(await assetCount(groupAutoStacks: true), 3);
    });

    test('list every asset without stack info while not grouped, manual stacks stay collapsed', () async {
      await seedStacks();

      final rows = await assets(groupAutoStacks: false);
      expect(rows.map((row) => row.remoteId), unorderedEquals(['single', 'manual-1', 'auto-1', 'auto-2', 'auto-3']));
      expect(rows.where((row) => row.remoteId!.startsWith('auto')).map((row) => row.stackId), everyElement(isNull));
      expect(rows.firstWhere((row) => row.remoteId == 'manual-1').stackId, 'manual');
      expect(await assetCount(groupAutoStacks: false), 5);
    });
  });

  group('private mode', () {
    Future<List<String?>> assetIds(List<String> userIds, {required bool privateMode}) async {
      final rows = await ctx.db.mergedAssetDrift
          .mergedAsset(
            userIds: userIds,
            limit: (_) => Limit(10, 0),
            viewActive: false,
            showLocal: true,
            member_filter: (_, _, member) => member.privateFilter(_filter(privateMode, userId)),
            asset_filter: (asset, _) => asset.privateFilter(_filter(privateMode, userId)),
            groupAutoStacks: true,
          )
          .get();
      return rows.map((row) => row.remoteId).toList();
    }

    Future<int> assetCount({required bool privateMode}) async {
      final buckets = await ctx.db.mergedAssetDrift
          .mergedBucket(
            groupBy: GroupAssetsBy.day.index,
            userIds: [userId],
            viewActive: false,
            showLocal: true,
            member_filter: (_, _, member) => member.privateFilter(_filter(privateMode, userId)),
            asset_filter: (asset, _) => asset.privateFilter(_filter(privateMode, userId)),
            groupAutoStacks: true,
          )
          .get();
      return buckets.fold<int>(0, (sum, bucket) => sum + bucket.assetCount);
    }

    test('mergedAsset and mergedBucket hide private assets when off and show own ones when on', () async {
      await ctx.newRemoteAsset(id: 'public', ownerId: userId, createdAt: DateTime(2024, 1, 1, 12));
      await ctx.newRemoteAsset(id: 'private', ownerId: userId, createdAt: DateTime(2024, 1, 1, 11), isPrivate: true);

      expect(await assetIds([userId], privateMode: false), ['public']);
      expect(await assetCount(privateMode: false), 1);

      expect(await assetIds([userId], privateMode: true), containsAll(['public', 'private']));
      expect(await assetCount(privateMode: true), 2);

      final rows = await ctx.db.mergedAssetDrift
          .mergedAsset(
            userIds: [userId],
            limit: (_) => Limit(10, 0),
            viewActive: false,
            showLocal: true,
            member_filter: (_, _, member) => member.privateFilter(_filter(true, userId)),
            asset_filter: (asset, _) => asset.privateFilter(_filter(true, userId)),
            groupAutoStacks: true,
          )
          .get();
      expect(rows.firstWhere((row) => row.remoteId == 'private').isPrivate, isTrue);
    });

    test('partner private assets stay hidden even when private mode is on', () async {
      final partnerId = (await ctx.newUser()).id;
      await ctx.newRemoteAsset(id: 'partner-public', ownerId: partnerId, createdAt: DateTime(2024, 1, 1, 12));
      await ctx.newRemoteAsset(
        id: 'partner-private',
        ownerId: partnerId,
        createdAt: DateTime(2024, 1, 1, 11),
        isPrivate: true,
      );

      expect(await assetIds([userId, partnerId], privateMode: true), ['partner-public']);
    });
  });

  test('assets stay under their headers and deleting an asset removes its empty header', () async {
    await addRemote('asset-a', createdAt: DateTime(2026, 4, 26, 10));
    await addRemote('asset-b', createdAt: DateTime(2026, 4, 26, 12));
    await addRemote('ghost', createdAt: DateTime(2026, 4, 26, 11), localDateTime: DateTime.utc(2027, 3, 4, 12));

    expect(await headerForEachAsset(GroupAssetsBy.day), [
      ('ghost', '2027-03-04'),
      ('asset-b', '2026-04-26'),
      ('asset-a', '2026-04-26'),
    ]);

    await ctx.db.remoteAssetEntity.deleteWhere((row) => row.id.equals('ghost'));
    final buckets = await ctx.db.mergedAssetDrift
        .mergedBucket(
          groupBy: GroupAssetsBy.day.index,
          userIds: [userId],
          viewActive: false,
          showLocal: true,
          member_filter: (_, _, member) => member.privateFilter(_filter(false, userId)),
          asset_filter: (asset, _) => asset.privateFilter(_filter(false, userId)),
          groupAutoStacks: true,
        )
        .get();
    expect(buckets.map((b) => b.bucketDate), ['2026-04-26']);
    expect(buckets.single.assetCount, 2);
  });

  test('same-day assets order by createdAt like the web timeline', () async {
    await addRemote(
      'shot-late-upload-early',
      createdAt: DateTime.utc(2026, 7, 24, 1),
      localDateTime: DateTime.utc(2026, 7, 24, 22),
    );
    await addRemote(
      'shot-early-upload-late',
      createdAt: DateTime.utc(2026, 7, 24, 15),
      localDateTime: DateTime.utc(2026, 7, 24, 8),
    );

    expect(await headerForEachAsset(GroupAssetsBy.day), [
      ('shot-early-upload-late', '2026-07-24'),
      ('shot-late-upload-early', '2026-07-24'),
    ]);
  });

  test('device only assets are interleaved with remote assets by the date shown', () async {
    await addRemote('remote', createdAt: DateTime.utc(2024, 4, 26, 3), localDateTime: DateTime.utc(2024, 4, 26, 10));
    await ctx.newLocalAlbum(id: 'album', backupSelection: .selected);
    await ctx.newLocalAsset(id: 'device', createdAt: DateTime(2024, 4, 26, 14));
    await ctx.newLocalAlbumAsset(albumId: 'album', assetId: 'device');
    await addRemote('older', createdAt: DateTime.utc(2024, 4, 25, 3), localDateTime: DateTime.utc(2024, 4, 25, 10));

    expect(await headerForEachAsset(GroupAssetsBy.day), [
      ('device', '2024-04-26'),
      ('remote', '2024-04-26'),
      ('older', '2024-04-25'),
    ]);
  });

  test('month grouping keeps every asset under its own month header', () async {
    await addRemote('may', createdAt: DateTime.utc(2024, 4, 30, 23), localDateTime: DateTime.utc(2024, 5, 1, 8));
    await addRemote('april', createdAt: DateTime.utc(2024, 5, 1, 1), localDateTime: DateTime.utc(2024, 4, 30, 20));

    expect(await headerForEachAsset(GroupAssetsBy.month), [('may', '2024-05'), ('april', '2024-04')]);
  });
}
