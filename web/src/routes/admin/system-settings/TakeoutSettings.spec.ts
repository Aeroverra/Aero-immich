import en from '#i18n/en.json';
import { Route } from '#lib/route.ts';
import { test } from '#test/unit/fixtures.ts';
import { addMessages, init } from 'svelte-i18n';
import { beforeAll, describe, expect } from 'vitest';
import { page } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

const spinbutton = (name: string) => page.getByRole('spinbutton', { name, exact: true });

describe('takeout settings', () => {
  beforeAll(async () => {
    addMessages('en', en);
    await init({ fallbackLocale: 'en', initialLocale: 'en' });
  });

  test('edits the three read settings and saves them as the takeout section', async ({
    data,
    router,
    render,
    settle,
    api,
    app,
  }) => {
    data.adminConfig.takeout = { readers: 3, throttleMBps: null, readaheadDepth: 4 };
    await router.goto(Route.systemSettings());
    await render(Page, load);
    await app.admin.settings.open('Google Takeout Import Settings');

    const readers = spinbutton('Parts read in parallel');
    const limit = spinbutton('Read limit (MB/s)');
    const readahead = spinbutton('Readahead');
    await expect.element(readers).toHaveValue(3);
    await expect.element(limit).toHaveValue(null);
    await expect.element(readahead).toHaveValue(4);

    await readers.fill('1');
    await limit.fill('40');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await settle();

    expect(api.updateAdminConfig).toHaveBeenCalledWith({
      body: expect.objectContaining({ takeout: { readers: 1, throttleMBps: 40, readaheadDepth: 4 } }),
    });
  });
});
