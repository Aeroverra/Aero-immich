import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';
import { AssetTypeEnum, type MetadataSearchDto } from '@immich/sdk';
import type { Page } from '@playwright/test';

// the mocked playback has no range support, so the browser cannot really seek: record the seeks instead
const recordSeeks = (page: Page) =>
  page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!;
    const seeks: number[] = [];
    Object.assign(globalThis, { videoSeeks: seeks });
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      ...descriptor,
      set(this: HTMLMediaElement, value: number) {
        seeks.push(value);
        descriptor.set!.call(this, value);
      },
    });
  });

const getSeeks = (page: Page) => page.evaluate(() => (globalThis as unknown as { videoSeeks: number[] }).videoSeeks);

test.describe('video viewer', () => {
  test('space pauses and resumes the video', async ({ page, data, app }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000 });
    data.addAssets(video);
    await page.goto(Route.viewAsset({ id: video.id }));
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);

    await page.keyboard.press(' ');
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(true);

    await page.keyboard.press(' ');
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);
  });

  test('plays the encoded video when realtime transcoding is off', async ({ page, data, api, app }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000 });
    data.addAssets(video);

    await page.goto(Route.viewAsset({ id: video.id }));

    await expect(app.viewer.video).toHaveAttribute('src', new RegExp(`/assets/${video.id}/video/playback`));
    expect(api.playAssetVideo).toHaveBeenCalledWith({ params: expect.objectContaining({ id: video.id }) });
  });

  test('jumps to the moment a face was found in the video', async ({ page, data, app }) => {
    await recordSeeks(page);
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000 });
    const alice = factory.person({ name: 'Alice Johnson' });
    data
      .addAssets(video)
      .addPeople(alice)
      .addFaces(video.id, [factory.face({ person: alice, frameTimestamp: 2000 }), factory.face({ person: alice })]);
    await page.goto(Route.viewAsset({ id: video.id }));
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);
    await app.viewer.openDetailPanel();

    // only the face found in a video frame has a position; the thumbnail face has none
    const jumpButton = app.viewer.detailPanel.getByRole('button', { name: 'jump_to_time', exact: true });
    await expect(jumpButton).toHaveCount(1);
    await expect(jumpButton).toHaveText('0:02');
    await jumpButton.click();

    // paused on the moment, so it can be checked
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(true);
    await expect.poll(() => getSeeks(page)).toContain(2);
  });

  test('opens at the frame of the face it was opened for', async ({ page, data, app }) => {
    await recordSeeks(page);
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000 });
    const face = factory.face({ frameTimestamp: 3000 });
    data.addAssets(video).addFaces(video.id, [face, factory.face()]);

    await page.goto(Route.viewAsset({ id: video.id }, { face: face.id }));

    await expect.poll(() => getSeeks(page)).toContain(3);
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(true);
  });

  test('shows the transcript with captions and plays from a line', async ({ page, data, app }) => {
    await recordSeeks(page);
    data.serverFeatures.videoTranscription = true;
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000 });
    data.addAssets(video).setTranscript({
      assetId: video.id,
      language: 'en',
      segments: [
        { startTime: 1000, endTime: 2500, text: 'Hello from the beach' },
        { startTime: 3000, endTime: 4500, text: 'Look at the waves' },
      ],
    });
    await page.goto(Route.viewAsset({ id: video.id }));
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);

    await expect(app.viewer.video.locator('track[kind="captions"]')).toHaveAttribute('srclang', 'en');
    await expect(page.getByTestId('video-captions-button')).toBeAttached();

    await page.keyboard.press(' ');
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(true);
    await app.viewer.openDetailPanel();
    const transcript = app.viewer.detailPanel.getByTestId('detail-panel-transcript');
    await expect(transcript.getByRole('listitem')).toHaveCount(2);
    await transcript.getByText('Look at the waves').click();

    // a line plays from there, unlike a face position that pauses on the moment
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);
    await expect.poll(() => getSeeks(page)).toContain(3);
  });

  test('a spoken words search says where it was said and jumps there', async ({ page, data, api, app }) => {
    await recordSeeks(page);
    data.serverFeatures.videoTranscription = true;
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 600_000 });
    data.addAssets(video);
    api.on({
      searchAssets: ({ body }: { body: MetadataSearchDto }) => {
        const results = data.searchAssets(body);
        const matchedTranscripts = [{ assetId: video.id, startTime: 3000, endTime: 4500, text: 'Look at the waves' }];
        return { json: { ...results, assets: { ...results.assets, matchedTranscripts } } };
      },
    });
    const query = encodeURIComponent(JSON.stringify({ transcript: 'waves' }));
    await page.goto(`/search/photos/${video.id}?query=${query}`);
    await app.viewer.waitForAsset(video);

    const chip = page.getByTestId('video-search-match');
    await expect(chip).toHaveText('video_transcript_match');
    await expect(chip).toHaveAttribute('title', 'video_transcript_match_description');
    await expect(page.getByTestId('video-search-match-marker').getByRole('button')).toHaveAttribute(
      'title',
      'video_transcript_match',
    );
    await chip.click();

    await expect.poll(() => getSeeks(page)).toContain(3);
    expect(api.searchAssets).toHaveBeenCalledWith({ body: expect.objectContaining({ transcript: 'waves' }) });
  });

  test('leaves the transcript out when transcription is off', async ({ page, data, api, app }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000 });
    data.addAssets(video);
    await page.goto(Route.viewAsset({ id: video.id }));
    await app.viewer.openDetailPanel();

    await expect(page.getByTestId('video-captions-button')).toHaveCount(0);
    await expect(app.viewer.detailPanel.getByTestId('detail-panel-transcript')).toHaveCount(0);
    expect(api.getAssetTranscript).not.toHaveBeenCalled();
  });

  test('b bookmarks the playing moment, shown on the seek bar and in the info panel', async ({
    page,
    data,
    api,
    app,
  }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000 });
    data.addAssets(video).addVideoBookmarks(factory.videoBookmark({ assetId: video.id, time: 4000, label: 'Candles' }));
    await page.goto(Route.viewAsset({ id: video.id }));
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);

    const markers = page.getByTestId('video-bookmark-markers').getByRole('button');
    await expect(markers).toHaveCount(1);
    await expect(markers.first()).toHaveAttribute('title', '0:04 Candles');

    await page.keyboard.press('b');
    expect(api.createVideoBookmark).toHaveBeenCalledWith({ body: expect.objectContaining({ assetId: video.id }) });
    await expect(markers).toHaveCount(2);

    await app.viewer.openDetailPanel();
    const panel = app.viewer.detailPanel.getByTestId('detail-panel-bookmarks');
    await expect(panel.getByText('Candles')).toBeVisible();
    await expect(panel.getByText('video_bookmark_untitled')).toBeVisible();
  });

  test('says whether the transcoded copy or the original file plays', async ({ page, data, app }) => {
    const transcoded = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000, hasEncodedVideo: true });
    const original = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000, hasEncodedVideo: false });
    data.addAssets([transcoded, original]);
    const label = page.getByTestId('video-playback-source');

    await page.goto(Route.viewAsset({ id: transcoded.id }));
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);
    await expect(label).toContainText('video_source_transcoded');
    await expect(label).toHaveAttribute('title', 'video_source_transcoded_description');

    await page.goto(Route.viewAsset({ id: original.id }));
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);
    await expect(label).toContainText('video_source_original');
  });

  test('has no playback source label when the server does not say', async ({ page, data, app }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000 });
    data.addAssets(video);

    await page.goto(Route.viewAsset({ id: video.id }));
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);
    await expect(page.getByTestId('video-playback-source')).toHaveCount(0);
  });

  test('has no bookmarks in a shared link', async ({ page, context, data, app }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video, duration: 10_000 });
    const link = factory.sharedLink({ assets: [video] });
    data.addAssets(video).addSharedLinks(link);
    await context.clearCookies();
    await page.goto(`${Route.viewSharedLink({ key: link.key })}/photos/${video.id}`);
    await expect.poll(() => app.viewer.isVideoPaused()).toBe(false);

    await page.keyboard.press('b');
    await expect(page.getByRole('button', { name: 'add_video_bookmark' })).toHaveCount(0);
    await expect(page.getByTestId('video-bookmark-markers')).toHaveCount(0);
  });
});
