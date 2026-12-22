import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';
import { AssetJobName, AssetTypeEnum } from '@immich/sdk';

test('runs each asset job from the viewer', async ({ page, data, api, app }) => {
  const asset = factory.asset({ type: AssetTypeEnum.Video });
  data.addAssets(asset);
  await page.goto(Route.viewAsset({ id: asset.id }));
  await app.viewer.waitForAsset(asset);
  await expect(app.viewer.video).toBeFocused();

  for (const { action, name, toast } of [
    { action: 'refresh_faces', name: AssetJobName.RefreshFaces, toast: 'refreshing_faces' },
    { action: 'refresh_metadata', name: AssetJobName.RefreshMetadata, toast: 'refreshing_metadata' },
    { action: 'refresh_thumbnails', name: AssetJobName.RegenerateThumbnail, toast: 'regenerating_thumbnails' },
    { action: 'refresh_encoded_videos', name: AssetJobName.TranscodeVideo, toast: 'refreshing_encoded_video' },
  ]) {
    await app.viewer.runJob(action);

    await expect(app.toast(toast)).toBeVisible();
    expect(api.runAssetJobs).toHaveBeenCalledWith({ body: { name, assetIds: [asset.id] } });
  }
});

test('transcribes a video from the viewer, or refreshes the transcript it has', async ({ page, data, api, app }) => {
  data.serverFeatures.videoTranscription = true;
  const [video, transcribed] = [
    factory.asset({ type: AssetTypeEnum.Video }),
    factory.asset({ type: AssetTypeEnum.Video }),
  ];
  data.addAssets([video, transcribed]).setTranscript({
    assetId: transcribed.id,
    language: 'en',
    segments: [{ startTime: 0, endTime: 1000, text: 'Hello' }],
  });

  await page.goto(Route.viewAsset({ id: video.id }));
  await app.viewer.waitForAsset(video);
  await app.viewer.runJob('transcribe_video');

  await expect(app.toast('transcription_queued')).toBeVisible();
  expect(api.runAssetJobs).toHaveBeenCalledWith({ body: { name: AssetJobName.TranscribeVideo, assetIds: [video.id] } });

  await page.goto(Route.viewAsset({ id: transcribed.id }));
  await app.viewer.waitForAsset(transcribed);
  await expect.poll(() => api.getAssetTranscript.calls.length).toBeGreaterThan(0);
  await app.viewer.runJob('refresh_transcript');

  expect(api.runAssetJobs).toHaveBeenCalledWith({
    body: { name: AssetJobName.TranscribeVideo, assetIds: [transcribed.id] },
  });
});

test('offers no transcription while it is off, or for a photo', async ({ page, data, app }) => {
  const [video, photo] = [factory.asset({ type: AssetTypeEnum.Video }), factory.asset()];
  data.addAssets([video, photo]);
  const transcribe = page.getByRole('menuitem', { name: 'transcribe_video', exact: true });

  await page.goto(Route.viewAsset({ id: video.id }));
  await app.viewer.waitForAsset(video);
  await app.viewer.moreButton.click();
  await expect(page.getByRole('menuitem', { name: 'refresh_encoded_videos', exact: true })).toBeVisible();
  await expect(transcribe).toHaveCount(0);

  data.serverFeatures.videoTranscription = true;
  await page.goto(Route.viewAsset({ id: photo.id }));
  await app.viewer.waitForAsset(photo);
  await app.viewer.moreButton.click();
  await expect(page.getByRole('menuitem', { name: 'refresh_metadata', exact: true })).toBeVisible();
  await expect(transcribe).toHaveCount(0);
});

test('transcribes the selected videos, and only offers it for videos', async ({ page, data, api, app }) => {
  data.serverFeatures.videoTranscription = true;
  const [first, second, photo] = [
    factory.asset({ type: AssetTypeEnum.Video, fileCreatedAt: '2025-06-03T12:00:00.000Z' }),
    factory.asset({ type: AssetTypeEnum.Video, fileCreatedAt: '2025-06-02T12:00:00.000Z' }),
    factory.asset({ fileCreatedAt: '2025-06-01T12:00:00.000Z' }),
  ];
  data.addAssets([first, second, photo]);
  const menu = page.getByLabel('menu', { exact: true });
  const transcribe = page.getByRole('menuitem', { name: 'transcribe_videos', exact: true });

  await page.goto(Route.photos());
  await app.timeline.select(first);
  await app.timeline.select(second);
  await menu.click();
  await transcribe.click();

  await expect(app.toast('transcription_queued')).toBeVisible();
  expect(api.runAssetJobs).toHaveBeenCalledWith({
    body: { name: AssetJobName.TranscribeVideo, assetIds: expect.arrayContaining([first.id, second.id]) },
  });

  await app.timeline.select(first);
  await app.timeline.select(photo);
  await menu.click();
  await expect(page.getByRole('menuitem', { name: 'refresh_metadata', exact: true })).toBeVisible();
  await expect(transcribe).toHaveCount(0);
});
