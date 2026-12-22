import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';

test.describe('detail panel tags', () => {
  test.beforeEach(({ data }) => {
    data.setPreferences(factory.preferences({ tags: { enabled: true, sidebarWeb: false } }));
  });

  test('tagging with an existing tag shows it in the panel', async ({ page, data, api, app }) => {
    const travel = factory.tag({ name: 'Travel' });
    const asset = factory.asset();
    data.addTags(travel).addAssets(asset);
    await page.goto(Route.viewAsset({ id: asset.id }));
    await app.viewer.waitForAsset(asset);
    await app.viewer.openDetailPanel();

    await app.viewer.addTagButton.click();
    await app.viewer.tagPicker.pick('Travel');
    await app.viewer.tagPicker.toggleButton.click();

    await expect(app.viewer.tag('Travel')).toBeVisible();
    expect(api.upsertTags).not.toHaveBeenCalled();
    expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds: [asset.id], tagIds: [travel.id] } });
  });

  test('tagging with a new tag creates it and shows it in the panel', async ({ page, data, api, app }) => {
    const asset = factory.asset();
    data.addAssets(asset);
    await page.goto(Route.viewAsset({ id: asset.id }));
    await app.viewer.waitForAsset(asset);
    await app.viewer.openDetailPanel();

    await app.viewer.addTagButton.click();
    await app.viewer.tagPicker.pick('Japan');
    await app.viewer.tagPicker.toggleButton.click();

    await expect(app.viewer.tag('Japan')).toBeVisible();
    expect(api.upsertTags).toHaveBeenCalledWith({ body: { tags: ['Japan'] } });
    const [japan] = data.tagList();
    expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds: [asset.id], tagIds: [japan.id] } });
  });

  test('removing a tag drops it from the panel', async ({ page, data, api, app }) => {
    const travel = factory.tag({ name: 'Travel' });
    const asset = factory.asset({ tags: [travel] });
    data.addTags(travel).addAssets(asset);
    await page.goto(Route.viewAsset({ id: asset.id }));
    await app.viewer.waitForAsset(asset);
    await app.viewer.openDetailPanel();
    await expect(app.viewer.tag('Travel')).toBeVisible();

    await app.viewer.removeTagButton.click();

    await expect(app.viewer.tag('Travel')).not.toBeVisible();
    expect(api.bulkUntagAssets).toHaveBeenCalledWith({ body: { assetIds: [asset.id], tagIds: [travel.id] } });
  });

  test('the tag shortcut opens the picker in the detail panel, which stays open on the next asset', async ({
    page,
    data,
    api,
    app,
  }) => {
    const travel = factory.tag({ name: 'Travel' });
    data.addTags(travel);
    const assets = data.addTimeline({ years: 1 });
    const [first, second] = [assets[40], assets[41]];
    await page.goto(Route.viewAsset({ id: first.id }));
    await app.viewer.waitForAsset(first);

    await page.keyboard.press('t');

    await expect(app.viewer.detailPanel).toBeVisible();
    await expect(app.viewer.tagPicker.search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(app.viewer.tagPicker.search).not.toBeFocused();

    await page.keyboard.press('ArrowRight');
    await app.viewer.waitForAsset(second);
    await expect(app.viewer.tagPicker.search).toBeVisible();
    await app.viewer.tagPicker.pick('Travel');
    await app.viewer.tagPicker.toggleButton.click();

    await expect(app.viewer.tag('Travel')).toBeVisible();
    expect(api.bulkTagAssets).toHaveBeenCalledWith({ body: { assetIds: [second.id], tagIds: [travel.id] } });
  });

  test('editing shows only the picker, with the tags of the asset checked', async ({ page, data, app }) => {
    const travel = factory.tag({ name: 'Travel' });
    const asset = factory.asset({ tags: [travel] });
    data.addTags(travel).addAssets(asset);
    await page.goto(Route.viewAsset({ id: asset.id }));
    await app.viewer.waitForAsset(asset);
    await app.viewer.openDetailPanel();
    await expect(app.viewer.tag('Travel')).toBeVisible();

    await app.viewer.tagPicker.toggleButton.click();

    await expect(app.viewer.tagPicker.search).toBeVisible();
    await expect(page.getByTestId('detail-panel-tags')).toHaveCount(0);
    await expect(page.getByTestId('detail-panel-tags-section').getByLabel('Travel', { exact: true })).toBeChecked();

    await app.viewer.tagPicker.toggleButton.click();

    await expect(app.viewer.tag('Travel')).toBeVisible();
    await expect(app.viewer.tagPicker.search).toHaveCount(0);
  });

  for (const { color, text } of [
    { color: '#ffeb3b', text: 'rgb(0, 0, 0)' },
    { color: '#1a237e', text: 'rgb(255, 255, 255)' },
  ]) {
    test(`a tag in ${color} wears its color with readable text`, async ({ page, data, app }) => {
      const travel = factory.tag({ name: 'Travel', color });
      const asset = factory.asset({ tags: [travel] });
      data.addTags(travel).addAssets(asset);
      await page.goto(Route.viewAsset({ id: asset.id }));
      await app.viewer.waitForAsset(asset);
      await app.viewer.openDetailPanel();

      await expect(app.viewer.tag('Travel')).toHaveCSS('color', text);
      await expect(app.viewer.removeTagButton).toHaveCSS('color', text);
    });
  }
});
