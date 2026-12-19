import en from '#i18n/en.json';
import TakeoutRunPartsTable from '#lib/components/takeouts/TakeoutRunPartsTable.svelte';
import { takeoutFactory } from '#test/common/takeout-factories.ts';
import { TakeoutRunPartStatus } from '@immich/sdk';
import { addMessages, init } from 'svelte-i18n';
import { beforeAll, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const MiB = 2 ** 20;
const GiB = 2 ** 30;

const row = (partId: string) => page.getByTestId(`run-part-${partId}`);
/** the column headings: plain th elements, whose ARIA role (columnheader or cell) depends on the browser */
const columnNames = () => [...document.querySelectorAll('thead th')].map((header) => header.textContent?.trim());
const hasColumn = (name: string) => columnNames().includes(name);
const stagedCell = () => row('p1').getByRole('cell').nth(columnNames().indexOf('Staged'));

describe('TakeoutRunPartsTable component', () => {
  beforeAll(async () => {
    addMessages('en', en);
    await init({ fallbackLocale: 'en', initialLocale: 'en' });
  });

  it('shows the state, bytes read and speed of each part', async () => {
    const read = takeoutFactory.runPart({
      partId: 'p1',
      status: TakeoutRunPartStatus.Read,
      size: GiB,
      bytesRead: GiB,
      passes: 1,
      staged: 12,
      stagedBytes: 300 * MiB,
      duplicates: 40,
      deferred: 2,
      startedAt: '2026-09-28T12:00:00.000Z',
      finishedAt: '2026-09-28T12:00:32.000Z',
    });
    const cached = takeoutFactory.runPart({ partId: 'p2', status: TakeoutRunPartStatus.Cached });

    await render(TakeoutRunPartsTable, { parts: [read, cached] });

    await expect.element(row('p1').getByText('Read', { exact: true })).toBeInTheDocument();
    expect(row('p1').getByText('1 GiB', { exact: true }).elements()).toHaveLength(2);
    await expect.element(row('p1').getByText('32 MiB/s', { exact: true })).toBeInTheDocument();
    await expect.element(stagedCell()).toMatchTextContent(/^12/);
    await expect.element(stagedCell().getByText('300 MiB', { exact: true })).toBeInTheDocument();
    await expect.element(row('p1').getByText('40', { exact: true })).toBeInTheDocument();
    await expect.element(row('p1').getByText('Read twice', { exact: true })).not.toBeInTheDocument();

    await expect.element(row('p2').getByText('Read earlier', { exact: true })).toBeInTheDocument();
  });

  it('flags a part that was read more than once', async () => {
    await render(TakeoutRunPartsTable, {
      parts: [
        takeoutFactory.runPart({ partId: 'twice', status: TakeoutRunPartStatus.Read, passes: 2 }),
        takeoutFactory.runPart({ partId: 'thrice', status: TakeoutRunPartStatus.Read, passes: 3 }),
      ],
    });

    await expect.element(row('twice').getByText('Read twice', { exact: true })).toBeInTheDocument();
    await expect.element(row('thrice').getByText('Read 3 times', { exact: true })).toBeInTheDocument();
  });

  it('shows the error of a part with its offset', async () => {
    await render(TakeoutRunPartsTable, {
      parts: [
        takeoutFactory.runPart({
          partId: 'bad',
          status: TakeoutRunPartStatus.Error,
          size: 5000,
          error: 'unexpected end of file',
          errorOffset: 1234,
        }),
      ],
    });

    await expect.element(row('bad').getByText('Error', { exact: true })).toBeInTheDocument();
    await expect.element(row('bad').getByText('unexpected end of file', { exact: true })).toBeInTheDocument();
    await expect.element(row('bad').getByText('Error at byte 1,234 of 5,000', { exact: true })).toBeInTheDocument();
  });

  it('shows the retry, fetch and entry error columns only when a part needs them', async () => {
    const { unmount } = await render(TakeoutRunPartsTable, {
      parts: [takeoutFactory.runPart({ status: TakeoutRunPartStatus.Read })],
    });
    await expect.poll(() => hasColumn('Staged')).toBe(true);
    expect(hasColumn('Retries')).toBe(false);
    expect(hasColumn('Read again')).toBe(false);
    expect(hasColumn('Unreadable files')).toBe(false);
    await unmount();

    await render(TakeoutRunPartsTable, {
      parts: [
        takeoutFactory.runPart({
          status: TakeoutRunPartStatus.Read,
          transportRetries: 3,
          fetchBytesRead: 5 * MiB,
          entryErrors: 1,
        }),
      ],
    });
    await expect.poll(() => hasColumn('Retries')).toBe(true);
    expect(hasColumn('Read again')).toBe(true);
    expect(hasColumn('Unreadable files')).toBe(true);
    await expect.element(page.getByText('5 MiB', { exact: true })).toBeInTheDocument();
  });

  it('shows a paused part with its progress, and leaves the paused time out of its speed', async () => {
    const paused = takeoutFactory.runPart({
      partId: 'p1',
      status: TakeoutRunPartStatus.Paused,
      size: 2 * GiB,
      position: GiB,
      bytesRead: 640 * MiB,
      // 30 s paused earlier, then 10 s read until the run was paused at 12:01:00
      startedAt: '2026-09-29T12:00:20.000Z',
      pausedMs: 30_000,
    });
    const done = takeoutFactory.runPart({
      partId: 'p2',
      status: TakeoutRunPartStatus.Read,
      size: GiB,
      bytesRead: GiB,
      startedAt: '2026-09-29T11:00:00.000Z',
      finishedAt: '2026-09-29T11:01:04.000Z',
      pausedMs: 32_000,
    });

    await render(TakeoutRunPartsTable, { parts: [paused, done], pausedAt: '2026-09-29T12:01:00.000Z' });

    await expect.element(row('p1').getByText('Paused', { exact: true })).toBeInTheDocument();
    await expect.element(row('p1').getByRole('progressbar')).toBeInTheDocument();
    await expect.element(row('p1').getByText('64 MiB/s', { exact: true })).toBeInTheDocument();
    await expect.element(row('p2').getByText('32 MiB/s', { exact: true })).toBeInTheDocument();
  });
});
