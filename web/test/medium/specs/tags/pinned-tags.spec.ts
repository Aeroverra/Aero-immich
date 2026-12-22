import { Route } from '#lib/route.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';
import { AssetVisibility } from '@immich/sdk';
import type { Page } from '@playwright/test';

const setup = async (page: Page, data: MockData, route: string, visibility = AssetVisibility.Timeline) => {
  data.setPreferences(factory.preferences({ tags: { enabled: true, sidebarWeb: false } }));
  const travel = factory.tag({ name: 'Travel' });
  data.addTags(travel);
  const asset = factory.asset({ visibility });
  data.addAssets(asset);
  await page.goto(route);
  await page.evaluate((id) => localStorage.setItem('tag-picker-pinned', JSON.stringify([id])), travel.id);
  await page.reload();
  return { travel, asset };
};

const pinnedTag = (page: Page, value: string) =>
  page.getByTestId('pinned-tag').filter({ has: page.getByTitle(value, { exact: true }) });

for (const { name, viewport } of [
  { name: 'desktop', viewport: { width: 1280, height: 720 } },
  { name: 'mobile', viewport: { width: 390, height: 844 } },
]) {
  test(`tags the selection with a pinned tag from the selection bar on ${name}`, async ({ page, data, api, app }) => {
    await page.setViewportSize(viewport);
    try {
      const { travel, asset } = await setup(page, data, Route.photos());
      await app.timeline.select(asset);

      const chip = pinnedTag(page, travel.value);
      await expect(chip).toHaveAttribute('data-coverage', 'none');
      await chip.getByTitle(travel.value, { exact: true }).click();
      await expect(chip).toHaveAttribute('data-change', 'add');
      await page.getByTestId('pinned-tags-save').click();

      await expect(app.toast('tagged_assets')).toBeVisible();
      expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds: [asset.id], tagIds: [travel.id] } });
      await expect(page.getByTestId('pinned-tags-bar')).toBeHidden();
      await expect(app.timeline.selected).toHaveCount(0);
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });
}

test('offers no pinned tags where the selection cannot be tagged', async ({ page, data, app }) => {
  const { asset } = await setup(page, data, Route.archive(), AssetVisibility.Archive);
  await app.timeline.select(asset);

  await expect(app.timeline.selectionBar.closeButton).toBeVisible();
  await expect(page.getByTestId('pinned-tags-bar')).toHaveCount(0);
});
