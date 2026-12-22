import DetailPanelMetadata from '#lib/components/asset-viewer/DetailPanelMetadata.svelte';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { AssetMetadataResponseDto } from '@immich/sdk';
import { expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const item = (key: string, value: object): AssetMetadataResponseDto => ({
  key,
  value,
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const toggle = () => page.getByRole('button', { name: 'asset_metadata', exact: true });

// the expanded state is remembered across renders, so set it explicitly
const setExpanded = async (expanded: boolean) => {
  await expect.element(toggle()).toBeVisible();
  if (toggle().element().getAttribute('aria-expanded') !== String(expanded)) {
    await toggle().click();
  }
  await expect.element(toggle()).toHaveAttribute('aria-expanded', String(expanded));
};

test('shows the Google Photos link and readable fields on demand', async ({ data }) => {
  const asset = factory.asset();
  data.setAssetMetadata(asset.id, [
    item('google-photos', {
      url: 'https://photos.google.com/photo/abc',
      views: 3,
      appPackage: 'com.whatsapp',
      origin: 'mobileUpload',
      people: ['Thomas', 'Graham'],
    }),
  ]);

  await render(DetailPanelMetadata, { asset, isOwner: true });

  await expect
    .element(page.getByRole('link', { name: 'open_in_google_photos' }))
    .toHaveAttribute('href', 'https://photos.google.com/photo/abc');

  await setExpanded(false);
  await expect.element(page.getByText('com.whatsapp')).not.toBeInTheDocument();

  await setExpanded(true);
  await expect.element(page.getByText('asset_metadata_app')).toBeVisible();
  await expect.element(page.getByText('com.whatsapp')).toBeVisible();
  await expect.element(page.getByText('asset_metadata_origin_mobile_upload')).toBeVisible();
  await expect.element(page.getByText('Thomas, Graham')).toBeVisible();
  await expect.element(page.getByText(/"appPackage"/)).not.toBeInTheDocument();

  await page.getByRole('button', { name: 'asset_metadata_show_raw' }).click();
  await expect.element(page.getByText(/"appPackage"/)).toBeVisible();
});

test('closes the raw values when another asset is shown', async ({ data }) => {
  const first = factory.asset();
  const second = factory.asset();
  data.setAssetMetadata(first.id, [item('my-import', { album: 'Trip' })]);
  data.setAssetMetadata(second.id, [item('my-import', { album: 'Beach' })]);

  const { rerender } = await render(DetailPanelMetadata, { asset: first, isOwner: true });
  await setExpanded(true);
  await page.getByRole('button', { name: 'asset_metadata_show_raw' }).click();
  await expect.element(page.getByText(/"album": "Trip"/)).toBeVisible();

  await rerender({ asset: second, isOwner: true });

  await expect.element(page.getByText('Beach', { exact: true })).toBeVisible();
  await expect.element(page.getByRole('button', { name: 'asset_metadata_show_raw' })).toBeVisible();
  await expect.element(page.getByText(/"album"/)).not.toBeInTheDocument();
});

test('ignores links that do not point to Google Photos', async ({ data }) => {
  const asset = factory.asset();
  data.setAssetMetadata(asset.id, [item('google-photos', { url: 'https://example.com/x', views: 1 })]);

  await render(DetailPanelMetadata, { asset, isOwner: true });

  await expect.element(toggle()).toBeVisible();
  await expect.element(page.getByRole('link')).not.toBeInTheDocument();
});

test('shows other keys as plain fields and hides internal keys', async ({ data }) => {
  const asset = factory.asset();
  data.setAssetMetadata(asset.id, [
    item('mobile-app', { iCloudId: 'secret-id' }),
    item('my-import', { album: 'Trip', rating: 4 }),
  ]);

  await render(DetailPanelMetadata, { asset, isOwner: true });
  await setExpanded(true);

  await expect.element(page.getByText('my-import')).toBeVisible();
  await expect.element(page.getByText('album', { exact: true })).toBeVisible();
  await expect.element(page.getByText('Trip')).toBeVisible();
  await expect.element(page.getByText(/secret-id/)).not.toBeInTheDocument();
});

test('stays hidden with only internal keys', async ({ data, api, settle }) => {
  const asset = factory.asset();
  data.setAssetMetadata(asset.id, [item('mobile-app', { iCloudId: 'x' })]);

  await render(DetailPanelMetadata, { asset, isOwner: true });
  await settle();

  expect(api.getAssetMetadata).toHaveBeenCalledWith({ params: { id: asset.id } });
  await expect.element(page.getByTestId('detail-panel-metadata')).not.toBeInTheDocument();
});

test('does not load the metadata of an asset of another user', async ({ data, api, settle }) => {
  const asset = factory.asset();
  data.setAssetMetadata(asset.id, [item('my-import', { album: 'Trip' })]);

  await render(DetailPanelMetadata, { asset, isOwner: false });
  await settle();

  expect(api.getAssetMetadata).not.toHaveBeenCalled();
  await expect.element(page.getByTestId('detail-panel-metadata')).not.toBeInTheDocument();
});
