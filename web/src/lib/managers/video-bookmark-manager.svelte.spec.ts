import { videoBookmarkManager } from '#lib/managers/video-bookmark-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { VideoBookmarkResponseDto } from '@immich/sdk';

const ids = (bookmarks: VideoBookmarkResponseDto[]) => bookmarks.map(({ id }) => id);

describe('VideoBookmarkManager', () => {
  beforeEach(() => {
    videoBookmarkManager.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    videoBookmarkManager.clear();
  });

  test('loads the bookmarks of a video in time order, once per video', async ({ data, api }) => {
    const video = factory.asset();
    data.addVideoBookmarks([
      factory.videoBookmark({ id: 'late', assetId: video.id, time: 90_000 }),
      factory.videoBookmark({ id: 'early', assetId: video.id, time: 5000 }),
    ]);

    await videoBookmarkManager.load(video.id);
    await videoBookmarkManager.load(video.id);

    expect(api.getVideoBookmarks.calls).toEqual([{ params: { assetId: video.id } }]);
    expect(ids(videoBookmarkManager.bookmarks)).toEqual(['early', 'late']);
  });

  test('ignores a slow response for a video that is no longer open', async ({ api }) => {
    const [first, second] = [factory.asset(), factory.asset()];
    let answerFirst = () => {};
    const firstAnswered = new Promise<void>((resolve) => (answerFirst = resolve));
    api.on({
      getVideoBookmarks: async ({ params }) => {
        if (params.assetId === first.id) {
          await firstAnswered;
          return { json: [factory.videoBookmark({ id: 'first', assetId: first.id })] };
        }
        return { json: [factory.videoBookmark({ id: 'second', assetId: second.id })] };
      },
    });

    const loadingFirst = videoBookmarkManager.load(first.id);
    await videoBookmarkManager.load(second.id);
    answerFirst();
    await loadingFirst;

    expect(videoBookmarkManager.assetId).toBe(second.id);
    expect(ids(videoBookmarkManager.bookmarks)).toEqual(['second']);
  });

  test('adds a bookmark at the position of the attached player, rounded to whole milliseconds', async ({
    data,
    api,
  }) => {
    const video = factory.asset();
    data.addVideoBookmarks(factory.videoBookmark({ id: 'later', assetId: video.id, time: 60_000 }));
    await videoBookmarkManager.load(video.id);
    const detach = videoBookmarkManager.attachPlayer(video.id, () => 12_345.6);

    const added = await videoBookmarkManager.addAtCurrentPosition(video.id);

    expect(api.createVideoBookmark).toHaveBeenCalledWith({ body: { assetId: video.id, time: 12_346 } });
    expect(added).toEqual(expect.objectContaining({ assetId: video.id, time: 12_346 }));
    expect(ids(videoBookmarkManager.bookmarks)).toEqual([added!.id, 'later']);

    detach();
    await expect(videoBookmarkManager.addAtCurrentPosition(video.id)).resolves.toBeUndefined();
    expect(api.createVideoBookmark.calls).toHaveLength(1);
  });

  test('does not add a bookmark for another video than the attached player shows', async ({ api }) => {
    videoBookmarkManager.attachPlayer('asset-1', () => 1000);

    await expect(videoBookmarkManager.addAtCurrentPosition('asset-2')).resolves.toBeUndefined();

    expect(api.createVideoBookmark).not.toHaveBeenCalled();
  });

  test('renames and removes bookmarks', async ({ data, api }) => {
    const video = factory.asset();
    data.addVideoBookmarks([
      factory.videoBookmark({ id: 'a', assetId: video.id, time: 1000 }),
      factory.videoBookmark({ id: 'b', assetId: video.id, time: 2000 }),
    ]);
    await videoBookmarkManager.load(video.id);

    await videoBookmarkManager.rename('a', 'Cake');
    // the same label once trimmed is not sent again
    await videoBookmarkManager.rename('a', ' Cake ');
    await videoBookmarkManager.remove('b');

    expect(api.updateVideoBookmark).toHaveBeenCalledWith({ params: { id: 'a' }, body: { label: 'Cake' } });
    expect(api.updateVideoBookmark.calls).toHaveLength(1);
    expect(api.deleteVideoBookmark).toHaveBeenCalledWith({ params: { id: 'b' } });
    expect(videoBookmarkManager.bookmarks).toEqual([expect.objectContaining({ id: 'a', label: 'Cake' })]);
  });

  test('moves a bookmark right away and saves quick moves once', async ({ data, api, settle }) => {
    const video = factory.asset();
    data.addVideoBookmarks([
      factory.videoBookmark({ id: 'a', assetId: video.id, time: 10_000 }),
      factory.videoBookmark({ id: 'b', assetId: video.id, time: 20_000 }),
    ]);
    await videoBookmarkManager.load(video.id);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    videoBookmarkManager.setTime('a', 11_000);
    videoBookmarkManager.setTime('a', 23_000);

    // re-sorted immediately, nothing sent yet
    expect(videoBookmarkManager.bookmarks.map(({ id, time }) => `${id}@${time}`)).toEqual(['b@20000', 'a@23000']);
    expect(api.updateVideoBookmark).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    vi.useRealTimers();
    await settle();
    expect(api.updateVideoBookmark).toHaveBeenCalledWith({ params: { id: 'a' }, body: { time: 23_000 } });
    expect(api.updateVideoBookmark.calls).toHaveLength(1);
  });

  test('never moves a bookmark before the start', async ({ data, api, settle }) => {
    const video = factory.asset();
    data.addVideoBookmarks(factory.videoBookmark({ id: 'a', assetId: video.id, time: 3000 }));
    await videoBookmarkManager.load(video.id);

    videoBookmarkManager.setTime('a', -5000);

    expect(videoBookmarkManager.bookmarks[0]).toEqual(expect.objectContaining({ id: 'a', time: 0 }));
    await vi.waitFor(() => expect(api.updateVideoBookmark.calls).toHaveLength(1));
    await settle();
    expect(api.updateVideoBookmark).toHaveBeenCalledWith({ params: { id: 'a' }, body: { time: 0 } });
  });

  test('finds the next and the previous bookmark from a position', async ({ data }) => {
    const video = factory.asset();
    data.addVideoBookmarks([
      factory.videoBookmark({ id: 'a', assetId: video.id, time: 10_000 }),
      factory.videoBookmark({ id: 'b', assetId: video.id, time: 20_000 }),
      factory.videoBookmark({ id: 'c', assetId: video.id, time: 30_000 }),
    ]);
    await videoBookmarkManager.load(video.id);

    expect(videoBookmarkManager.next(0)?.id).toBe('a');
    // right on a bookmark (after a jump), next moves on instead of staying
    expect(videoBookmarkManager.next(10_000)?.id).toBe('b');
    expect(videoBookmarkManager.next(30_000)).toBeUndefined();
    // just after a bookmark, previous skips it so a second press keeps going back
    expect(videoBookmarkManager.previous(20_300)?.id).toBe('a');
    expect(videoBookmarkManager.previous(25_000)?.id).toBe('b');
    expect(videoBookmarkManager.previous(10_000)).toBeUndefined();
  });

  test('reloads what the server kept when a move cannot be saved', async ({ data, api, logger, settle }) => {
    const video = factory.asset();
    data.addVideoBookmarks(factory.videoBookmark({ id: 'a', assetId: video.id, time: 10_000 }));
    api.on({ updateVideoBookmark: () => ({ status: 500, json: { message: 'Server error', statusCode: 500 } }) });
    await videoBookmarkManager.load(video.id);

    videoBookmarkManager.setTime('a', 12_000);
    await vi.waitFor(() => expect(api.getVideoBookmarks.calls).toHaveLength(2));
    await settle();

    expect(api.updateVideoBookmark).toHaveBeenCalledWith({ params: { id: 'a' }, body: { time: 12_000 } });
    expect(logger.error).toHaveBeenCalledWith(/handleError/);
    expect(videoBookmarkManager.bookmarks).toEqual([expect.objectContaining({ id: 'a', time: 10_000 })]);
  });
});
