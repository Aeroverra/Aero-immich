import en from '#i18n/en.json';
import TakeoutRunProgress from '#lib/components/takeouts/TakeoutRunProgress.svelte';
import { takeoutFactory } from '#test/common/takeout-factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { TakeoutRunPartStatus, TakeoutRunStatus } from '@immich/sdk';
import { addMessages, init } from 'svelte-i18n';
import { beforeAll, describe, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const GiB = 2 ** 30;

const phaseList = () => page.getByRole('list', { name: 'Status', exact: true });
const phaseNames = () =>
  phaseList()
    .getByRole('listitem')
    .elements()
    .map((item) => item.textContent?.trim());
const phase = (name: string) => phaseList().getByText(name, { exact: true });
const region = (name: string) => page.getByRole('region', { name, exact: true });
const button = (name: string) => page.getByRole('button', { name, exact: true });

describe('TakeoutRunProgress component', () => {
  beforeAll(async () => {
    addMessages('en', en);
    await init({ fallbackLocale: 'en', initialLocale: 'en' });
  });

  test('steps through reading, planning, creating assets and finishing', async () => {
    await render(TakeoutRunProgress, { run: takeoutFactory.run({ status: TakeoutRunStatus.Planning }) });

    await expect.poll(phaseNames).toEqual(['Reading', 'Planning', 'Creating assets', 'Finishing']);
    await expect.element(phase('Planning')).toHaveAttribute('aria-current', 'step');
    await expect.element(page.getByText('Scanning', { exact: true })).not.toBeInTheDocument();
  });

  test('adds the fetching step and its bar when the run fetches files', async () => {
    await render(TakeoutRunProgress, {
      run: takeoutFactory.run({
        status: TakeoutRunStatus.Fetching,
        readStats: { fetchFiles: 1, fetchBytesRead: GiB, fetchBytesTotal: 2 * GiB, etaSeconds: 90 },
      }),
    });

    await expect.poll(phaseNames).toEqual(['Reading', 'Planning', 'Fetching', 'Creating assets', 'Finishing']);
    await expect.element(region('Fetching').getByText(/1 GiB \/ 2 GiB/)).toMatchTextContent('1m 30s');
  });

  test('shows what the reading found so far, with the server ETA and the parts', async () => {
    const part = takeoutFactory.runPart({
      partId: 'p1',
      fileName: 'takeout-20260101T000000Z-003.tgz',
      status: TakeoutRunPartStatus.Reading,
      position: GiB,
      size: 2 * GiB,
    });
    await render(TakeoutRunProgress, {
      run: takeoutFactory.run({
        status: TakeoutRunStatus.Reading,
        archiveBytesRead: 3 * GiB,
        archiveBytesTotal: 12 * GiB,
        readStats: {
          filesFound: 12_345,
          serverDuplicatesSkipped: 10_000,
          localDuplicatesSkipped: 20,
          stagedFiles: 2000,
          stagedBytes: 3 * GiB,
          deferredFiles: 4,
          etaSeconds: 3725,
          parts: [part],
        },
      }),
    });

    const reading = region('Reading');
    await expect.element(reading.getByText(/3 GiB \/ 12 GiB/)).toMatchTextContent('1h 2m');
    const tiles = page.getByTestId('read-tiles');
    const tile = (label: string) =>
      page.elementLocator(tiles.getByText(label, { exact: true }).element().closest('dl > div')!);
    await expect.element(tile('Files found')).toMatchTextContent('12,345');
    await expect.element(tile('Already on the server')).toMatchTextContent('10,000');
    await expect.element(tile('Same file seen earlier')).toMatchTextContent('20');
    await expect.element(tile('Staged')).toMatchTextContent('2,000');
    await expect.element(tile('Staged')).toMatchTextContent('3 GiB');
    await expect.element(tile('Checked later')).toMatchTextContent('4');
    await expect.element(reading.getByText('takeout-20260101T000000Z-003.tgz', { exact: true })).toBeInTheDocument();
    await expect.element(page.getByText('Scans wait while two imports run.', { exact: true })).not.toBeInTheDocument();
  });

  test('leaves the parts table out when asked', async () => {
    await render(TakeoutRunProgress, {
      run: takeoutFactory.run({
        status: TakeoutRunStatus.Reading,
        readStats: { parts: [takeoutFactory.runPart({ fileName: 'takeout-x-001.tgz' })] },
      }),
      showParts: false,
    });

    await expect.element(region('Reading')).toBeInTheDocument();
    await expect.element(page.getByText('takeout-x-001.tgz', { exact: true })).not.toBeInTheDocument();
  });

  test('measures asset creation in media bytes and files', async () => {
    await render(TakeoutRunProgress, {
      run: takeoutFactory.run({
        status: TakeoutRunStatus.Importing,
        bytesDone: GiB,
        bytesTotal: 4 * GiB,
        counters: { result: { uploaded: 25, toUpload: 100 } },
      }),
    });

    const creating = region('Creating assets');
    await expect.element(creating.getByText(/1 GiB \/ 4 GiB/)).toBeInTheDocument();
    await expect.element(creating.getByText('25 of 100 files', { exact: true })).toBeInTheDocument();
    await expect.element(phase('Creating assets')).toHaveAttribute('aria-current', 'step');
  });

  test('notes that finishing copies files when staging is on another disk', async () => {
    await render(TakeoutRunProgress, {
      run: takeoutFactory.run({ status: TakeoutRunStatus.Importing, readStats: { crossDevice: true } }),
    });

    await expect
      .element(page.getByText('Staging is on another disk, finishing copies files.', { exact: true }))
      .toBeInTheDocument();
  });

  for (const { status, shown } of [
    { status: TakeoutRunStatus.Reading, shown: true },
    { status: TakeoutRunStatus.Queued, shown: true },
    { status: TakeoutRunStatus.Cancelling, shown: false },
    { status: TakeoutRunStatus.Completed, shown: false },
    { status: TakeoutRunStatus.Failed, shown: false },
  ]) {
    test(`offers Cancel for a ${status} run: ${shown}`, async () => {
      await render(TakeoutRunProgress, { run: takeoutFactory.run({ status }) });

      await expect.element(phaseList()).toBeInTheDocument();
      if (shown) {
        await expect.element(button('Cancel run')).toBeInTheDocument();
      } else {
        await expect.element(button('Cancel run')).not.toBeInTheDocument();
      }
    });
  }

  describe('pause and resume', () => {
    test('pauses a running run and hands the paused run back', async ({ api, settle }) => {
      const run = takeoutFactory.run({ status: TakeoutRunStatus.Reading });
      const paused = {
        ...run,
        status: TakeoutRunStatus.Paused,
        pausedFrom: TakeoutRunStatus.Reading,
        pausedAt: '2026-09-29T10:00:00.000Z',
      };
      api.on({ pauseTakeoutRun: () => ({ json: paused }) });
      const onUpdated = vi.fn();
      await render(TakeoutRunProgress, { run, onUpdated });

      await expect.element(button('Resume run')).not.toBeInTheDocument();
      await button('Pause run').click();
      await settle();

      expect(api.pauseTakeoutRun).toHaveBeenCalledWith({ params: { id: run.id } });
      expect(api.pauseTakeoutRun.calls).toHaveLength(1);
      await vi.waitFor(() => expect(onUpdated).toHaveBeenCalledExactlyOnceWith(paused));
    });

    test('shows a paused run in its phase, without an ETA, with Resume and Cancel', async ({ api, settle }) => {
      const run = takeoutFactory.run({
        status: TakeoutRunStatus.Paused,
        pausedFrom: TakeoutRunStatus.Reading,
        pausedAt: '2026-09-29T10:00:00.000Z',
        archiveBytesRead: 3 * GiB,
        archiveBytesTotal: 12 * GiB,
        readStats: { etaSeconds: 3725 },
      });
      const resumed = { ...run, status: TakeoutRunStatus.Reading, pausedFrom: null, pausedAt: null };
      api.on({ resumeTakeoutRun: () => ({ json: resumed }) });
      const onUpdated = vi.fn();
      await render(TakeoutRunProgress, { run, onUpdated });

      await expect.element(phase('Reading')).toHaveAttribute('aria-current', 'step');
      await expect.element(region('Reading').getByText(/3 GiB \/ 12 GiB/)).not.toMatchTextContent('1h 2m');
      await expect.element(page.getByTestId('takeout-run-paused')).toMatchTextContent('Paused since');
      await expect.element(button('Pause run')).not.toBeInTheDocument();
      await expect.element(button('Cancel run')).toBeEnabled();

      await button('Resume run').click();
      await settle();

      expect(api.resumeTakeoutRun).toHaveBeenCalledWith({ params: { id: run.id } });
      expect(api.resumeTakeoutRun.calls).toHaveLength(1);
      await vi.waitFor(() => expect(onUpdated).toHaveBeenCalledExactlyOnceWith(resumed));
    });

    test('offers neither Pause nor Resume while the run is cancelling', async () => {
      await render(TakeoutRunProgress, { run: takeoutFactory.run({ status: TakeoutRunStatus.Cancelling }) });

      await expect.element(phaseList()).toBeInTheDocument();
      await expect.element(button('Pause run')).not.toBeInTheDocument();
      await expect.element(button('Resume run')).not.toBeInTheDocument();
    });
  });
});
