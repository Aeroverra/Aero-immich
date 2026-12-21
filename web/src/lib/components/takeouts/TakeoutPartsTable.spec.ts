import en from '#i18n/en.json';
import TakeoutPartsTable from '#lib/components/takeouts/TakeoutPartsTable.svelte';
import { takeoutFactory } from '#test/common/takeout-factories.ts';
import { TakeoutPartReadStatus } from '@immich/sdk';
import { addMessages, init } from 'svelte-i18n';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const GiB = 2 ** 30;

const readAgainButton = () => page.getByRole('button', { name: 'Read failed parts again', exact: true });

describe('TakeoutPartsTable component', () => {
  beforeAll(async () => {
    addMessages('en', en);
    await init({ fallbackLocale: 'en', initialLocale: 'en' });
  });

  it.each([
    { readStatus: TakeoutPartReadStatus.NotRead, label: 'Not read yet' },
    { readStatus: TakeoutPartReadStatus.Reading, label: 'Reading' },
    { readStatus: TakeoutPartReadStatus.Partial, label: 'Partly read' },
    { readStatus: TakeoutPartReadStatus.Read, label: 'Read' },
    { readStatus: TakeoutPartReadStatus.Missing, label: 'Missing' },
  ])('shows the read state $readStatus as $label', async ({ readStatus, label }) => {
    await render(TakeoutPartsTable, { parts: [takeoutFactory.part({ id: 'p', readStatus })] });

    await expect.element(page.getByTestId('part-p').getByText(label, { exact: true })).toBeInTheDocument();
  });

  it('shows the bytes read and the file count of a read part', async () => {
    await render(TakeoutPartsTable, {
      parts: [
        takeoutFactory.part({
          id: 'p',
          readStatus: TakeoutPartReadStatus.Read,
          bytesRead: 2 * GiB,
          entryCount: 1234,
        }),
      ],
    });

    await expect
      .element(page.getByTestId('part-p').getByText('2 GiB read · 1,234 files', { exact: true }))
      .toBeInTheDocument();
  });

  it('shows where a part failed and offers to read failed parts again', async () => {
    const onRescan = vi.fn();
    await render(TakeoutPartsTable, {
      parts: [
        takeoutFactory.part({
          id: 'bad',
          size: 5000,
          readStatus: TakeoutPartReadStatus.Error,
          readError: 'gzip CRC mismatch',
          readErrorOffset: 1234,
        }),
      ],
      onRescan,
    });

    const row = page.getByTestId('part-bad');
    await expect.element(row.getByText('Error at byte 1,234 of 5,000', { exact: true })).toBeInTheDocument();
    await expect.element(row.getByText('gzip CRC mismatch', { exact: true })).toBeInTheDocument();

    await readAgainButton().click();
    expect(onRescan).toHaveBeenCalledOnce();
  });

  it('offers no read-again button without a failed part or a handler', async () => {
    const { unmount } = await render(TakeoutPartsTable, {
      parts: [takeoutFactory.part({ readStatus: TakeoutPartReadStatus.Read })],
      onRescan: vi.fn(),
    });
    await expect.element(readAgainButton()).not.toBeInTheDocument();
    await unmount();

    await render(TakeoutPartsTable, { parts: [takeoutFactory.part({ readStatus: TakeoutPartReadStatus.Error })] });
    await expect.element(readAgainButton()).not.toBeInTheDocument();
  });

  it('flags a zip part whose listing could not be read, with the error', async () => {
    const part = takeoutFactory.part({ id: 'zip', fileName: 'takeout-20260101T000000Z-002.zip' });
    await render(TakeoutPartsTable, {
      parts: [part],
      corruptParts: ['takeout-20260101T000000Z-002.zip: end of central directory not found'],
    });

    const row = page.getByTestId('part-zip');
    await expect.element(row.getByText('This part could not be read', { exact: true })).toBeInTheDocument();
    await expect.element(row.getByText('end of central directory not found', { exact: true })).toBeInTheDocument();
  });

  it('shows no read state for the index part', async () => {
    await render(TakeoutPartsTable, {
      parts: [takeoutFactory.part({ id: 'index', isIndex: true, readStatus: TakeoutPartReadStatus.NotRead })],
    });

    await expect.element(page.getByTestId('part-index')).toBeInTheDocument();
    await expect
      .element(page.getByTestId('part-index').getByText('Not read yet', { exact: true }))
      .not.toBeInTheDocument();
  });
});
