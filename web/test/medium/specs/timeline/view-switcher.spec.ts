import { Route } from '#lib/route.ts';
import type { MockData } from '#test/common/data.ts';
import type { MockApi } from '#test/common/dispatcher.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';
import type { Page } from '@playwright/test';

const query = encodeURIComponent(JSON.stringify({ originalFileName: 'test' }));

/** a server with custom views and one view, none active */
const setup = (data: MockData, api: MockApi) => {
  data.serverFeatures.customViews = true;
  api.on({
    getCustomViews: () => ({ json: [factory.customView({ name: 'Family' })] }),
    getActiveCustomView: () => ({ json: { viewId: null, view: null, expiresAt: null } }),
  });
};

const switcher = (page: Page) => page.getByTestId('view-switcher');

test.describe('view switcher', () => {
  test('is in the navigation bar of every page, not only the timeline', async ({ page, data, api }) => {
    setup(data, api);

    await page.goto(Route.photos());
    await expect(switcher(page)).toHaveCount(1);

    await page.goto(Route.explore());
    await expect(switcher(page)).toHaveCount(1);
  });

  test('is on the album, person and search pages', async ({ page, data, api }) => {
    setup(data, api);
    const asset = factory.asset();
    const album = factory.album();
    const person = factory.person({ name: 'Alice' });
    data.addAssets(asset).addAlbums(album).addToAlbum(album.id, [asset]).addPeople(person);

    await page.goto(Route.viewAlbum({ id: album.id }));
    await expect(switcher(page)).toHaveCount(1);

    await page.goto(Route.viewPerson(person));
    await expect(switcher(page)).toHaveCount(1);

    await page.goto(`/search?query=${query}`);
    await expect(switcher(page)).toHaveCount(1);
  });

  test('is hidden on a server without custom views', async ({ page }) => {
    await page.goto(Route.explore());
    await expect(page.getByRole('button', { name: 'private_mode_enable' })).toBeVisible();
    await expect(switcher(page)).toHaveCount(0);
  });
});
