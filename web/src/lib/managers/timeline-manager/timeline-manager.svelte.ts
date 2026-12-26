import { VirtualScrollManager } from '#lib/managers/VirtualScrollManager/VirtualScrollManager.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { GroupInsertionCache } from '#lib/managers/timeline-manager/group-insertion-cache.svelte.ts';
import { updateTimelineMonthViewportProximity } from '#lib/managers/timeline-manager/internal/intersection-support.svelte.ts';
import { updateGeometry } from '#lib/managers/timeline-manager/internal/layout-support.svelte.ts';
import { loadFromTimeBuckets } from '#lib/managers/timeline-manager/internal/load-support.svelte.ts';
import {
  findClosestTimelineMonthForDate,
  findTimelineMonthForAsset as findTimelineMonthForAssetUtil,
  findTimelineMonthForDate,
  getAssetWithOffset,
  getTimelineMonthByDate,
  retrieveRange as retrieveRangeUtil,
} from '#lib/managers/timeline-manager/internal/search-support.svelte.ts';
import { WebsocketSupport } from '#lib/managers/timeline-manager/internal/websocket-support.svelte.ts';
import { userPreferencesManager } from '#lib/managers/user-preferences-manager.svelte.ts';
import { getAssetInfoQuery } from '#lib/queries/asset.query.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getTimeBucketsQuery } from '#lib/queries/timeline.query.ts';
import { updateStackedAssetInTimeline } from '#lib/utils/actions.ts';
import { CancellableTask } from '#lib/utils/cancellable-task.ts';
import {
  fromTimelinePlainDateTime,
  getOrderingDate,
  isAssetResponseDto,
  setDifference,
  toTimelineAsset,
  type TimelineDateTime,
  type TimelineYearMonth,
} from '#lib/utils/timeline-util.ts';
import { AssetOrder, AssetOrderBy, AssetVisibility, type AssetResponseDto } from '@immich/sdk';
import { clamp, isEqual } from 'lodash-es';
import { tick } from 'svelte';
import { SvelteDate, SvelteSet } from 'svelte/reactivity';
import { isMismatched, updateObject } from './internal/utils.svelte';
import { TimelineDay } from './timeline-day.svelte';
import { TimelineMonth } from './timeline-month.svelte';
import type {
  AssetDescriptor,
  Direction,
  MoveAsset,
  ScrubberMonth,
  TimelineAsset,
  TimelineManagerOptions,
  Viewport,
} from './types';

type ViewportTopMonthIntersection = {
  month: TimelineMonth | undefined;
  // Where viewport top intersects month (0 = month top, 1 = month bottom)
  viewportTopRatioInMonth: number;
  // Where month bottom is in viewport (0 = viewport top, 1 = viewport bottom)
  monthBottomViewportRatio: number;
};

type ScrollAnchor = {
  yearMonth: TimelineYearMonth;
  // Where the viewport top intersects the month (0 = month top, 1 = month bottom)
  viewportTopRatioInMonth: number;
  // First asset intersecting the viewport top, when the month was loaded
  asset?: TimelineAsset;
  // Its position among the assets of the month, to break ties between assets taken at the same time
  indexInMonth?: number;
  // Asset top relative to the viewport top (negative when partially scrolled past)
  assetOffset?: number;
};

/**
Options that only filter or group the same timeline. When nothing else changes, the user stays where they are
instead of starting over at the top.
*/
const REFILTER_OPTIONS = new Set<string>([
  'withStacked',
  'withAutoStacked',
  'withPartners',
  'withCoordinates',
  'filter',
]);

const isRefilter = (previous: TimelineManagerOptions, next: TimelineManagerOptions) => {
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]) as Set<keyof TimelineManagerOptions>;
  for (const key of keys) {
    if (!REFILTER_OPTIONS.has(key) && !isEqual(previous[key], next[key])) {
      return false;
    }
  }
  return true;
};

export class TimelineManager extends VirtualScrollManager {
  override bottomSectionHeight = $state(60);

  override bodySectionHeight = $derived.by(() => {
    let height = 0;
    for (const month of this.months) {
      height += month.height;
    }
    return height;
  });

  assetCount = $derived.by(() => {
    let count = 0;
    for (const month of this.months) {
      count += month.assetsCount;
    }
    return count;
  });

  isInitialized = $state(false);
  /** assets changed in a way that only the server can match with the filter, so the timeline has to load again */
  isOutdated = $state(false);
  isScrollingOnLoad = false;
  months: TimelineMonth[] = $state([]);
  albumAssets: Set<string> = new SvelteSet();
  scrubberMonths: ScrubberMonth[] = $state([]);
  scrubberTimelineHeight: number = $state(0);
  viewportTopMonthIntersection: ViewportTopMonthIntersection | undefined;
  limitedScroll = $derived(this.maxScrollPercent < 0.5);
  initTask = new CancellableTask(
    () => {
      this.isInitialized = true;
      if (this.#options.albumId || this.#options.personId) {
        return;
      }
      this.connect();
    },
    () => {
      this.disconnect();
      this.isInitialized = false;
    },
    () => void 0,
  );

  static #INIT_OPTIONS = {};
  #websocketSupport: WebsocketSupport | undefined;
  #options: TimelineManagerOptions = TimelineManager.#INIT_OPTIONS;
  #updatingViewportProximities = false;
  #scrollableElement: HTMLElement | undefined = $state();
  #unsubscribes: Array<() => void> = [];
  /**
  The anchor of the last restore, and the asset (itself or a stand-in) that was put in its place. While that asset is
  still exactly there (the user did not scroll), the next reload anchors on the original asset again, so toggling a
  filter away and back returns to the very same asset instead of drifting to its stand-in.
  */
  #lastAnchor: { anchor: ScrollAnchor; assetId?: string; assetOffset: number } | undefined;

  get showAssetOwners() {
    return userPreferencesManager.showAssetOwners;
  }

  setShowAssetOwners(value: boolean) {
    userPreferencesManager.showAssetOwners = value;
  }

  toggleShowAssetOwners() {
    userPreferencesManager.showAssetOwners = !userPreferencesManager.showAssetOwners;
  }

  constructor() {
    super();

    this.#unsubscribes.push(
      eventManager.on({
        AssetUpdate: (asset: AssetResponseDto) => {
          const timelineAsset = toTimelineAsset(asset);
          if (this.#options.albumId || this.#options.personId) {
            this.#updateAssets([timelineAsset]);
            this.isOutdated = !!this.#options.filter;
          } else {
            this.upsertAssets([timelineAsset]);
          }
        },
        AssetsUpdate: ({ ids, isFavorite, isPrivate }) => {
          if (isPrivate !== undefined) {
            // private assets are only visible while the mode is on, so marking with the mode off hides them
            if (isMismatched(this.#options.isPrivate, isPrivate) || (isPrivate && !privateModeManager.enabled)) {
              this.removeAssets(ids);
              return;
            }

            this.update(ids, (asset) => {
              asset.isPrivate = isPrivate;
            });
          }

          if (isFavorite === undefined) {
            return;
          }

          if (isMismatched(this.#options.isFavorite, isFavorite)) {
            this.removeAssets(ids);
            return;
          }

          this.update(ids, (asset) => {
            asset.isFavorite = isFavorite;
          });
          this.isOutdated = !!this.#options.filter;
        },
        AssetsDelete: (assetIds) => this.removeAssets(assetIds),
        AssetsArchive: (assetIds) => this.update(assetIds, (asset) => (asset.visibility = AssetVisibility.Archive)),
        AssetsUnarchive: (assets) => {
          if (this.#options.visibility === AssetVisibility.Archive) {
            this.removeAssets(assets.map((asset) => asset.id));
          } else {
            this.upsertAssets(assets);
          }
        },
        AssetsRestore: (assets) => this.upsertAssets(assets),
        AlbumRemoveAssets: ({ assetIds, albumIds }) => {
          if (this.#options.albumId && albumIds.includes(this.#options.albumId)) {
            this.removeAssets(assetIds);
          }
        },
        StackCreate: (stack) => {
          if (this.#options.withStacked) {
            updateStackedAssetInTimeline(this, stack);
          }
        },
        StackDelete: ({ assets }) => {
          if (!this.#options.withStacked) {
            return;
          }
          this.update(
            assets.map((asset) => asset.id),
            (asset) => (asset.stack = null),
          );
          this.upsertAssets(assets.map((asset) => toTimelineAsset(asset)));
        },
        StackUpdate: (stack) => {
          if (!this.#options.withStacked) {
            return;
          }
          // unstack and re-stack
          this.update(
            stack.assets.map((asset) => asset.id),
            (asset) => (asset.stack = null),
          );
          this.upsertAssets(stack.assets.map((asset) => toTimelineAsset(asset)));
          updateStackedAssetInTimeline(this, stack);
        },
        PrivateModeChange: () => void this.reset(),
      }),
    );
  }

  override get scrollTop(): number {
    return this.#scrollableElement?.scrollTop ?? 0;
  }

  set scrollableElement(element: HTMLElement | undefined) {
    this.#scrollableElement = element;
  }

  scrollTo(top: number) {
    this.#scrollableElement?.scrollTo({ top });
    this.updateSlidingWindow();
  }

  scrollBy(y: number) {
    this.#scrollableElement?.scrollBy(0, y);
    this.updateSlidingWindow();
  }

  async *assetsIterator(options?: {
    startTimelineMonth?: TimelineMonth;
    startTimelineDay?: TimelineDay;
    startAsset?: TimelineAsset;
    direction?: Direction;
  }) {
    const direction = options?.direction ?? 'earlier';
    let { startTimelineDay, startAsset } = options ?? {};
    for (const timelineMonth of this.timelineMonthIterator({
      direction,
      startTimelineMonth: options?.startTimelineMonth,
    })) {
      await this.loadTimelineMonth(timelineMonth.yearMonth, { cancelable: false });
      yield* timelineMonth.assetsIterator({ startTimelineDay, startAsset, direction });
      startTimelineDay = startAsset = undefined;
    }
  }

  *timelineMonthIterator(options?: { direction?: Direction; startTimelineMonth?: TimelineMonth }) {
    const isEarlier = options?.direction === 'earlier';
    let startIndex = options?.startTimelineMonth
      ? this.months.indexOf(options.startTimelineMonth)
      : isEarlier
        ? 0
        : this.months.length - 1;

    while (startIndex >= 0 && startIndex < this.months.length) {
      yield this.months[startIndex];
      startIndex += isEarlier ? 1 : -1;
    }
  }

  connect() {
    if (this.#websocketSupport) {
      throw new Error('TimelineManager already connected');
    }
    this.#websocketSupport = new WebsocketSupport(this);
    this.#websocketSupport.connectWebsocketEvents();
  }

  disconnect() {
    if (!this.#websocketSupport) {
      return;
    }
    this.#websocketSupport.disconnectWebsocketEvents();
    this.#websocketSupport = undefined;
  }

  #calculateMonthBottomViewportRatio(month: TimelineMonth | undefined) {
    if (!month) {
      return 0;
    }
    const windowHeight = this.visibleWindow.bottom - this.visibleWindow.top;
    const bottomOfMonth = month.top + month.height;
    const bottomOfMonthInViewport = bottomOfMonth - this.visibleWindow.top;
    return clamp(bottomOfMonthInViewport / windowHeight, 0, 1);
  }

  #calculateVewportTopRatioInMonth(month: TimelineMonth | undefined) {
    if (!month) {
      return 0;
    }
    return clamp((this.visibleWindow.top - month.top) / month.height, 0, 1);
  }

  override updateViewportProximities() {
    if (
      this.#updatingViewportProximities ||
      !this.isInitialized ||
      this.visibleWindow.bottom === this.visibleWindow.top
    ) {
      return;
    }
    this.#updatingViewportProximities = true;

    for (const month of this.months) {
      updateTimelineMonthViewportProximity(this, month);
      if (month.isInOrNearViewport && month.isLoaded) {
        for (const day of month.timelineDays) {
          day.updateAssetBoundaries();
        }
      }
    }

    const month = this.months.find((month) => month.isInViewport);
    const viewportTopRatioInMonth = this.#calculateVewportTopRatioInMonth(month);
    const monthBottomViewportRatio = this.#calculateMonthBottomViewportRatio(month);

    this.viewportTopMonthIntersection = {
      month,
      monthBottomViewportRatio,
      viewportTopRatioInMonth,
    };

    this.#updatingViewportProximities = false;
  }

  clearDeferredLayout(month: TimelineMonth) {
    const hasDeferred = month.timelineDays.some((group) => group.deferredLayout);
    if (hasDeferred) {
      updateGeometry(this, month, { invalidateHeight: true, noDefer: true });
      for (const group of month.timelineDays) {
        group.deferredLayout = false;
      }
    }
  }

  async #initializeTimelineMonths() {
    const timebuckets = await queryClient.query(getTimeBucketsQuery({ ...authManager.params, ...this.#options }));

    this.months = timebuckets.map((timeBucket) => {
      const date = new SvelteDate(timeBucket.timeBucket);
      return new TimelineMonth(
        this,
        { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 },
        timeBucket.count,
        false,
        this.#options.order,
        this.#options.orderBy,
      );
    });
    this.albumAssets.clear();
    this.updateViewportGeometry(false);
  }

  async updateOptions(options: TimelineManagerOptions) {
    if (options.deferInit) {
      return;
    }
    if (this.#options === TimelineManager.#INIT_OPTIONS) {
      await this.#reload(options);
      return;
    }
    if (isEqual(this.#options, options)) {
      return;
    }

    // a different album, person, tag or view starts at the top; grouping stacks or showing partners keeps the place
    await this.#reload(options, { keepScrollPosition: isRefilter(this.#options, options) });
  }

  /**
  Re-run the initial load with the current options, ignoring the equality guard in updateOptions.
  Used when the server-side view changes (e.g. private mode toggles) but the options do not.
  */
  async reset() {
    if (this.#options === TimelineManager.#INIT_OPTIONS) {
      return;
    }
    // a private-only timeline cannot be loaded once the mode is off; the page navigates away instead
    if (this.#options.isPrivate && !privateModeManager.enabled) {
      return;
    }

    await this.#reload(this.#options, { keepScrollPosition: true });
  }

  async #reload(options: TimelineManagerOptions, { keepScrollPosition = false } = {}) {
    this.suspendTransitions = true;
    this.isOutdated = false;
    let anchor = keepScrollPosition ? this.#captureScrollAnchor() : undefined;
    const last = this.#lastAnchor;
    this.#lastAnchor = undefined;
    // a short timeline has nothing above its top to anchor on, the asset it stands in for still counts
    if (keepScrollPosition && last && this.#isStillAt(last.assetId, last.assetOffset)) {
      // the anchored asset itself can have changed since, for example made private
      const current = anchor?.asset?.id === last.anchor.asset?.id ? anchor?.asset : undefined;
      anchor = current ? { ...last.anchor, asset: current } : last.anchor;
    }
    try {
      // the init task only disconnects when it is cancelled mid-flight; an executed task is simply re-armed,
      // so the websocket must be released here or the loaded callback throws on connect()
      this.disconnect();
      await this.initTask.reset();
      await this.#init(options);
      this.updateViewportGeometry(false);
      this.#createScrubberMonths();
      if (anchor) {
        await this.#restoreScrollAnchor(anchor);
      }
    } finally {
      this.suspendTransitions = false;
    }
  }

  /**
  Remember what is at the top of the viewport before the months are thrown away: the first asset that
  intersects the viewport top in the top-most visible month (plus its offset from the viewport top and its stack),
  and, as a fallback, how far down that month the viewport top sits.
  */
  #captureScrollAnchor(): ScrollAnchor | undefined {
    if (this.hasEmptyViewport) {
      return;
    }
    this.updateSlidingWindow();
    const viewportTop = this.visibleWindow.top;
    if (viewportTop <= 0) {
      return;
    }

    const month = this.months.find((month) => month.isInViewport);
    if (!month) {
      return;
    }

    const anchor: ScrollAnchor = {
      yearMonth: { ...month.yearMonth },
      viewportTopRatioInMonth: this.#calculateVewportTopRatioInMonth(month),
    };
    if (!month.isLoaded) {
      return anchor;
    }

    let indexInMonth = 0;
    for (const day of month.timelineDays) {
      for (const viewerAsset of day.viewerAssets) {
        const position = viewerAsset.position;
        // same arithmetic as TimelineMonth.findAssetAbsolutePosition
        if (position && month.top + day.top + position.top + this.headerHeight + position.height > viewportTop) {
          anchor.asset = viewerAsset.asset;
          anchor.indexInMonth = indexInMonth;
          anchor.assetOffset = month.top + day.top + position.top + this.headerHeight - viewportTop;
          return anchor;
        }
        indexInMonth++;
      }
    }

    return anchor;
  }

  /**
  whether the asset still sits at this offset from the viewport top, i.e. the user did not scroll since.
  Without an asset the timeline had nothing to show, which leaves nothing to scroll either
  */
  #isStillAt(assetId: string | undefined, offset: number) {
    if (!assetId) {
      return this.months.length === 0;
    }
    for (const month of this.months) {
      const position = month.isLoaded ? month.findAssetAbsolutePosition(assetId) : undefined;
      if (position) {
        return Math.abs(position.top - this.visibleWindow.top - offset) < 2;
      }
    }
    return false;
  }

  /**
  Put the anchored asset back at the same offset from the viewport top. When the asset is not shown any more, the
  asset standing in for it takes its place (see #findAnchorReplacement). When its month is gone, land on the nearest
  month by date at the same relative position.
  Months above the anchor that are still estimates are compensated later by TimelineMonth.height,
  which shifts the scroll position whenever a month above the viewport changes height.
  */
  async #restoreScrollAnchor(anchor: ScrollAnchor) {
    const month =
      getTimelineMonthByDate(this, anchor.yearMonth) ?? findClosestTimelineMonthForDate(this.months, anchor.yearMonth);
    if (!month) {
      this.#lastAnchor = { anchor, assetOffset: 0 };
      return;
    }

    // avoid deferred layouts so the positions below are real, see Timeline.scrollAndLoadAsset
    this.isScrollingOnLoad = true;
    try {
      if (anchor.asset && anchor.assetOffset !== undefined) {
        await this.loadTimelineMonth(month.yearMonth, { cancelable: false });
        const assetId = await this.#findAnchorReplacement(month, anchor.asset, anchor.indexInMonth ?? 0);
        // let the DOM pick up the new total height before scrolling, otherwise the browser clamps the target
        await tick();
        const position = assetId ? month.findAssetAbsolutePosition(assetId) : undefined;
        if (position) {
          this.scrollTo(position.top - anchor.assetOffset);
          // where the asset really landed: near the end of a shorter timeline the scroll position is clamped.
          // Also when it is the anchor itself, the first asset of its row can be another one now
          const assetOffset = position.top - this.visibleWindow.top;
          this.#lastAnchor = { anchor, assetId: assetId!, assetOffset };
          return;
        }
      }

      await tick();
      this.scrollTo(month.top + month.height * anchor.viewportTopRatioInMonth);
    } finally {
      this.isScrollingOnLoad = false;
    }
  }

  /**
  The asset to put where the anchored asset was:
  1. the asset itself
  2. the asset shown for its stack (grouping stacks hid the member, or the cover changed)
  3. the asset of the month closest in time, ties going to the one that took its place
  */
  async #findAnchorReplacement(month: TimelineMonth, asset: TimelineAsset, indexInMonth: number) {
    if (month.findAssetById(asset)) {
      return asset.id;
    }

    let stack: { id: string; primaryAssetId: string } | null | undefined = asset.stack;
    // a stack member shown on its own does not carry its stack in the time bucket, so ask for it; skipped when the
    // asset is private and the mode was just turned off, it is simply hidden then
    if (!stack && (!asset.isPrivate || privateModeManager.enabled)) {
      try {
        const info = await queryClient.query({
          ...getAssetInfoQuery({ ...authManager.params, id: asset.id }),
          staleTime: 0,
        });
        stack = info.stack;
      } catch {
        stack = undefined;
      }
    }
    if (stack) {
      for (const candidate of month.assetsIterator()) {
        if (candidate.id === stack.primaryAssetId || candidate.stack?.id === stack.id) {
          return candidate.id;
        }
      }
    }

    const orderBy = this.#options.orderBy || AssetOrderBy.TakenAt;
    const target = fromTimelinePlainDateTime(getOrderingDate(asset, orderBy)).toMillis();
    let closest: string | undefined;
    let closestDiff = Infinity;
    let closestDistance = Infinity;
    let index = 0;
    for (const candidate of month.assetsIterator()) {
      const diff = Math.abs(fromTimelinePlainDateTime(getOrderingDate(candidate, orderBy)).toMillis() - target);
      const distance = Math.abs(index - indexInMonth);
      if (diff < closestDiff || (diff === closestDiff && distance < closestDistance)) {
        closest = candidate.id;
        closestDiff = diff;
        closestDistance = distance;
      }
      index++;
    }
    return closest;
  }

  async #init(options: TimelineManagerOptions) {
    this.isInitialized = false;
    // months that are still loading would otherwise finish later and lay themselves out against the new months
    for (const month of this.months) {
      month.cancel();
    }
    this.months = [];
    this.albumAssets.clear();
    await this.initTask.execute(async () => {
      this.#options = options;
      await this.#initializeTimelineMonths();
    }, true);
  }

  public override destroy() {
    this.initTask.cancel();
    this.disconnect();
    this.isInitialized = false;

    for (const unsubscribe of this.#unsubscribes) {
      unsubscribe();
    }

    super.destroy();
  }

  async updateViewport(viewport: Viewport) {
    if (viewport.height === 0 && viewport.width === 0) {
      return;
    }

    if (this.viewportHeight === viewport.height && this.viewportWidth === viewport.width) {
      return;
    }

    if (!this.initTask.executed) {
      await (this.initTask.loading ? this.initTask.waitUntilCompletion() : this.#init(this.#options));
    }

    const changedWidth = viewport.width !== this.viewportWidth;
    this.viewportHeight = viewport.height;
    this.viewportWidth = viewport.width;
    this.updateViewportGeometry(changedWidth);
  }

  protected override updateViewportGeometry(changedWidth: boolean) {
    if (!this.isInitialized || this.hasEmptyViewport) {
      return;
    }
    for (const month of this.months) {
      updateGeometry(this, month, { invalidateHeight: changedWidth });
    }
    this.updateViewportProximities();
    if (changedWidth) {
      this.#createScrubberMonths();
    }
  }

  #createScrubberMonths() {
    this.scrubberMonths = this.months.map((month) => ({
      assetCount: month.assetsCount,
      year: month.yearMonth.year,
      month: month.yearMonth.month,
      title: month.title,
      height: month.height,
    }));
    this.scrubberTimelineHeight = this.totalViewerHeight;
  }

  async loadTimelineMonth(yearMonth: TimelineYearMonth, options?: { cancelable: boolean }): Promise<void> {
    const cancelable = options?.cancelable ?? true;
    const timelineMonth = getTimelineMonthByDate(this, yearMonth);
    if (!timelineMonth) {
      return;
    }

    if (timelineMonth.loader?.executed) {
      return;
    }

    const executionStatus = await timelineMonth.loader?.execute(async (signal: AbortSignal) => {
      await loadFromTimeBuckets(this, timelineMonth, this.#options, signal);
    }, cancelable);
    if (executionStatus === 'LOADED') {
      updateGeometry(this, timelineMonth, { invalidateHeight: false });
      this.updateViewportProximities();
    }
  }

  upsertAssets(assets: TimelineAsset[]) {
    const notUpdated = this.#updateAssets(assets);
    if (this.#options.filter && assets.length > 0) {
      this.isOutdated = true;
      return;
    }
    const notExcluded = notUpdated.filter((asset) => !this.isExcluded(asset));
    this.addAssetsUpsertSegments([...notExcluded]);
  }

  upsertAssetsFromLiveEvent(assets: TimelineAsset[]) {
    const notUpdated = this.#updateAssets(assets);
    if (this.#options.filter && assets.length > 0) {
      this.isOutdated = true;
      return;
    }
    const insertable = notUpdated.filter((asset) => this.canInsertAssetFromLiveEvent(asset));
    this.addAssetsUpsertSegments(insertable);
  }

  async findTimelineMonthForAsset(asset: AssetDescriptor | AssetResponseDto) {
    if (!this.isInitialized) {
      await this.initTask.waitUntilExecution();
    }

    const { id } = asset;
    let { timelineMonth } = findTimelineMonthForAssetUtil(this, id) ?? {};
    if (timelineMonth) {
      return timelineMonth;
    }

    const response = isAssetResponseDto(asset)
      ? asset
      : await queryClient.query(getAssetInfoQuery({ ...authManager.params, id })).catch(() => null);
    if (!response) {
      return;
    }

    const timelineAsset = toTimelineAsset(response);
    if (this.isExcluded(timelineAsset)) {
      return;
    }

    timelineMonth = await this.#loadTimelineMonthAtTime(
      getOrderingDate(timelineAsset, this.#options.orderBy || AssetOrderBy.TakenAt),
      { cancelable: false },
    );
    if (timelineMonth?.findAssetById({ id })) {
      return timelineMonth;
    }
  }

  async #loadTimelineMonthAtTime(yearMonth: TimelineYearMonth, options?: { cancelable: boolean }) {
    await this.loadTimelineMonth(yearMonth, options);
    return getTimelineMonthByDate(this, yearMonth);
  }

  getTimelineMonthByAssetId(assetId: string) {
    const timelineMonthInfo = findTimelineMonthForAssetUtil(this, assetId);
    return timelineMonthInfo?.timelineMonth;
  }

  // note: the `index` input is expected to be in the range [0, assetCount). This
  // value can be passed to make the method deterministic, which is mainly useful
  // for testing.
  async getRandomAsset(index?: number): Promise<TimelineAsset | undefined> {
    const randomAssetIndex = index ?? Math.floor(Math.random() * this.assetCount);

    let accumulatedCount = 0;

    let randomMonth: TimelineMonth | undefined = undefined;
    for (const month of this.months) {
      if (randomAssetIndex < accumulatedCount + month.assetsCount) {
        randomMonth = month;
        break;
      }

      accumulatedCount += month.assetsCount;
    }
    if (!randomMonth) {
      return;
    }
    await this.loadTimelineMonth(randomMonth.yearMonth, { cancelable: false });

    let randomDay: TimelineDay | undefined = undefined;
    for (const day of randomMonth.timelineDays) {
      if (randomAssetIndex < accumulatedCount + day.viewerAssets.length) {
        randomDay = day;
        break;
      }

      accumulatedCount += day.viewerAssets.length;
    }
    if (!randomDay) {
      return;
    }

    return randomDay.viewerAssets[randomAssetIndex - accumulatedCount].asset;
  }

  /** Executes callback on assets, handling moves between groups and removals due to filter criteria. */
  update(ids: string[], callback: (asset: TimelineAsset) => void) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    return this.#runAssetCallback(new Set(ids), callback);
  }

  removeAssets(ids: string[]) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const result = this.#runAssetCallback(new Set(ids), () => ({ remove: true }));
    return [...result.notUpdated];
  }

  protected upsertSegmentForAsset(asset: TimelineAsset) {
    const dateTime = getOrderingDate(asset, this.#options.orderBy || AssetOrderBy.TakenAt);
    let month = getTimelineMonthByDate(this, dateTime);

    if (!month) {
      month = new TimelineMonth(this, dateTime, 1, true, this.#options.order, this.#options.orderBy);
      this.months.push(month);
    }
    return month;
  }

  /**
  Adds assets to existing segments, creating new segments as needed.
  
  This is an internal method that assumes the provided assets are not already
  present in the timeline. For updating existing assets, use updateAssetOperation().
  */
  protected addAssetsUpsertSegments(assets: TimelineAsset[]) {
    if (assets.length === 0) {
      return;
    }
    const context = new GroupInsertionCache();
    const monthCount = this.months.length;
    for (const asset of assets) {
      this.upsertSegmentForAsset(asset).addTimelineAsset(asset, context);
    }
    if (this.months.length !== monthCount) {
      this.postCreateSegments();
    }
    this.postUpsert(context);
  }

  #updateAssets(assets: TimelineAsset[]) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const cache = new Map<string, TimelineAsset>(assets.map((asset) => [asset.id, asset]));
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const idsToUpdate = new Set(cache.keys());
    const result = this.#runAssetCallback(idsToUpdate, (asset) => void updateObject(asset, cache.get(asset.id)));
    const notUpdated: TimelineAsset[] = Array.from(result.notUpdated, (assetId) => cache.get(assetId)!);
    return notUpdated;
  }

  #runAssetCallback(ids: Set<string>, callback: (asset: TimelineAsset) => void | { remove?: boolean }) {
    if (ids.size === 0) {
      // eslint-disable-next-line svelte/prefer-svelte-reactivity
      return { updated: new Set<string>(), notUpdated: ids, changedGeometry: false };
    }
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const changedTimelineMonths = new Set<TimelineMonth>();
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    let notUpdated = new Set(ids);
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const updated = new Set<string>();
    const assetsToMoveSegments: MoveAsset[][] = [];
    for (const month of this.months) {
      if (notUpdated.size === 0) {
        break;
      }
      const result = month.runAssetCallback(notUpdated, callback);
      if (result.moveAssets.length > 0) {
        assetsToMoveSegments.push(result.moveAssets);
      }
      if (result.changedGeometry) {
        changedTimelineMonths.add(month);
      }
      notUpdated = setDifference(notUpdated, result.processedIds);
      for (const id of result.processedIds) {
        updated.add(id);
      }
    }
    const assetsToAdd = [];
    for (const segment of assetsToMoveSegments) {
      for (const moveAsset of segment) {
        assetsToAdd.push(moveAsset.asset);
      }
    }
    this.addAssetsUpsertSegments(assetsToAdd);
    const changedGeometry = changedTimelineMonths.size > 0;
    for (const month of changedTimelineMonths) {
      updateGeometry(this, month, { invalidateHeight: true });
    }
    if (changedGeometry) {
      this.updateViewportProximities();
    }
    return { updated, notUpdated, changedGeometry };
  }

  override refreshLayout() {
    for (const month of this.months) {
      updateGeometry(this, month, { invalidateHeight: true });
    }
    this.updateViewportProximities();
  }

  getFirstAsset(): TimelineAsset | undefined {
    return this.months[0]?.getFirstAsset();
  }

  async getLaterAsset(
    assetDescriptor: AssetDescriptor | AssetResponseDto,
    interval: 'asset' | 'day' | 'month' | 'year' = 'asset',
  ): Promise<TimelineAsset | undefined> {
    return await getAssetWithOffset(this, assetDescriptor, interval, 'later');
  }

  async getEarlierAsset(
    assetDescriptor: AssetDescriptor | AssetResponseDto,
    interval: 'asset' | 'day' | 'month' | 'year' = 'asset',
  ): Promise<TimelineAsset | undefined> {
    return await getAssetWithOffset(this, assetDescriptor, interval, 'earlier');
  }

  async getClosestAssetToDate(dateTime: TimelineDateTime) {
    let timelineMonth = findTimelineMonthForDate(this, dateTime);
    if (!timelineMonth) {
      // if exact match not found, find closest
      timelineMonth = findClosestTimelineMonthForDate(this.months, dateTime);
      if (!timelineMonth) {
        return;
      }
    }
    await this.loadTimelineMonth(dateTime, { cancelable: false });
    const asset = timelineMonth.findClosest(dateTime);
    if (asset) {
      return asset;
    }
    for await (const asset of this.assetsIterator({ startTimelineMonth: timelineMonth })) {
      return asset;
    }
  }

  async retrieveRange(start: AssetDescriptor, end: AssetDescriptor) {
    return retrieveRangeUtil(this, start, end);
  }

  isExcluded(asset: TimelineAsset) {
    return (
      isMismatched(this.#options.visibility, asset.visibility) ||
      isMismatched(this.#options.isFavorite, asset.isFavorite) ||
      isMismatched(this.#options.isTrashed, asset.isTrashed) ||
      isMismatched(this.#options.isPrivate, asset.isPrivate) ||
      (asset.isPrivate && !privateModeManager.enabled) ||
      (this.#options.tagId && asset.tags && !asset.tags.includes(this.#options.tagId)) ||
      (this.#options.assetFilter !== undefined && !this.#options.assetFilter.has(asset.id))
    );
  }

  canInsertAssetFromLiveEvent(asset: TimelineAsset) {
    if (this.isExcluded(asset)) {
      return false;
    }
    if (this.#options.albumId || this.#options.personId || this.#options.timelineAlbumId) {
      return false;
    }
    if (this.#options.userId && !this.#options.withPartners && asset.ownerId !== this.#options.userId) {
      return false;
    }
    return true;
  }

  getAssetOrder() {
    return this.#options.order ?? AssetOrder.Desc;
  }

  getOrderBy() {
    return this.#options.orderBy ?? AssetOrderBy.TakenAt;
  }

  protected postCreateSegments(): void {
    this.months.sort((a, b) => {
      return a.yearMonth.year === b.yearMonth.year
        ? b.yearMonth.month - a.yearMonth.month
        : b.yearMonth.year - a.yearMonth.year;
    });
  }

  protected postUpsert(context: GroupInsertionCache): void {
    for (const group of context.existingTimelineDays) {
      group.sortAssets(this.#options.order);
    }

    for (const timelineMonth of context.bucketsWithNewTimelineDays) {
      timelineMonth.sortTimelineDays();
    }

    for (const month of context.updatedBuckets) {
      month.sortTimelineDays();
      updateGeometry(this, month, { invalidateHeight: true });
    }
    this.updateViewportProximities();
  }
}
