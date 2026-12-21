import DetailPanelBookmarks from '#lib/components/asset-viewer/DetailPanelBookmarks.svelte';
import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
import { videoBookmarkManager } from '#lib/managers/video-bookmark-manager.svelte.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import { AssetTypeEnum, type VideoBookmarkResponseDto } from '@immich/sdk';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

const timeField = () => page.getByRole('textbox', { name: 'video_bookmark_time' });

beforeEach(() => {
  videoBookmarkManager.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  videoBookmarkManager.clear();
});

/** a video open in the viewer, whose player loaded the bookmarks */
const setup = async (
  data: MockData,
  bookmarks: Array<Partial<VideoBookmarkResponseDto>> = [{ id: 'candles', time: 83_000, label: 'Candles' }],
  { duration }: { duration?: number } = {},
) => {
  const video = factory.asset({ type: AssetTypeEnum.Video, ...(duration && { duration }) });
  data.addAssets(video);
  data.addVideoBookmarks(bookmarks.map((bookmark) => factory.videoBookmark({ ...bookmark, assetId: video.id })));
  await videoBookmarkManager.load(video.id);
  return video;
};

test('is hidden for photos', async () => {
  await renderWithTooltips(DetailPanelBookmarks, { asset: factory.asset({ type: AssetTypeEnum.Image }) });

  await expect.element(page.getByTestId('detail-panel-bookmarks')).not.toBeInTheDocument();
});

test('lists bookmarks and plays from one when clicked', async ({ data }) => {
  const emit = vi.spyOn(assetViewerManager, 'emit');
  const video = await setup(data, [
    { id: 'candles', time: 83_000, label: 'Candles' },
    { id: 'start', time: 5000, label: '' },
  ]);

  await renderWithTooltips(DetailPanelBookmarks, { asset: video });

  await expect.element(page.getByText('video_bookmark_untitled')).toBeVisible();
  await page.getByText('Candles').click();
  expect(emit).toHaveBeenCalledWith('VideoSeek', 83_000, true);
});

test('renames a bookmark with Enter', async ({ data, api }) => {
  const video = await setup(data);
  await renderWithTooltips(DetailPanelBookmarks, { asset: video });

  await page.getByRole('button', { name: 'edit_video_bookmark' }).click();
  await page.getByRole('textbox', { name: 'video_bookmark_label' }).fill('Cake');
  await userEvent.keyboard('{Enter}');

  expect(api.updateVideoBookmark).toHaveBeenCalledWith({ params: { id: 'candles' }, body: { label: 'Cake' } });
  await expect.element(page.getByText('Cake')).toBeVisible();
});

test('moves a bookmark by a second with the buttons and shows the new moment', async ({ data, api, settle }) => {
  const emit = vi.spyOn(assetViewerManager, 'emit');
  const video = await setup(data);
  await renderWithTooltips(DetailPanelBookmarks, { asset: video });

  await page.getByRole('button', { name: 'edit_video_bookmark' }).click();
  // the save waits for a pause in the clicks; a click can take longer than that pause under load, so the clock stands
  // still until the clicks are done
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const later = page.getByRole('button', { name: 'video_bookmark_later' });
  await later.click();
  await later.click();
  await page.getByRole('button', { name: 'video_bookmark_earlier' }).click();
  await later.click();

  // the panel and the player follow every click, nothing is saved yet
  await expect.element(timeField()).toHaveValue('1:25');
  expect(emit).toHaveBeenLastCalledWith('VideoSeek', 85_000);
  expect(api.updateVideoBookmark).not.toHaveBeenCalled();

  // clicks in a row are saved once, with the last position
  await vi.advanceTimersByTimeAsync(500);
  vi.useRealTimers();
  await settle();
  expect(api.updateVideoBookmark).toHaveBeenCalledWith({ params: { id: 'candles' }, body: { time: 85_000 } });
  expect(api.updateVideoBookmark.calls).toHaveLength(1);
});

test('takes a typed time and flags text that is not a time', async ({ data, api }) => {
  const video = await setup(data, undefined, { duration: 150_000 });
  await renderWithTooltips(DetailPanelBookmarks, { asset: video });

  await page.getByRole('button', { name: 'edit_video_bookmark' }).click();
  await timeField().fill('abc');
  await userEvent.keyboard('{Enter}');
  await expect.element(timeField()).toHaveAttribute('aria-invalid', 'true');

  await timeField().fill('2:05');
  await userEvent.keyboard('{Enter}');
  await expect.element(timeField()).toHaveAttribute('aria-invalid', 'false');
  expect(api.updateVideoBookmark).toHaveBeenCalledWith({ params: { id: 'candles' }, body: { time: 125_000 } });
  await vi.waitFor(() => expect(api.updateVideoBookmark.calls).toHaveLength(1));

  // the time never goes past the end of the video
  await timeField().fill('9:00');
  await userEvent.keyboard('{Enter}');
  await expect.element(timeField()).toHaveValue('2:30');
  expect(api.updateVideoBookmark).toHaveBeenCalledWith({ params: { id: 'candles' }, body: { time: 150_000 } });
  await vi.waitFor(() => expect(api.updateVideoBookmark.calls).toHaveLength(2));

  // and the arrow keys nudge it too
  await userEvent.keyboard('{ArrowDown}');
  await expect.element(timeField()).toHaveValue('2:29');
  expect(api.updateVideoBookmark).toHaveBeenCalledWith({ params: { id: 'candles' }, body: { time: 149_000 } });
});

test('shows a hint when the video has no bookmarks yet', async ({ data }) => {
  const video = await setup(data, []);

  await renderWithTooltips(DetailPanelBookmarks, { asset: video });

  await expect.element(page.getByText('no_video_bookmarks')).toBeVisible();
});
