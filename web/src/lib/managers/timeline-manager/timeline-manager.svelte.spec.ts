import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import {
  findClosestTimelineMonthForDate,
  getTimelineMonthByDate,
} from '#lib/managers/timeline-manager/internal/search-support.svelte.ts';
import { websocketEvents } from '#lib/stores/websocket.ts';
import { fromISODateTimeUTCToObject, fromTimelinePlainDateTime } from '#lib/utils/timeline-util.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import {
  AssetOrderBy,
  AssetVisibility,
  StackSource,
  type AssetResponseDto,
  type TimeBucketAssetResponseDto,
  type TimeBucketsResponseDto,
} from '@immich/sdk';
import { Settings } from 'luxon';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { TimelineManager } from './timeline-manager.svelte';
import type { TimelineMonth } from './timeline-month.svelte';
import type { TimelineAsset, TimelineManagerOptions } from './types';

async function getAssets(timelineManager: TimelineManager) {
  const assets = [];
  for await (const asset of timelineManager.assetsIterator()) {
    assets.push(asset);
  }
  return assets;
}

const toResponseDto = (...timelineAsset: TimelineAsset[]) => {
  const bucketAssets: TimeBucketAssetResponseDto = {
    city: [],
    country: [],
    duration: [],
    id: [],
    visibility: [],
    isFavorite: [],
    isImage: [],
    isTrashed: [],
    isPrivate: [],
    livePhotoVideoId: [],
    fileCreatedAt: [],
    localOffsetHours: [],
    createdAt: [],
    ownerId: [],
    projectionType: [],
    ratio: [],
    stack: [],
    thumbhash: [],
  };
  for (const asset of timelineAsset) {
    const fileCreatedAt = fromTimelinePlainDateTime(asset.fileCreatedAt).toISO();
    bucketAssets.city?.push(asset.city);
    bucketAssets.country?.push(asset.country);
    bucketAssets.duration.push(asset.duration!);
    bucketAssets.id.push(asset.id);
    bucketAssets.visibility.push(asset.visibility);
    bucketAssets.isFavorite.push(asset.isFavorite);
    bucketAssets.isImage.push(asset.isImage);
    bucketAssets.isTrashed.push(asset.isTrashed);
    bucketAssets.isPrivate.push(asset.isPrivate);
    bucketAssets.livePhotoVideoId.push(asset.livePhotoVideoId!);
    bucketAssets.fileCreatedAt.push(fileCreatedAt);
    bucketAssets.ownerId.push(asset.ownerId);
    bucketAssets.projectionType.push(asset.projectionType!);
    bucketAssets.ratio.push(asset.ratio);
    bucketAssets.stack?.push(asset.stack ? [asset.stack.id, asset.stack.assetCount.toString()] : null);
    bucketAssets.thumbhash.push(asset.thumbhash!);
  }

  return bucketAssets;
};

// a class instance, so the manager's $state field does not wrap it in a proxy
class FakeScrollable {
  scrollTop = 0;
  scrollTo({ top }: { top: number }) {
    this.scrollTop = top;
  }
  scrollBy(_: number, y: number) {
    this.scrollTop += y;
  }
}

function deriveLocalDateTimeFromFileCreatedAt(arg: TimelineAsset): TimelineAsset {
  return {
    ...arg,
    localDateTime: arg.fileCreatedAt,
  };
}

type Context = { api: Mock['api'] };

const mockTimeBuckets = (
  api: Mock['api'],
  timeBuckets: TimeBucketsResponseDto[],
  bucketAssetsResponse: Record<string, TimeBucketAssetResponseDto>,
) =>
  api.on({
    getTimeBuckets: () => ({ json: timeBuckets }),
    getTimeBucket: ({ params }) => ({ json: bucketAssetsResponse[params.timeBucket] }),
  });

describe('TimelineManager', () => {
  describe('init', () => {
    let timelineManager: TimelineManager;

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      api.on({
        getTimeBuckets: () => ({
          json: [
            { count: 1, timeBucket: '2024-03-01' },
            { count: 100, timeBucket: '2024-02-01' },
            { count: 3, timeBucket: '2024-01-01' },
          ],
        }),
        getTimeBucket: () => new Promise(() => {}),
      });
      await timelineManager.updateViewport({ width: 1588, height: 1000 });
      await tick();
    });

    test('should load months in viewport', ({ api }) => {
      expect(api.getTimeBuckets.calls).toHaveLength(1);
      expect(api.getTimeBucket.calls).toHaveLength(2);
    });

    test('calculates month height', () => {
      const plainMonths = timelineManager.months.map((month) => ({
        year: month.yearMonth.year,
        month: month.yearMonth.month,
        height: month.height,
      }));

      expect(plainMonths).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ year: 2024, month: 3, height: 283 }),
          expect.objectContaining({ year: 2024, month: 2, height: 3808 }),
          expect.objectContaining({ year: 2024, month: 1, height: 283 }),
        ]),
      );
    });

    test('calculates timeline height', () => {
      expect(timelineManager.totalViewerHeight).toBe(4434);
    });
  });

  describe('loadTimelineMonth', () => {
    let timelineManager: TimelineManager;
    const bucketAssets: Record<string, TimelineAsset[]> = {
      '2024-01-03T00:00:00.000Z': factory
        .many(1, () => factory.timelineAsset())
        .map((asset) =>
          deriveLocalDateTimeFromFileCreatedAt({
            ...asset,
            fileCreatedAt: fromISODateTimeUTCToObject('2024-03-01T00:00:00.000Z'),
          }),
        ),
      '2024-01-01T00:00:00.000Z': factory
        .many(3, () => factory.timelineAsset())
        .map((asset) =>
          deriveLocalDateTimeFromFileCreatedAt({
            ...asset,
            fileCreatedAt: fromISODateTimeUTCToObject('2024-01-01T00:00:00.000Z'),
          }),
        ),
    };
    const bucketAssetsResponse: Record<string, TimeBucketAssetResponseDto> = Object.fromEntries(
      Object.entries(bucketAssets).map(([key, assets]) => [key, toResponseDto(...assets)]),
    );
    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      mockTimeBuckets(
        api,
        [
          { count: 1, timeBucket: '2024-03-01T00:00:00.000Z' },
          { count: 3, timeBucket: '2024-01-01T00:00:00.000Z' },
        ],
        bucketAssetsResponse,
      );
      await timelineManager.updateViewport({ width: 1588, height: 0 });
    });

    test('loads a month', async ({ api }) => {
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 })?.getAssets().length).toEqual(0);
      await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
      expect(api.getTimeBucket.calls).toHaveLength(1);
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 })?.getAssets().length).toEqual(3);
    });

    test('ignores invalid months', async ({ api }) => {
      await timelineManager.loadTimelineMonth({ year: 2023, month: 1 });
      expect(api.getTimeBucket).not.toHaveBeenCalled();
    });

    test('cancels month loading', async () => {
      const month = getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 })!;
      void timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
      const abortSpy = vi.spyOn(month!.loader!.cancelToken!, 'abort');
      month?.cancel();
      expect(abortSpy).toHaveBeenCalledOnce();
      await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 })?.getAssets().length).toEqual(3);
    });

    test('prevents loading months multiple times', async ({ api }) => {
      await Promise.all([
        timelineManager.loadTimelineMonth({ year: 2024, month: 1 }),
        timelineManager.loadTimelineMonth({ year: 2024, month: 1 }),
      ]);
      expect(api.getTimeBucket.calls).toHaveLength(1);

      await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
      expect(api.getTimeBucket.calls).toHaveLength(1);
    });

    test('allows loading a canceled month', async () => {
      const month = getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 })!;
      const loadPromise = timelineManager.loadTimelineMonth({ year: 2024, month: 1 });

      month.cancel();
      await loadPromise;
      expect(month?.getAssets().length).toEqual(0);

      await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
      expect(month!.getAssets().length).toEqual(3);
    });
  });

  describe('concurrent timelines', () => {
    const [first, second] = ['2024-01-05T00:00:00.000Z', '2024-01-06T00:00:00.000Z'].map((date) =>
      factory.timelineAsset({ isFavorite: true, fileCreatedAt: fromISODateTimeUTCToObject(date) }),
    );

    beforeEach<Context>(({ api }) => {
      api.on({
        getTimeBuckets: ({ params = {} }) => ({
          json: params.isFavorite
            ? [{ count: 1, timeBucket: '2024-01-01T00:00:00.000Z' }]
            : [
                { count: 1, timeBucket: '2024-02-01T00:00:00.000Z' },
                { count: 2, timeBucket: '2024-01-01T00:00:00.000Z' },
              ],
        }),
        getTimeBucket: ({ params }) => ({
          json: params.isFavorite ? toResponseDto(first) : toResponseDto(first, second),
        }),
      });
    });

    test('loads months for each timeline options', async () => {
      const [all, favorites] = [new TimelineManager(), new TimelineManager()];

      await Promise.all([all.updateOptions({}), favorites.updateOptions({ isFavorite: true })]);

      expect(all.months).toHaveLength(2);
      expect(favorites.months).toHaveLength(1);
    });

    test('loads month assets for each timeline options', async () => {
      const [all, favorites] = [new TimelineManager(), new TimelineManager()];
      await Promise.all([all.updateOptions({}), favorites.updateOptions({ isFavorite: true })]);

      await Promise.all([
        all.loadTimelineMonth({ year: 2024, month: 1 }),
        favorites.loadTimelineMonth({ year: 2024, month: 1 }),
      ]);

      expect(getTimelineMonthByDate(all, { year: 2024, month: 1 })?.getAssets()).toHaveLength(2);
      expect(getTimelineMonthByDate(favorites, { year: 2024, month: 1 })?.getAssets()).toHaveLength(1);
    });
  });

  describe('loadTimelineMonth ordered by upload date', () => {
    afterEach(() => {
      Settings.defaultZone = 'system';
    });

    test('groups recently added assets by the local upload day', async ({ api }) => {
      Settings.defaultZone = 'Pacific/Auckland';
      const asset = factory.timelineAsset({ fileCreatedAt: fromISODateTimeUTCToObject('2024-01-05T12:00:00.000Z') });
      mockTimeBuckets(api, [{ count: 1, timeBucket: '2024-01-01T00:00:00.000Z' }], {
        '2024-01-01T00:00:00.000Z': { ...toResponseDto(asset), createdAt: ['2024-01-10T23:30:00.000Z'] },
      });
      const timelineManager = new TimelineManager();
      await timelineManager.updateOptions({ orderBy: AssetOrderBy.CreatedAt });

      await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });

      const month = getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 });
      expect(month?.timelineDays.map(({ day }) => day)).toEqual([11]);
    });
  });

  describe('upsertAssets', () => {
    let timelineManager: TimelineManager;

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });

      await timelineManager.updateViewport({ width: 1588, height: 1000 });
    });

    test('is empty initially', () => {
      expect(timelineManager.months.length).toEqual(0);
      expect(timelineManager.assetCount).toEqual(0);
    });

    test('adds assets to new month', () => {
      const asset = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
        }),
      );
      timelineManager.upsertAssets([asset]);

      expect(timelineManager.months.length).toEqual(1);
      expect(timelineManager.assetCount).toEqual(1);
      expect(timelineManager.months[0].getAssets().length).toEqual(1);
      expect(timelineManager.months[0].yearMonth.year).toEqual(2024);
      expect(timelineManager.months[0].yearMonth.month).toEqual(1);
      expect(timelineManager.months[0].getFirstAsset().id).toEqual(asset.id);
    });

    test('adds assets to existing month', () => {
      const [assetOne, assetTwo] = factory
        .many(2, () =>
          factory.timelineAsset({
            fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
          }),
        )
        .map((asset) => deriveLocalDateTimeFromFileCreatedAt(asset));
      timelineManager.upsertAssets([assetOne]);
      timelineManager.upsertAssets([assetTwo]);

      expect(timelineManager.months.length).toEqual(1);
      expect(timelineManager.assetCount).toEqual(2);
      expect(timelineManager.months[0].getAssets().length).toEqual(2);
      expect(timelineManager.months[0].yearMonth.year).toEqual(2024);
      expect(timelineManager.months[0].yearMonth.month).toEqual(1);
    });

    test('orders assets in months by descending date', () => {
      const assetOne = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
        }),
      );
      const assetTwo = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-15T12:00:00.000Z'),
        }),
      );
      const assetThree = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-16T12:00:00.000Z'),
        }),
      );
      timelineManager.upsertAssets([assetOne, assetTwo, assetThree]);

      const month = getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 });
      expect(month).not.toBeNull();
      expect(month?.getAssets().length).toEqual(3);
      expect(month?.getAssets()[0].id).toEqual(assetOne.id);
      expect(month?.getAssets()[1].id).toEqual(assetThree.id);
      expect(month?.getAssets()[2].id).toEqual(assetTwo.id);
    });

    test('orders months by descending date', () => {
      const assetOne = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
        }),
      );
      const assetTwo = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-04-20T12:00:00.000Z'),
        }),
      );
      const assetThree = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2023-01-20T12:00:00.000Z'),
        }),
      );
      timelineManager.upsertAssets([assetOne, assetTwo, assetThree]);

      expect(timelineManager.months.length).toEqual(3);
      expect(timelineManager.months[0].yearMonth.year).toEqual(2024);
      expect(timelineManager.months[0].yearMonth.month).toEqual(4);

      expect(timelineManager.months[1].yearMonth.year).toEqual(2024);
      expect(timelineManager.months[1].yearMonth.month).toEqual(1);

      expect(timelineManager.months[2].yearMonth.year).toEqual(2023);
      expect(timelineManager.months[2].yearMonth.month).toEqual(1);
    });

    test('updates existing asset', () => {
      const updateAssetsSpy = vi.spyOn(timelineManager, 'upsertAssets');
      const asset = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset());
      timelineManager.upsertAssets([asset]);

      expect(updateAssetsSpy).toHaveBeenCalledWith([asset]);
      expect(timelineManager.assetCount).toEqual(1);
    });

    test('ignores new assets that do not match the tag filter', async () => {
      await timelineManager.updateOptions({ tagId: 'tag-1' });

      const matching = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset({ tags: ['tag-1'] }));
      const unrelated = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset({ tags: ['tag-2'] }));

      timelineManager.upsertAssets([matching, unrelated]);

      expect(await getAssets(timelineManager)).toEqual([matching]);
    });

    // disabled due to the wasm Justified Layout import
    test('ignores trashed assets when isTrashed is true', async () => {
      const asset = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset({ isTrashed: false }));
      const trashedAsset = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset({ isTrashed: true }));

      const timelineManager = new TimelineManager();
      await timelineManager.updateOptions({ isTrashed: true });
      timelineManager.upsertAssets([asset, trashedAsset]);
      expect(await getAssets(timelineManager)).toEqual([trashedAsset]);
    });
  });

  describe('upsertAssets - updating existing', () => {
    let timelineManager: TimelineManager;

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });

      await timelineManager.updateViewport({ width: 1588, height: 1000 });
    });

    test('updates an asset', () => {
      const asset = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset({ isFavorite: false }));
      const updatedAsset = { ...asset, isFavorite: true };

      timelineManager.upsertAssets([asset]);
      expect(timelineManager.assetCount).toEqual(1);
      expect(timelineManager.months[0].getFirstAsset().isFavorite).toEqual(false);

      timelineManager.upsertAssets([updatedAsset]);
      expect(timelineManager.assetCount).toEqual(1);
      expect(timelineManager.months[0].getFirstAsset().isFavorite).toEqual(true);
    });

    test('asset moves months when asset date changes', () => {
      const asset = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
        }),
      );
      const updatedAsset = deriveLocalDateTimeFromFileCreatedAt({
        ...asset,
        fileCreatedAt: fromISODateTimeUTCToObject('2024-03-20T12:00:00.000Z'),
      });

      timelineManager.upsertAssets([asset]);
      expect(timelineManager.months.length).toEqual(1);
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 })).not.toBeUndefined();
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 })?.getAssets().length).toEqual(1);

      timelineManager.upsertAssets([updatedAsset]);
      expect(timelineManager.months.length).toEqual(2);
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 })).not.toBeUndefined();
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 })?.getAssets().length).toEqual(0);
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 3 })).not.toBeUndefined();
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 3 })?.getAssets().length).toEqual(1);
    });

    test('asset is removed during upsert when TimelineManager if visibility changes', async () => {
      await timelineManager.updateOptions({
        visibility: AssetVisibility.Archive,
      });
      const fixture = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          visibility: AssetVisibility.Archive,
        }),
      );

      timelineManager.upsertAssets([fixture]);
      expect(timelineManager.assetCount).toEqual(1);

      const updated = Object.freeze({ ...fixture, visibility: AssetVisibility.Timeline });
      timelineManager.upsertAssets([updated]);
      expect(timelineManager.assetCount).toEqual(0);

      timelineManager.upsertAssets([{ ...fixture, visibility: AssetVisibility.Archive }]);
      expect(timelineManager.assetCount).toEqual(1);
    });

    test('asset is removed during upsert when TimelineManager if isFavorite changes', async () => {
      await timelineManager.updateOptions({
        isFavorite: true,
      });
      const fixture = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          isFavorite: true,
        }),
      );

      timelineManager.upsertAssets([fixture]);
      expect(timelineManager.assetCount).toEqual(1);

      const updated = Object.freeze({ ...fixture, isFavorite: false });
      timelineManager.upsertAssets([updated]);
      expect(timelineManager.assetCount).toEqual(0);

      timelineManager.upsertAssets([{ ...fixture, isFavorite: true }]);
      expect(timelineManager.assetCount).toEqual(1);
    });

    test('asset is removed during upsert when TimelineManager if isTrashed changes', async () => {
      await timelineManager.updateOptions({
        isTrashed: true,
      });
      const fixture = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          isTrashed: true,
        }),
      );

      timelineManager.upsertAssets([fixture]);
      expect(timelineManager.assetCount).toEqual(1);

      const updated = Object.freeze({ ...fixture, isTrashed: false });
      timelineManager.upsertAssets([updated]);
      expect(timelineManager.assetCount).toEqual(0);

      timelineManager.upsertAssets([{ ...fixture, isTrashed: true }]);
      expect(timelineManager.assetCount).toEqual(1);
    });
  });

  describe('destroy', () => {
    test('does not subscribe to live events when destroyed while the timeline is still loading', async ({ api }) => {
      const requested = Promise.withResolvers<void>();
      const response = Promise.withResolvers<{ json: TimeBucketsResponseDto[] }>();
      api.on({
        getTimeBuckets: () => {
          requested.resolve();
          return response.promise;
        },
      });
      const subscribe = vi.spyOn(websocketEvents, 'on');
      const sut = new TimelineManager();
      const loading = sut.updateOptions({});
      await requested.promise;

      sut.destroy();

      response.resolve({ json: [] });
      await loading;
      expect(subscribe).not.toHaveBeenCalled();
      expect(sut.isInitialized).toBe(false);
    });
  });

  describe('AssetUpdate events', () => {
    let timelineManager: TimelineManager;

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });

      await timelineManager.updateViewport({ width: 1588, height: 1000 });
      await timelineManager.updateOptions({ albumId: 'album-id' });
    });

    afterEach(() => {
      timelineManager.destroy();
    });

    test('ignores unknown assets for album timelines', () => {
      eventManager.emit('AssetUpdate', factory.asset());

      expect(timelineManager.assetCount).toEqual(0);
      expect(timelineManager.months).toHaveLength(0);
    });

    test('updates existing assets in the timeline', () => {
      const existing = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset({ isFavorite: false }));

      timelineManager.upsertAssets([existing]);
      eventManager.emit(
        'AssetUpdate',
        factory.asset({
          id: existing.id,
          ownerId: existing.ownerId,
          isFavorite: true,
          isTrashed: existing.isTrashed,
          visibility: existing.visibility,
        }),
      );

      expect(timelineManager.assetCount).toEqual(1);
      expect(timelineManager.months[0].getFirstAsset().isFavorite).toEqual(true);
    });
  });

  describe('AssetsRestore events', () => {
    let timelineManager: TimelineManager;

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });

      await timelineManager.updateViewport({ width: 1588, height: 1000 });
    });

    afterEach(() => {
      timelineManager.destroy();
    });

    test('puts assets restored from the trash back in the timeline', async () => {
      await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline });
      const restored = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({ isTrashed: false, visibility: AssetVisibility.Timeline }),
      );

      eventManager.emit('AssetsRestore', [restored]);

      expect(timelineManager.assetCount).toEqual(1);
      expect(timelineManager.months[0].getFirstAsset().id).toEqual(restored.id);
    });

    test('leaves out restored assets the timeline does not show', async () => {
      await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline });
      const archived = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({ isTrashed: false, visibility: AssetVisibility.Archive }),
      );

      eventManager.emit('AssetsRestore', [archived]);

      expect(timelineManager.assetCount).toEqual(0);
    });

    test('does not add restored assets to the trash timeline', async () => {
      await timelineManager.updateOptions({ isTrashed: true });

      eventManager.emit('AssetsRestore', [
        deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset({ isTrashed: false })),
      ]);

      expect(timelineManager.assetCount).toEqual(0);
    });
  });

  describe('private mode', () => {
    let timelineManager: TimelineManager;

    // the getTimeBuckets params of every request made after a given number of earlier requests
    const timeBucketsParams = (api: Mock['api'], since: number) =>
      api.getTimeBuckets.calls.slice(since).map(({ params }) => params);

    beforeEach<Context>(async ({ api }) => {
      privateModeManager.enabled = false;
      timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });

      await timelineManager.updateViewport({ width: 1588, height: 1000 });
      await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline });
    });

    afterEach(() => {
      privateModeManager.enabled = false;
      timelineManager.destroy();
    });

    test('does not refetch through updateOptions when the options are unchanged', async ({ api }) => {
      const since = api.getTimeBuckets.calls.length;

      await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline });

      expect(timeBucketsParams(api, since)).toHaveLength(0);
    });

    test('refetches with the same options on reset', async ({ api }) => {
      const since = api.getTimeBuckets.calls.length;

      await timelineManager.reset();

      const params = timeBucketsParams(api, since);
      expect(params).toHaveLength(1);
      expect(params[0]).toMatchObject({ visibility: AssetVisibility.Timeline });
    });

    test('resets when private mode changes', async ({ api }) => {
      const reset = vi.spyOn(timelineManager, 'reset');
      const since = api.getTimeBuckets.calls.length;

      eventManager.emit('PrivateModeChange', true);

      await vi.waitFor(() => expect(reset).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(timeBucketsParams(api, since).length).toBeGreaterThan(0));
    });

    test('drops private assets while the mode is off', () => {
      const asset = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({ isPrivate: true, visibility: AssetVisibility.Timeline }),
      );

      timelineManager.upsertAssets([asset]);

      expect(timelineManager.isExcluded(asset)).toBe(true);
      expect(timelineManager.assetCount).toEqual(0);
    });

    test('keeps private assets while the mode is on', () => {
      privateModeManager.enabled = true;
      const asset = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({ isPrivate: true, visibility: AssetVisibility.Timeline }),
      );

      timelineManager.upsertAssets([asset]);

      expect(timelineManager.isExcluded(asset)).toBe(false);
      expect(timelineManager.assetCount).toEqual(1);
    });

    test('removes an asset that becomes private through an AssetUpdate event while the mode is off', () => {
      const existing = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({ isPrivate: false, visibility: AssetVisibility.Timeline }),
      );
      timelineManager.upsertAssets([existing]);
      expect(timelineManager.assetCount).toEqual(1);

      eventManager.emit(
        'AssetUpdate',
        factory.asset({
          id: existing.id,
          ownerId: existing.ownerId,
          isPrivate: true,
          isFavorite: existing.isFavorite,
          isTrashed: existing.isTrashed,
          visibility: existing.visibility,
        }),
      );

      expect(timelineManager.assetCount).toEqual(0);
    });

    test('removes assets marked private through an AssetsUpdate event while the mode is off', () => {
      const existing = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({ isPrivate: false, visibility: AssetVisibility.Timeline }),
      );
      timelineManager.upsertAssets([existing]);

      eventManager.emit('AssetsUpdate', { ids: [existing.id], isPrivate: true });

      expect(timelineManager.assetCount).toEqual(0);
    });

    test('keeps assets marked private through an AssetsUpdate event while the mode is on', () => {
      privateModeManager.enabled = true;
      const existing = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({ isPrivate: false, visibility: AssetVisibility.Timeline }),
      );
      timelineManager.upsertAssets([existing]);

      eventManager.emit('AssetsUpdate', { ids: [existing.id], isPrivate: true });

      expect(timelineManager.assetCount).toEqual(1);
      expect(timelineManager.months[0].getFirstAsset().isPrivate).toBe(true);
    });

    test('only keeps private assets on a private-only timeline', async () => {
      privateModeManager.enabled = true;
      await timelineManager.updateOptions({ isPrivate: true });

      const plain = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset({ isPrivate: false }));
      const secret = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset({ isPrivate: true }));

      expect(timelineManager.isExcluded(plain)).toBe(true);
      expect(timelineManager.isExcluded(secret)).toBe(false);
    });

    test('does not reload a private-only timeline once the mode is off', async ({ api }) => {
      privateModeManager.enabled = true;
      await timelineManager.updateOptions({ isPrivate: true });
      const since = api.getTimeBuckets.calls.length;

      privateModeManager.enabled = false;
      await timelineManager.reset();

      expect(timeBucketsParams(api, since)).toHaveLength(0);
    });

    test('refetches on PrivateModeChange for every live instance', async ({ api }) => {
      // e.g. the favorites page after navigating away from the photos page
      const favorites = new TimelineManager();
      await favorites.updateViewport({ width: 1588, height: 1000 });
      await favorites.updateOptions({ isFavorite: true, withStacked: true });
      const since = api.getTimeBuckets.calls.length;

      eventManager.emit('PrivateModeChange', true);

      // managers from other describes may still be subscribed, so only look for these two option sets
      await vi.waitFor(() =>
        expect(timeBucketsParams(api, since)).toContainEqual(
          expect.objectContaining({ visibility: AssetVisibility.Timeline }),
        ),
      );
      await vi.waitFor(() =>
        expect(timeBucketsParams(api, since)).toContainEqual(
          expect.objectContaining({ isFavorite: true, withStacked: true }),
        ),
      );
      favorites.destroy();
    });

    test('still refetches on a manager created before an older one was destroyed (page navigation)', async ({
      api,
    }) => {
      // the new page's manager subscribes first, then the old page's manager is destroyed
      const older = timelineManager;
      const newer = new TimelineManager();
      await newer.updateViewport({ width: 1588, height: 1000 });
      await newer.updateOptions({ isFavorite: true });
      older.destroy();
      const since = api.getTimeBuckets.calls.length;

      eventManager.emit('PrivateModeChange', false);

      await vi.waitFor(() =>
        expect(timeBucketsParams(api, since)).toContainEqual(expect.objectContaining({ isFavorite: true })),
      );
      expect(timeBucketsParams(api, since)).not.toContainEqual(
        expect.objectContaining({ visibility: AssetVisibility.Timeline }),
      );
      newer.destroy();
      timelineManager = new TimelineManager();
    });

    test('does not let months discarded by a reset shift the new layout', async ({ api }) => {
      // the first bucket request (the only month, so it is in the viewport) stays in flight across the reset
      let finishStaleLoad: (response: { json: TimeBucketAssetResponseDto }) => void = () => {};
      let staleLoadPending = true;
      api.on({
        getTimeBuckets: () => ({ json: [{ count: 100, timeBucket: '2024-02-01T00:00:00.000Z' }] }),
        getTimeBucket: () => {
          if (staleLoadPending) {
            staleLoadPending = false;
            return new Promise<{ json: TimeBucketAssetResponseDto }>((resolve) => (finishStaleLoad = resolve));
          }
          return { json: toResponseDto() };
        },
      });
      await timelineManager.reset();
      const stale = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      expect(stale.loader?.loading).toBe(true);

      await timelineManager.reset();

      const fresh = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      expect(fresh).not.toBe(stale);
      const freshTops = timelineManager.months.map((month) => month.top);

      // the reset cancelled the stale load, and even a late layout of the stale month leaves the new months alone
      expect(stale.loader?.loading).toBe(false);
      finishStaleLoad({
        json: toResponseDto(
          ...factory
            .many(100, () => factory.timelineAsset())
            .map((asset) =>
              deriveLocalDateTimeFromFileCreatedAt({
                ...asset,
                fileCreatedAt: fromISODateTimeUTCToObject('2024-02-01T00:00:00.000Z'),
              }),
            ),
        ),
      });
      await tick();
      stale.height += 5000;

      expect(stale.isLoaded).toBe(false);
      expect(timelineManager.months.map((month) => month.top)).toEqual(freshTops);
    });

    test('stays initialized across repeated resets', async ({ api }) => {
      // the init task re-arms without releasing the websocket, so connect() used to throw on the second run
      const since = api.getTimeBuckets.calls.length;

      await timelineManager.reset();
      await timelineManager.reset();

      expect(timelineManager.initTask.executed).toBe(true);
      expect(timelineManager.isInitialized).toBe(true);
      expect(timeBucketsParams(api, since)).toHaveLength(2);
    });
  });

  describe('scroll anchor across resets', () => {
    let timelineManager: TimelineManager;
    let hiddenAssetId: string | undefined;
    let privateAssetIds: Set<string>;
    const scrollable = new FakeScrollable();
    const monthAssets = (count: number, timeBucket: string) =>
      factory
        .many(count, () => factory.timelineAsset())
        .map((asset) =>
          deriveLocalDateTimeFromFileCreatedAt({ ...asset, fileCreatedAt: fromISODateTimeUTCToObject(timeBucket) }),
        );
    const bucketAssets: Record<string, TimelineAsset[]> = {
      '2024-03-01T00:00:00.000Z': monthAssets(1, '2024-03-01T00:00:00.000Z'),
      '2024-02-01T00:00:00.000Z': monthAssets(100, '2024-02-01T00:00:00.000Z'),
      '2024-01-01T00:00:00.000Z': monthAssets(3, '2024-01-01T00:00:00.000Z'),
    };

    // the first asset whose box crosses the viewport top, and how far below the viewport top it starts
    const findAnchor = (month: TimelineMonth, viewportTop: number) => {
      for (const asset of month.assetsIterator()) {
        const position = month.findAssetAbsolutePosition(asset.id)!;
        if (position.top + position.height > viewportTop) {
          return { id: asset.id, offset: position.top - viewportTop };
        }
      }
      throw new Error('no asset intersects the viewport top');
    };

    beforeEach<Context>(async ({ api }) => {
      privateModeManager.enabled = false;
      hiddenAssetId = undefined;
      privateAssetIds = new Set();
      scrollable.scrollTop = 0;
      timelineManager = new TimelineManager();
      timelineManager.scrollableElement = scrollable as unknown as HTMLElement;
      api.on({
        getTimeBuckets: () => ({
          json: [
            { count: 1, timeBucket: '2024-03-01T00:00:00.000Z' },
            { count: 100, timeBucket: '2024-02-01T00:00:00.000Z' },
            { count: 3, timeBucket: '2024-01-01T00:00:00.000Z' },
          ],
        }),
        getTimeBucket: ({ params }) => ({
          json: toResponseDto(
            ...bucketAssets[params.timeBucket]
              .filter((asset) => asset.id !== hiddenAssetId)
              .map((asset) => ({ ...asset, isPrivate: privateAssetIds.has(asset.id) })),
          ),
        }),
      });

      await timelineManager.updateViewport({ width: 1588, height: 1000 });
      await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline });
      await timelineManager.loadTimelineMonth({ year: 2024, month: 2 });

      // scroll into the middle of February, then let the manager see the new position
      scrollable.scrollTop = 2000;
      timelineManager.updateSlidingWindow();
    });

    afterEach(() => {
      timelineManager.destroy();
    });

    test('keeps the anchored asset at the same offset after a reset', async () => {
      const before = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      const anchor = findAnchor(before, 2000);

      await timelineManager.reset();

      const after = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      expect(after).not.toBe(before);
      expect(after.isLoaded).toBe(true);
      const position = after.findAssetAbsolutePosition(anchor.id)!;
      expect(position.top - timelineManager.scrollTop).toBe(anchor.offset);
      expect(timelineManager.scrollTop).toBe(2000);
    });

    test('puts the photo closest in time at the same offset when the anchored asset is gone', async () => {
      const before = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      const anchor = findAnchor(before, 2000);
      const ids = [...before.assetsIterator()].map((asset) => asset.id);
      // every photo of the month shares one timestamp, so the photo that took the anchor's place wins
      const next = ids[ids.indexOf(anchor.id) + 1];
      // the anchored asset became hidden (e.g. it is private and the mode turned off)
      hiddenAssetId = anchor.id;

      await timelineManager.reset();

      const after = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      expect(after.isLoaded).toBe(true);
      expect(after.findAssetById({ id: anchor.id })).toBeUndefined();
      const position = after.findAssetAbsolutePosition(next)!;
      expect(position.top - timelineManager.scrollTop).toBe(anchor.offset);
    });

    test('returns to the original asset when a filter is toggled away and back without scrolling', async () => {
      const before = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      const anchor = findAnchor(before, 2000);

      // e.g. a view that hides the anchored asset, then back to a view that shows it
      hiddenAssetId = anchor.id;
      await timelineManager.reset();
      hiddenAssetId = undefined;
      await timelineManager.reset();

      const after = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      const position = after.findAssetAbsolutePosition(anchor.id)!;
      expect(position.top - timelineManager.scrollTop).toBe(anchor.offset);
    });

    test('anchors on what is on screen again once the user scrolled after a stand-in was used', async () => {
      const before = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      const anchor = findAnchor(before, 2000);
      hiddenAssetId = anchor.id;
      await timelineManager.reset();

      timelineManager.scrollTo(timelineManager.scrollTop + 600);
      timelineManager.updateSlidingWindow();
      const scrolled = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      const current = findAnchor(scrolled, timelineManager.scrollTop);
      hiddenAssetId = undefined;
      await timelineManager.reset();

      const after = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      const position = after.findAssetAbsolutePosition(current.id)!;
      expect(position.top - timelineManager.scrollTop).toBe(current.offset);
    });

    test('does not look up a private asset that is gone because private mode was turned off', async ({ api }) => {
      privateModeManager.enabled = true;
      const before = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      const anchor = findAnchor(before, 2000);
      privateAssetIds.add(anchor.id);
      await timelineManager.reset();
      const ids = [...getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!.assetsIterator()].map(
        (asset) => asset.id,
      );
      const next = ids[ids.indexOf(anchor.id) + 1];
      expect(api.getAssetInfo).not.toHaveBeenCalled();

      privateModeManager.enabled = false;
      hiddenAssetId = anchor.id;
      await timelineManager.reset();

      const after = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;
      const position = after.findAssetAbsolutePosition(next)!;
      expect(position.top - timelineManager.scrollTop).toBe(anchor.offset);
      expect(api.getAssetInfo).not.toHaveBeenCalled();
    });

    test('lands in the closest month when the whole month of the anchored asset is gone', async ({ api }) => {
      api.on({
        getTimeBuckets: () => ({
          json: [
            { count: 1, timeBucket: '2024-03-01T00:00:00.000Z' },
            { count: 3, timeBucket: '2024-01-01T00:00:00.000Z' },
          ],
        }),
      });

      await timelineManager.reset();

      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })).toBeUndefined();
      const closest = findClosestTimelineMonthForDate(timelineManager.months, { year: 2024, month: 2 })!;
      expect(timelineManager.scrollTop).toBeGreaterThanOrEqual(closest.top);
      expect(timelineManager.scrollTop).toBeLessThanOrEqual(closest.top + closest.height);
    });

    test('restores the anchor after a reset while scrolled to the bottom with every month loaded', async () => {
      for (const month of timelineManager.months) {
        await timelineManager.loadTimelineMonth(month.yearMonth);
      }
      const bottom = timelineManager.totalViewerHeight - 1000;
      timelineManager.scrollTo(bottom);
      const before = timelineManager.months.find((month) => month.isInViewport)!;
      const anchor = findAnchor(before, bottom);

      await timelineManager.reset();

      const after = getTimelineMonthByDate(timelineManager, before.yearMonth)!;
      expect(after).not.toBe(before);
      const position = after.findAssetAbsolutePosition(anchor.id)!;
      expect(position.top - timelineManager.scrollTop).toBe(anchor.offset);
    });

    test('leaves a timeline scrolled to the top alone', async () => {
      timelineManager.scrollTo(0);

      await timelineManager.reset();

      expect(timelineManager.scrollTop).toBe(0);
    });
  });

  describe('scroll anchor across option changes', () => {
    let timelineManager: TimelineManager;
    const scrollable = new FakeScrollable();
    const februaryAssets = factory
      .many(100, () => factory.timelineAsset())
      .map((asset, index) =>
        deriveLocalDateTimeFromFileCreatedAt({
          ...asset,
          // one minute apart, newest first
          fileCreatedAt: fromISODateTimeUTCToObject(new Date(Date.UTC(2024, 1, 20, 12, 100 - index)).toISOString()),
        }),
      );
    const januaryAssets = factory
      .many(3, () => factory.timelineAsset())
      .map((asset) =>
        deriveLocalDateTimeFromFileCreatedAt({
          ...asset,
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-01T00:00:00.000Z'),
        }),
      );
    // automatic stack: the first id is the cover, the rest are hidden while automatic stacks are grouped
    let stackIds: string[];
    const photos: TimelineManagerOptions = { visibility: AssetVisibility.Timeline, withStacked: true };
    const photosUngrouped: TimelineManagerOptions = { ...photos, withAutoStacked: false };

    const visibleAssets = (withAutoStacked: boolean | undefined) =>
      februaryAssets
        .filter((asset) => withAutoStacked === false || !stackIds.slice(1).includes(asset.id))
        .map((asset) =>
          withAutoStacked !== false && asset.id === stackIds[0]
            ? { ...asset, stack: { id: 'auto-stack', primaryAssetId: asset.id, assetCount: stackIds.length } }
            : asset,
        );

    // the first asset whose box crosses the viewport top, and how far below the viewport top it starts
    const findAnchor = (month: TimelineMonth, viewportTop: number) => {
      for (const asset of month.assetsIterator()) {
        const position = month.findAssetAbsolutePosition(asset.id)!;
        if (position.top + position.height > viewportTop) {
          return { id: asset.id, offset: position.top - viewportTop };
        }
      }
      throw new Error('no asset intersects the viewport top');
    };

    const february = () => getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 })!;

    const setup = async (api: Mock['api'], options: TimelineManagerOptions) => {
      scrollable.scrollTop = 0;
      timelineManager = new TimelineManager();
      timelineManager.scrollableElement = scrollable as unknown as HTMLElement;
      api.on({
        getTimeBuckets: ({ params }) => ({
          json: [
            { count: visibleAssets(params?.withAutoStacked).length, timeBucket: '2024-02-01T00:00:00.000Z' },
            { count: 3, timeBucket: '2024-01-01T00:00:00.000Z' },
          ],
        }),
        getTimeBucket: ({ params }) => ({
          json: toResponseDto(
            ...(params.timeBucket.startsWith('2024-02') ? visibleAssets(params.withAutoStacked) : januaryAssets),
          ),
        }),
      });
      await timelineManager.updateViewport({ width: 1588, height: 1000 });
      await timelineManager.updateOptions(options);
      await timelineManager.loadTimelineMonth({ year: 2024, month: 2 });
      timelineManager.scrollTo(2000);
    };

    beforeEach(() => {
      stackIds = [];
    });

    afterEach(() => {
      timelineManager.destroy();
    });

    test('lands on the stack cover when grouping automatic stacks hides the anchored photo', async ({ api }) => {
      await setup(api, photosUngrouped);
      const anchor = findAnchor(february(), 2000);
      const index = februaryAssets.findIndex((asset) => asset.id === anchor.id);
      // the anchored photo is the second photo of an automatic stack, which carries no stack while shown one by one
      stackIds = [februaryAssets[index - 1].id, anchor.id, februaryAssets[index + 1].id];
      api.on({
        getAssetInfo: () => ({
          json: factory.asset({
            id: anchor.id,
            stack: { id: 'auto-stack', primaryAssetId: stackIds[0], assetCount: 3, source: StackSource.Auto },
          }),
        }),
      });

      await timelineManager.updateOptions(photos);

      expect(february().findAssetById({ id: anchor.id })).toBeUndefined();
      const position = february().findAssetAbsolutePosition(stackIds[0])!;
      expect(position.top - timelineManager.scrollTop).toBe(anchor.offset);
      expect(api.getAssetInfo).toHaveBeenCalledWith({ params: expect.objectContaining({ id: anchor.id }) });
    });

    test('keeps the anchored photo when automatic stacks above it are shown one by one again', async ({ api }) => {
      stackIds = februaryAssets.slice(4, 9).map((asset) => asset.id);
      await setup(api, photos);
      const anchor = findAnchor(february(), 2000);
      expect(stackIds).not.toContain(anchor.id);

      await timelineManager.updateOptions(photosUngrouped);

      expect(february().assetsCount).toBe(100);
      const position = february().findAssetAbsolutePosition(anchor.id)!;
      expect(position.top - timelineManager.scrollTop).toBe(anchor.offset);
      expect(api.getAssetInfo).not.toHaveBeenCalled();
    });

    test('keeps the stack cover when automatic stacks are shown one by one again', async ({ api }) => {
      await setup(api, photos);
      const anchor = findAnchor(february(), 2000);
      const index = februaryAssets.findIndex((asset) => asset.id === anchor.id);
      stackIds = [anchor.id, februaryAssets[index + 1].id, februaryAssets[index + 2].id];
      await timelineManager.reset();
      const grouped = findAnchor(february(), timelineManager.scrollTop);
      expect(grouped.id).toBe(anchor.id);

      await timelineManager.updateOptions(photosUngrouped);

      const position = february().findAssetAbsolutePosition(anchor.id)!;
      expect(position.top - timelineManager.scrollTop).toBe(grouped.offset);
    });

    test('does not restore the anchor when the options switch to another timeline', async ({ api }) => {
      await setup(api, photos);
      const scrollTo = vi.spyOn(timelineManager, 'scrollTo');

      await timelineManager.updateOptions({ ...photos, personId: 'person-id' });

      expect(scrollTo).not.toHaveBeenCalled();
    });
  });

  describe('live event asset insertion', () => {
    let timelineManager: TimelineManager;

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });

      await timelineManager.updateViewport({ width: 1588, height: 1000 });
    });

    afterEach(() => {
      timelineManager.destroy();
    });

    test('does not insert live event assets with a different owner into a user-scoped timeline', async () => {
      await timelineManager.updateOptions({ userId: 'partner-id', visibility: AssetVisibility.Timeline });

      const asset = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          ownerId: 'current-user-id',
          visibility: AssetVisibility.Timeline,
        }),
      );

      timelineManager.upsertAssetsFromLiveEvent([asset]);

      expect(timelineManager.assetCount).toEqual(0);
    });

    test('inserts live event assets for the matching owner into a user-scoped timeline', async () => {
      await timelineManager.updateOptions({ userId: 'partner-id', visibility: AssetVisibility.Timeline });

      const asset = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          ownerId: 'partner-id',
          visibility: AssetVisibility.Timeline,
        }),
      );

      timelineManager.upsertAssetsFromLiveEvent([asset]);

      expect(timelineManager.assetCount).toEqual(1);
    });

    test('does not insert unknown live event assets into album timelines', async () => {
      await timelineManager.updateOptions({ albumId: 'album-id' });

      const asset = deriveLocalDateTimeFromFileCreatedAt(factory.timelineAsset());

      timelineManager.upsertAssetsFromLiveEvent([asset]);

      expect(timelineManager.assetCount).toEqual(0);
    });

    test('updates existing live event assets in scoped timelines', async () => {
      await timelineManager.updateOptions({ albumId: 'album-id' });

      const asset = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          isFavorite: false,
        }),
      );

      timelineManager.upsertAssets([asset]);
      expect(timelineManager.assetCount).toEqual(1);
      expect(timelineManager.months[0].getFirstAsset().isFavorite).toEqual(false);

      timelineManager.upsertAssetsFromLiveEvent([
        {
          ...asset,
          isFavorite: true,
        },
      ]);

      expect(timelineManager.assetCount).toEqual(1);
      expect(timelineManager.months[0].getFirstAsset().isFavorite).toEqual(true);
    });

    test('keeps months in place while the timeline is hidden', async ({ api }) => {
      api.on({
        getTimeBuckets: () => ({
          json: [
            { count: 1, timeBucket: '2024-03-01' },
            { count: 100, timeBucket: '2024-02-01' },
            { count: 3, timeBucket: '2024-01-01' },
          ],
        }),
        getTimeBucket: () => new Promise(() => {}),
      });
      await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline });
      const asset = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          visibility: AssetVisibility.Timeline,
          fileCreatedAt: fromISODateTimeUTCToObject('2024-02-15T12:00:00.000Z'),
        }),
      );

      timelineManager.viewportHeight = 0;
      timelineManager.viewportWidth = 0;
      timelineManager.upsertAssetsFromLiveEvent([asset]);
      timelineManager.viewportHeight = 1000;
      timelineManager.viewportWidth = 1588;

      expect(timelineManager.months.map(({ top }) => top)).toEqual([0, 283, 4091]);
    });
  });

  describe('removeAssets', () => {
    let timelineManager: TimelineManager;

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });

      await timelineManager.updateViewport({ width: 1588, height: 1000 });
    });

    test('ignores invalid IDs', () => {
      timelineManager.upsertAssets(
        factory
          .many(2, () =>
            factory.timelineAsset({
              fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
            }),
          )
          .map((asset) => deriveLocalDateTimeFromFileCreatedAt(asset)),
      );
      timelineManager.removeAssets(['', 'invalid', '4c7d9acc']);

      expect(timelineManager.assetCount).toEqual(2);
      expect(timelineManager.months.length).toEqual(1);
      expect(timelineManager.months[0].getAssets().length).toEqual(2);
    });

    test('removes asset from month', () => {
      const [assetOne, assetTwo] = factory
        .many(2, () =>
          factory.timelineAsset({
            fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
          }),
        )
        .map((asset) => deriveLocalDateTimeFromFileCreatedAt(asset));
      timelineManager.upsertAssets([assetOne, assetTwo]);
      timelineManager.removeAssets([assetOne.id]);

      expect(timelineManager.assetCount).toEqual(1);
      expect(timelineManager.months.length).toEqual(1);
      expect(timelineManager.months[0].getAssets().length).toEqual(1);
    });

    test('does not remove month when empty', () => {
      const assets = factory
        .many(2, () =>
          factory.timelineAsset({
            fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
          }),
        )
        .map((asset) => deriveLocalDateTimeFromFileCreatedAt(asset));
      timelineManager.upsertAssets(assets);
      timelineManager.removeAssets(assets.map((asset) => asset.id));

      expect(timelineManager.assetCount).toEqual(0);
      expect(timelineManager.months.length).toEqual(1);
    });
  });

  describe('firstAsset', () => {
    let timelineManager: TimelineManager;

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });
      await timelineManager.updateViewport({ width: 0, height: 0 });
    });

    test('empty store returns null', () => {
      expect(timelineManager.getFirstAsset()).toBeUndefined();
    });

    test('populated store returns first asset', () => {
      const assetOne = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
        }),
      );
      const assetTwo = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-15T12:00:00.000Z'),
        }),
      );
      timelineManager.upsertAssets([assetOne, assetTwo]);
      expect(timelineManager.getFirstAsset()).toEqual(assetOne);
    });
  });

  describe('getLaterAsset', () => {
    let timelineManager: TimelineManager;
    const bucketAssets: Record<string, TimelineAsset[]> = {
      '2024-03-01T00:00:00.000Z': factory
        .many(1, () => factory.timelineAsset())
        .map((asset) =>
          deriveLocalDateTimeFromFileCreatedAt({
            ...asset,
            fileCreatedAt: fromISODateTimeUTCToObject('2024-03-01T00:00:00.000Z'),
          }),
        ),
      '2024-02-01T00:00:00.000Z': factory
        .many(6, () => factory.timelineAsset())
        .map((asset) =>
          deriveLocalDateTimeFromFileCreatedAt({
            ...asset,
            fileCreatedAt: fromISODateTimeUTCToObject('2024-02-01T00:00:00.000Z'),
          }),
        ),
      '2024-01-01T00:00:00.000Z': factory
        .many(3, () => factory.timelineAsset())
        .map((asset) =>
          deriveLocalDateTimeFromFileCreatedAt({
            ...asset,
            fileCreatedAt: fromISODateTimeUTCToObject('2024-01-01T00:00:00.000Z'),
          }),
        ),
    };
    const bucketAssetsResponse: Record<string, TimeBucketAssetResponseDto> = Object.fromEntries(
      Object.entries(bucketAssets).map(([key, assets]) => [key, toResponseDto(...assets)]),
    );

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      mockTimeBuckets(
        api,
        [
          { count: 1, timeBucket: '2024-03-01T00:00:00.000Z' },
          { count: 6, timeBucket: '2024-02-01T00:00:00.000Z' },
          { count: 3, timeBucket: '2024-01-01T00:00:00.000Z' },
        ],
        bucketAssetsResponse,
      ).on({ getAssetInfo: () => ({ status: 404 }) });
      await timelineManager.updateViewport({ width: 1588, height: 1000 });
    });

    test('returns null for invalid assetId', async () => {
      expect(() => timelineManager.getLaterAsset({ id: 'invalid' } as AssetResponseDto)).not.toThrow();
      expect(await timelineManager.getLaterAsset({ id: 'invalid' } as AssetResponseDto)).toBeUndefined();
    });

    test('returns previous assetId', async () => {
      await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
      const month = getTimelineMonthByDate(timelineManager, { year: 2024, month: 1 });

      const a = month!.getAssets()[0];
      const b = month!.getAssets()[1];
      const previous = await timelineManager.getLaterAsset(b);
      expect(previous).toEqual(a);
    });

    test('returns previous assetId spanning multiple months', async () => {
      await timelineManager.loadTimelineMonth({ year: 2024, month: 2 });
      await timelineManager.loadTimelineMonth({ year: 2024, month: 3 });

      const month = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 });
      const previousMonth = getTimelineMonthByDate(timelineManager, { year: 2024, month: 3 });
      const a = month!.getAssets()[0];
      const b = previousMonth!.getAssets()[0];
      const previous = await timelineManager.getLaterAsset(a);
      expect(previous).toEqual(b);
    });

    test('loads previous month', async () => {
      await timelineManager.loadTimelineMonth({ year: 2024, month: 2 });
      const month = getTimelineMonthByDate(timelineManager, { year: 2024, month: 2 });
      const previousMonth = getTimelineMonthByDate(timelineManager, { year: 2024, month: 3 });
      const a = month!.getFirstAsset();
      const b = previousMonth!.getFirstAsset();
      const loadTimelineMonthSpy = vi.spyOn(month!.loader!, 'execute');
      const previousMonthSpy = vi.spyOn(previousMonth!.loader!, 'execute');
      const previous = await timelineManager.getLaterAsset(a);
      expect(previous).toEqual(b);
      expect(loadTimelineMonthSpy).not.toHaveBeenCalled();
      expect(previousMonthSpy).not.toHaveBeenCalled();
    });

    test('skips removed assets', async () => {
      await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
      await timelineManager.loadTimelineMonth({ year: 2024, month: 2 });
      await timelineManager.loadTimelineMonth({ year: 2024, month: 3 });

      const [assetOne, assetTwo, assetThree] = await getAssets(timelineManager);
      timelineManager.removeAssets([assetTwo.id]);
      expect(await timelineManager.getLaterAsset(assetThree)).toEqual(assetOne);
    });

    test('returns null when no more assets', async () => {
      await timelineManager.loadTimelineMonth({ year: 2024, month: 3 });
      expect(await timelineManager.getLaterAsset(timelineManager.months[0].getFirstAsset())).toBeUndefined();
    });
  });

  describe('getTimelineMonthIndexByAssetId', () => {
    let timelineManager: TimelineManager;

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });

      await timelineManager.updateViewport({ width: 0, height: 0 });
    });

    test('returns null for invalid months', () => {
      expect(getTimelineMonthByDate(timelineManager, { year: -1, month: -1 })).toBeUndefined();
      expect(getTimelineMonthByDate(timelineManager, { year: 2024, month: 3 })).toBeUndefined();
    });

    test('returns the month index', () => {
      const assetOne = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
        }),
      );
      const assetTwo = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-02-15T12:00:00.000Z'),
        }),
      );
      timelineManager.upsertAssets([assetOne, assetTwo]);

      expect(timelineManager.getTimelineMonthByAssetId(assetTwo.id)?.yearMonth.year).toEqual(2024);
      expect(timelineManager.getTimelineMonthByAssetId(assetTwo.id)?.yearMonth.month).toEqual(2);
      expect(timelineManager.getTimelineMonthByAssetId(assetOne.id)?.yearMonth.year).toEqual(2024);
      expect(timelineManager.getTimelineMonthByAssetId(assetOne.id)?.yearMonth.month).toEqual(1);
    });

    test('ignores removed months', () => {
      const assetOne = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-01-20T12:00:00.000Z'),
        }),
      );
      const assetTwo = deriveLocalDateTimeFromFileCreatedAt(
        factory.timelineAsset({
          fileCreatedAt: fromISODateTimeUTCToObject('2024-02-15T12:00:00.000Z'),
        }),
      );
      timelineManager.upsertAssets([assetOne, assetTwo]);

      timelineManager.removeAssets([assetTwo.id]);
      expect(timelineManager.getTimelineMonthByAssetId(assetOne.id)?.yearMonth.year).toEqual(2024);
      expect(timelineManager.getTimelineMonthByAssetId(assetOne.id)?.yearMonth.month).toEqual(1);
    });
  });

  describe('getRandomAsset', () => {
    let timelineManager: TimelineManager;
    const bucketAssets: Record<string, TimelineAsset[]> = {
      '2024-03-01T00:00:00.000Z': factory
        .many(1, () => factory.timelineAsset())
        .map((asset) =>
          deriveLocalDateTimeFromFileCreatedAt({
            ...asset,
            fileCreatedAt: fromISODateTimeUTCToObject('2024-03-01T00:00:00.000Z'),
          }),
        ),
      '2024-02-01T00:00:00.000Z': factory
        .many(10, () => factory.timelineAsset())
        .map((asset, idx) =>
          deriveLocalDateTimeFromFileCreatedAt({
            ...asset,
            // here we make sure that not all assets are on the first day of the month
            fileCreatedAt: fromISODateTimeUTCToObject(`2024-02-0${idx < 7 ? 1 : 2}T00:00:00.000Z`),
          }),
        ),
      '2024-01-01T00:00:00.000Z': factory
        .many(3, () => factory.timelineAsset())
        .map((asset) =>
          deriveLocalDateTimeFromFileCreatedAt({
            ...asset,
            fileCreatedAt: fromISODateTimeUTCToObject('2024-01-01T00:00:00.000Z'),
          }),
        ),
    };

    const bucketAssetsResponse: Record<string, TimeBucketAssetResponseDto> = Object.fromEntries(
      Object.entries(bucketAssets).map(([key, assets]) => [key, toResponseDto(...assets)]),
    );

    beforeEach<Context>(async ({ api }) => {
      timelineManager = new TimelineManager();
      mockTimeBuckets(
        api,
        [
          { count: 1, timeBucket: '2024-03-01' },
          { count: 10, timeBucket: '2024-02-01' },
          { count: 3, timeBucket: '2024-01-01' },
        ],
        bucketAssetsResponse,
      );
      await timelineManager.updateViewport({ width: 1588, height: 0 });
    });

    test('gets all assets once', async () => {
      const assetCount = timelineManager.assetCount;
      expect(assetCount).toBe(14);
      const discoveredAssets: Set<string> = new Set();
      for (let idx = 0; idx < assetCount; idx++) {
        const asset = await timelineManager.getRandomAsset(idx);
        expect(asset).toBeDefined();
        const id = asset!.id;
        expect(discoveredAssets.has(id)).toBeFalsy();
        discoveredAssets.add(id);
      }

      expect(discoveredAssets.size).toBe(assetCount);
    });
  });

  describe('showAssetOwners', () => {
    const LS_KEY = 'album-show-asset-owners';

    beforeEach(() => {
      // ensure clean state
      globalThis.localStorage?.removeItem(LS_KEY);
    });

    test('persists across instances via localStorage', () => {
      const a = new TimelineManager();
      a.setShowAssetOwners(true);
      const b = new TimelineManager();
      expect(b.showAssetOwners).toBe(true);
    });
  });

  describe('retrieveRange', () => {
    test('uses createdAt ordering in the Recently Added view (orderBy=CreatedAt)', async ({ api }) => {
      // Simulate the "Recently Added" bug: two assets whose localDateTime order is
      // the reverse of their createdAt (upload) order. Before the fix, retrieveRange
      // compared localDateTime and selected the wrong range direction.
      const timelineManager = new TimelineManager();
      api.on({ getTimeBuckets: () => ({ json: [] }) });
      await timelineManager.updateOptions({ orderBy: AssetOrderBy.CreatedAt });

      // assetA was taken recently (2024) but uploaded first (2025-01)
      const assetA = factory.timelineAsset({
        localDateTime: fromISODateTimeUTCToObject('2024-06-01T00:00:00.000Z'),
        createdAt: fromISODateTimeUTCToObject('2025-01-20T00:00:00.000Z'),
        fileCreatedAt: fromISODateTimeUTCToObject('2025-01-20T00:00:00.000Z'),
      });
      // assetB was taken long ago (2018) but uploaded second (2025-02)
      const assetB = factory.timelineAsset({
        localDateTime: fromISODateTimeUTCToObject('2018-03-15T00:00:00.000Z'),
        createdAt: fromISODateTimeUTCToObject('2025-02-10T00:00:00.000Z'),
        fileCreatedAt: fromISODateTimeUTCToObject('2025-02-10T00:00:00.000Z'),
      });
      // assetC is an unrelated asset that should not appear in the selection
      const assetC = factory.timelineAsset({
        localDateTime: fromISODateTimeUTCToObject('2022-01-01T00:00:00.000Z'),
        createdAt: fromISODateTimeUTCToObject('2025-03-01T00:00:00.000Z'),
        fileCreatedAt: fromISODateTimeUTCToObject('2025-03-01T00:00:00.000Z'),
      });

      timelineManager.upsertAssets([assetA, assetB, assetC]);

      // Shift-click from assetB (uploaded most recently) to assetA — the range
      // between them in the "Recently Added" timeline should contain only those two.
      const range = await timelineManager.retrieveRange({ id: assetB.id }, { id: assetA.id });
      const ids = range.map((a) => a.id);
      expect(ids).toContain(assetA.id);
      expect(ids).toContain(assetB.id);
      expect(ids).not.toContain(assetC.id);
    });
  });
});
