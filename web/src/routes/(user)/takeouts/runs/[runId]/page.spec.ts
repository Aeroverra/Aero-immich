import en from '#i18n/en.json';
import { Route } from '#lib/route.ts';
import { takeoutFactory } from '#test/common/takeout-factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import type { MockRouter } from '#test/unit/mocks/router.ts';
import { TakeoutRunPartStatus, TakeoutRunStatus, type TakeoutRunDto } from '@immich/sdk';
import { modalManager } from '@immich/ui';
import { addMessages, init } from 'svelte-i18n';
import { afterEach, beforeAll, describe, expect, vi } from 'vitest';
import { page } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

const GiB = 2 ** 30;

type Context = { api: Mock['api']; router: MockRouter; render: Mock['render'] };

const renderRun = async ({ api, router, render }: Context, run: TakeoutRunDto) => {
  api.on({
    getTakeoutRun: () => ({ json: run }),
    getTakeoutRunFiles: () => ({ json: { items: [], total: 0, hasNextPage: false } }),
  });
  await router.goto(Route.viewTakeoutRun({ id: run.id }), { runId: run.id });
  await render(Page, load);
};

const button = (name: string | RegExp) =>
  page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
const stagingKept = () => page.getByTestId('takeout-staging-kept');

describe('Takeout run page', () => {
  beforeAll(async () => {
    addMessages('en', en);
    await init({ fallbackLocale: 'en', initialLocale: 'en' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('keeps the staged files of a failed run, with Resume and Discard', async ({ api, router, render, settle }) => {
    const run = takeoutFactory.run({
      status: TakeoutRunStatus.Failed,
      hasStaging: true,
      error: 'Not enough free space',
      readStats: { stagingBytes: 12 * GiB, stagingExpiresAt: '2026-10-05T10:00:00.000Z' },
    });
    const discarded = { ...run, status: TakeoutRunStatus.Cancelled, hasStaging: false };
    vi.spyOn(modalManager, 'showDialog').mockReturnValue(
      Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>,
    );
    api.on({ cancelTakeoutRun: () => ({ json: discarded }) });

    await renderRun({ api, router, render }, run);

    await expect.element(stagingKept()).toMatchTextContent('12 GiB staged, removed on Oct 5, 2026');
    await expect.element(button('Resume run')).toBeInTheDocument();

    await button('Discard staged files').click();
    await settle();

    expect(api.cancelTakeoutRun).toHaveBeenCalledWith({ params: { id: run.id } });
    expect(api.cancelTakeoutRun.calls).toHaveLength(1);
    await expect.element(stagingKept()).not.toBeInTheDocument();
    await expect.element(page.getByText('Cancelled', { exact: true })).toBeInTheDocument();
  });

  test('resumes a run from the staging card', async ({ api, router, render, settle }) => {
    const run = takeoutFactory.run({ status: TakeoutRunStatus.Cancelled, hasStaging: true });
    api.on({ resumeTakeoutRun: () => ({ json: { ...run, status: TakeoutRunStatus.Queued } }) });

    await renderRun({ api, router, render }, run);
    await button('Resume run').click();
    await settle();

    expect(api.resumeTakeoutRun).toHaveBeenCalledWith({ params: { id: run.id } });
    expect(api.resumeTakeoutRun.calls).toHaveLength(1);
    await expect.element(page.getByText('Queued', { exact: true })).toBeInTheDocument();
  });

  test('points a superseded run to the newer one and offers no Resume', async ({ api, router, render }) => {
    const run = takeoutFactory.run({ status: TakeoutRunStatus.Cancelled, supersededBy: 'newer-run' });

    await renderRun({ api, router, render }, run);

    await expect.element(page.getByText('Continued by a newer import', { exact: true })).toBeInTheDocument();
    await expect
      .element(page.getByRole('link', { name: 'Open', exact: true }))
      .toHaveAttribute('href', '/takeouts/runs/newer-run');
    await expect.element(button(/Resume run/)).not.toBeInTheDocument();
    await expect.element(button('Discard staged files')).not.toBeInTheDocument();
  });

  test('offers only Resume for a failed run without staged files', async ({ api, router, render }) => {
    await renderRun({ api, router, render }, takeoutFactory.run({ status: TakeoutRunStatus.Failed }));

    await expect.element(button('Resume run')).toBeInTheDocument();
    await expect.element(button('Discard staged files')).not.toBeInTheDocument();
  });

  test('folds the archive reads of a completed run', async ({ api, router, render }) => {
    const run = takeoutFactory.run({
      status: TakeoutRunStatus.Completed,
      readStats: {
        parts: [takeoutFactory.runPart({ fileName: 'takeout-x-001.tgz', status: TakeoutRunPartStatus.Read })],
      },
    });

    await renderRun({ api, router, render }, run);

    await expect.element(button('Archive reads')).toBeInTheDocument();
    await expect.element(page.getByText('takeout-x-001.tgz', { exact: true })).not.toBeInTheDocument();
    await button('Archive reads').click();
    await expect.element(page.getByText('takeout-x-001.tgz', { exact: true })).toBeInTheDocument();
    await expect.element(button(/Resume run/)).not.toBeInTheDocument();
  });

  test('shows the parts under the reading block while the run reads', async ({ api, router, render }) => {
    const run = takeoutFactory.run({
      status: TakeoutRunStatus.Reading,
      readStats: {
        parts: [takeoutFactory.runPart({ fileName: 'takeout-x-001.tgz', status: TakeoutRunPartStatus.Reading })],
      },
    });

    await renderRun({ api, router, render }, run);

    await expect.element(page.getByText('takeout-x-001.tgz', { exact: true })).toBeInTheDocument();
    await expect.element(button('Archive reads')).not.toBeInTheDocument();
  });

  test('shows a paused run with its badge, its parts under reading, and resumes it', async ({
    api,
    router,
    render,
    settle,
  }) => {
    const part = takeoutFactory.runPart({
      partId: 'p1',
      status: TakeoutRunPartStatus.Paused,
      position: GiB,
      size: 2 * GiB,
    });
    const run = takeoutFactory.run({
      status: TakeoutRunStatus.Paused,
      pausedFrom: TakeoutRunStatus.Reading,
      pausedAt: '2026-09-29T10:00:00.000Z',
      readStats: { parts: [part] },
    });
    api.on({
      resumeTakeoutRun: () => ({
        json: { ...run, status: TakeoutRunStatus.Reading, pausedFrom: null, pausedAt: null },
      }),
    });

    await renderRun({ api, router, render }, run);

    await expect.element(page.getByText('Paused', { exact: true }).first()).toBeInTheDocument();
    await expect.element(page.getByTestId('run-part-p1')).toBeInTheDocument();
    await expect.element(page.getByText('Archive reads', { exact: true })).not.toBeInTheDocument();

    await button('Resume run').click();
    await settle();

    expect(api.resumeTakeoutRun).toHaveBeenCalledWith({ params: { id: run.id } });
    expect(api.resumeTakeoutRun.calls).toHaveLength(1);
    await expect.element(button('Pause run')).toBeInTheDocument();
  });
});
