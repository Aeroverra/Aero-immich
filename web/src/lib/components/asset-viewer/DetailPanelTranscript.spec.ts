import DetailPanelTranscript from '#lib/components/asset-viewer/DetailPanelTranscript.svelte';
import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
import { videoTranscriptManager } from '#lib/managers/video-transcript-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { AssetTypeEnum, type AssetTranscriptResponseDto } from '@immich/sdk';
import { expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const withLines = (assetId: string): AssetTranscriptResponseDto => ({
  assetId,
  language: 'en',
  segments: [
    { startTime: 110, endTime: 4490, text: "I'm going to do the best I can because I'm driving." },
    { startTime: 6790, endTime: 14_850, text: 'But I just went to the last full moon party.' },
    { startTime: 484_000, endTime: 488_000, text: 'And I don’t know what to feel.' },
  ],
});

const panel = () => page.getByTestId('detail-panel-transcript');

describe('DetailPanelTranscript', () => {
  beforeEach(() => {
    videoTranscriptManager.clear();
  });

  afterEach(() => {
    videoTranscriptManager.clear();
  });

  test('is hidden for photos', async () => {
    await render(DetailPanelTranscript, { asset: factory.asset({ type: AssetTypeEnum.Image }) });

    await expect.element(panel()).not.toBeInTheDocument();
  });

  test('is hidden when the video has no speech', async ({ data }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video });
    data.addAssets(video);
    await videoTranscriptManager.load(video.id);

    await render(DetailPanelTranscript, { asset: video });

    await expect.element(panel()).not.toBeInTheDocument();
    expect(videoTranscriptManager.captionsUrl).toBeUndefined();
  });

  test('lists the lines and plays from one when clicked', async ({ data, api }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video });
    data.addAssets(video).setTranscript(withLines(video.id));
    const emit = vi.spyOn(assetViewerManager, 'emit');
    await videoTranscriptManager.load(video.id);

    await render(DetailPanelTranscript, { asset: video });

    expect(api.getAssetTranscript).toHaveBeenCalledWith({ params: { id: video.id } });
    await expect.element(page.getByText('8:04')).toBeInTheDocument();
    await page.getByText('But I just went to the last full moon party.').click();
    expect(emit).toHaveBeenCalledWith('VideoSeek', 6790, true);
    expect(videoTranscriptManager.captionsUrl).toMatch(/^blob:/);
  });

  test('marks the line being said', async ({ data }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video });
    data.addAssets(video).setTranscript(withLines(video.id));
    await videoTranscriptManager.load(video.id);
    videoTranscriptManager.setPlayback(video.id, 10_000, false);

    const { container } = await render(DetailPanelTranscript, { asset: video });

    await expect.element(panel()).toBeInTheDocument();
    const current = container.querySelectorAll('button[aria-current="true"]');
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toContain('full moon party');
  });

  test('filters the lines with the search field', async ({ data }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video });
    data.addAssets(video).setTranscript(withLines(video.id));
    await videoTranscriptManager.load(video.id);

    await render(DetailPanelTranscript, { asset: video });

    const search = page.getByRole('searchbox', { name: 'transcript_search' });
    await search.fill('moon');
    await expect.element(page.getByText(/driving/)).not.toBeInTheDocument();
    await expect.element(page.getByText(/full moon party/)).toBeInTheDocument();

    await search.fill('moon nothing');
    await expect.element(page.getByText('transcript_no_matches')).toBeInTheDocument();
  });
});
