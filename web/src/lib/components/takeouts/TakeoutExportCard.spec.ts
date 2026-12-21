import en from '#i18n/en.json';
import TakeoutExportCard from '#lib/components/takeouts/TakeoutExportCard.svelte';
import { takeoutFactory } from '#test/common/takeout-factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { TakeoutCompleteness, TakeoutRunStatus } from '@immich/sdk';
import { addMessages, init } from 'svelte-i18n';
import { beforeAll, describe, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const GiB = 2 ** 30;

const activeRun = () => page.getByTestId('export-card-run');
const importStatus = () => page.getByTestId('export-card-import-status');
const button = (name: string) => page.getByRole('button', { name, exact: true });

describe('TakeoutExportCard component', () => {
  beforeAll(async () => {
    addMessages('en', en);
    await init({ fallbackLocale: 'en', initialLocale: 'en' });
  });

  test('says the parts are being checked until the analysis ran', async () => {
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ completeness: TakeoutCompleteness.Unknown }) });

    await expect.element(page.getByText('Checking parts', { exact: true })).toBeInTheDocument();
    await expect.element(page.getByText('Scanning', { exact: true })).not.toBeInTheDocument();
    await expect.element(activeRun()).not.toBeInTheDocument();
  });

  test('counts the parts against the expected parts, not the files the index lists', async () => {
    // family export: 15 parts, an index listing 89928 files; the card said "16 of 89928 parts"
    await render(TakeoutExportCard, {
      exp: takeoutFactory.export({ partCount: 15, expectedPartCount: 15, indexFileCount: 89_928 }),
    });

    await expect.element(page.getByText('15 of 15 parts', { exact: true })).toBeInTheDocument();
  });

  test('offers Run import for a complete export without an active run', async () => {
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ completeness: TakeoutCompleteness.Complete }) });

    await expect.element(page.getByText('Archive complete', { exact: true })).toBeInTheDocument();
    await expect.element(button('Run import')).toBeEnabled();
  });

  test('shows the reading phase of an active run with its archive bar', async () => {
    const lastRun = takeoutFactory.run({
      status: TakeoutRunStatus.Reading,
      archiveBytesRead: 2 * GiB,
      archiveBytesTotal: 8 * GiB,
    });
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ lastRun }) });

    await expect.element(activeRun().getByText('Reading', { exact: true })).toBeInTheDocument();
    await expect.element(activeRun().getByText('2 GiB / 8 GiB', { exact: true })).toBeInTheDocument();
    await expect.element(button('Run import')).toBeDisabled();
  });

  test('shows asset creation in media bytes', async () => {
    const lastRun = takeoutFactory.run({
      status: TakeoutRunStatus.Importing,
      bytesDone: GiB,
      bytesTotal: 3 * GiB,
    });
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ lastRun }) });

    await expect.element(activeRun().getByText('Creating assets', { exact: true })).toBeInTheDocument();
    await expect.element(activeRun().getByText('1 GiB / 3 GiB', { exact: true })).toBeInTheDocument();
  });

  test('shows only the status of phases without a byte bar', async () => {
    const lastRun = takeoutFactory.run({ status: TakeoutRunStatus.Planning });
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ lastRun }) });

    await expect.element(activeRun().getByText('Planning', { exact: true })).toBeInTheDocument();
    await expect.element(activeRun().getByText(/\//)).not.toBeInTheDocument();
  });

  test('keeps the archive state apart from the import state (family: Complete read as imported)', async () => {
    await render(TakeoutExportCard, {
      exp: takeoutFactory.export({ completeness: TakeoutCompleteness.Complete, lastRun: null }),
    });

    await expect.element(page.getByText('Archive complete', { exact: true })).toBeInTheDocument();
    await expect.element(importStatus()).toMatchTextContent('Not imported yet');
  });

  test('says when the export was imported, and that a last import failed', async () => {
    const done = takeoutFactory.run({
      status: TakeoutRunStatus.Completed,
      finishedAt: '2026-09-29T22:07:25.000Z',
    });
    const { unmount } = await render(TakeoutExportCard, { exp: takeoutFactory.export({ lastRun: done }) });
    await expect.element(importStatus()).toMatchTextContent(/^Imported Sep \d+, 2026$/);
    await unmount();

    const failed = takeoutFactory.run({ status: TakeoutRunStatus.Failed });
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ lastRun: failed }) });
    await expect.element(importStatus()).toMatchTextContent('Last import failed');
  });

  test('shows no import state while a run is active', async () => {
    const lastRun = takeoutFactory.run({ status: TakeoutRunStatus.Importing });
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ lastRun }) });

    await expect.element(activeRun()).toBeInTheDocument();
    await expect.element(importStatus()).not.toBeInTheDocument();
  });

  test('shows nothing about a finished run', async () => {
    const lastRun = takeoutFactory.run({ status: TakeoutRunStatus.Completed });
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ lastRun }) });

    await expect.element(importStatus()).toBeInTheDocument();
    await expect.element(activeRun()).not.toBeInTheDocument();
  });

  test('pauses the active run from the card', async ({ api, settle }) => {
    const lastRun = takeoutFactory.run({
      status: TakeoutRunStatus.Importing,
      bytesDone: GiB,
      bytesTotal: 3 * GiB,
    });
    const paused = { ...lastRun, status: TakeoutRunStatus.Paused, pausedFrom: TakeoutRunStatus.Importing };
    api.on({ pauseTakeoutRun: () => ({ json: paused }) });
    const onRunChanged = vi.fn();
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ lastRun }), onRunChanged });

    await button('Pause run').click();
    await settle();

    expect(api.pauseTakeoutRun).toHaveBeenCalledWith({ params: { id: lastRun.id } });
    expect(api.pauseTakeoutRun.calls).toHaveLength(1);
    await vi.waitFor(() => expect(onRunChanged).toHaveBeenCalledExactlyOnceWith(paused));
  });

  test('shows a paused run in the phase it was paused in, with Resume, and no new run', async ({ api, settle }) => {
    const lastRun = takeoutFactory.run({
      status: TakeoutRunStatus.Paused,
      pausedFrom: TakeoutRunStatus.Reading,
      pausedAt: '2026-09-29T10:00:00.000Z',
      archiveBytesRead: 2 * GiB,
      archiveBytesTotal: 8 * GiB,
    });
    api.on({ resumeTakeoutRun: () => ({ json: { ...lastRun, status: TakeoutRunStatus.Reading } }) });
    await render(TakeoutExportCard, { exp: takeoutFactory.export({ lastRun }) });

    await expect.element(activeRun().getByText('Paused: Reading', { exact: true })).toBeInTheDocument();
    await expect.element(activeRun().getByText('2 GiB / 8 GiB', { exact: true })).toBeInTheDocument();
    await expect.element(button('Run import')).toBeDisabled();
    await button('Resume run').click();
    await settle();

    expect(api.resumeTakeoutRun).toHaveBeenCalledWith({ params: { id: lastRun.id } });
    expect(api.resumeTakeoutRun.calls).toHaveLength(1);
  });
});
