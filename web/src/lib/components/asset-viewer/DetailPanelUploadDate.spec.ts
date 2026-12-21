import DetailPanelUploadDate from '#lib/components/asset-viewer/DetailPanelUploadDate.svelte';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const row = () => page.getByTestId('detail-panel-upload-date');

/** the row's text once it shows */
const rowText = async () => {
  await expect.element(row()).toBeVisible();
  return row().element().textContent ?? '';
};

// i18n is not loaded here: translated parts come back as their keys
test('shows the Google Photos upload date and when an import reached Immich', async () => {
  const asset = factory.asset({ createdAt: '2026-09-20T12:00:00.000Z', uploadedAt: '2019-03-10T12:30:00.000Z' });

  await render(DetailPanelUploadDate, { asset });

  const text = await rowText();
  expect(text).toContain('Mar 10, 2019');
  expect(text).toContain('uploaded');
  expect(text).toContain('added_to_immich_date');
});

test('shows one date for an asset uploaded straight to Immich', async () => {
  const asset = factory.asset({ createdAt: '2026-06-15T12:00:00.000Z', uploadedAt: '2026-06-15T12:00:00.000Z' });

  await render(DetailPanelUploadDate, { asset });

  const text = await rowText();
  expect(text).toContain('Jun 15, 2026');
  expect(text).not.toContain('added_to_immich_date');
});

test('falls back to the creation date when the server does not send the upload date', async () => {
  const asset = factory.asset({ createdAt: '2026-06-15T12:00:00.000Z', uploadedAt: undefined });

  await render(DetailPanelUploadDate, { asset });

  expect(await rowText()).toContain('Jun 15, 2026');
});
