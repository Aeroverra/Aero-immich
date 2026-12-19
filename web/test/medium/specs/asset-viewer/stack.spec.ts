import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';
import { StackSource } from '@immich/sdk';

test.describe('stack', () => {
  test('stack strip lists the stack and the detail panel follows the selected asset', async ({ page, data, app }) => {
    const primary = factory.asset({ tags: [factory.tag({ name: '1', value: 'test/1' })] });
    const second = factory.asset({ tags: [factory.tag({ name: '2', value: 'test/2' })] });
    data
      .addStacks(factory.stack({ assets: [primary, second] }))
      .setPreferences(factory.preferences({ tags: { enabled: true, sidebarWeb: false } }));
    await page.goto(Route.viewAsset({ id: primary.id }));
    await app.viewer.waitForAsset(primary);

    await expect(app.viewer.stack).toBeVisible();
    await expect(app.viewer.stackAssets).toHaveCount(2);

    await app.viewer.openDetailPanel();
    await expect(app.viewer.tags.first()).toHaveAttribute('title', 'test/1');

    await app.viewer.stackThumbnail(second).click();
    await expect(app.viewer.tags.first()).toHaveAttribute('title', 'test/2');
  });

  test('stack strip is hidden during a slideshow', async ({ page, data, app }) => {
    const [primary, second] = [factory.asset(), factory.asset()];
    data.addStacks(factory.stack({ assets: [primary, second] }));
    await page.goto(Route.viewAsset({ id: primary.id }));
    await app.viewer.waitForAsset(primary);
    await expect(app.viewer.stack).toBeVisible();

    await app.viewer.openSlideshow();

    await expect(app.viewer.exitSlideshowButton).toBeVisible();
    await expect(app.viewer.stack).not.toBeVisible();
  });

  test('stacking selected assets from the timeline', async ({ page, data, api, app }) => {
    const [first, second] = [factory.asset(), factory.asset()];
    data.addAssets([first, second]);
    await page.goto(Route.photos());
    await app.timeline.select(first);
    await app.timeline.select(second);

    await app.timeline.selectionBar.stack();

    expect(api.createStack).toHaveBeenCalledWith({ body: { assetIds: [first.id, second.id] } });
    await expect(app.toast('stacked_assets_count')).toBeVisible();
    await expect(app.timeline.selected).toHaveCount(0);
  });

  test('unstacking selected assets from the timeline', async ({ page, data, api, app }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset()] });
    data.addStacks(stack);
    await page.goto(Route.photos());
    await app.timeline.select(stack.assets[0]);

    await app.timeline.selectionBar.unstack();

    expect(api.deleteStacks).toHaveBeenCalledWith({ body: { ids: [stack.id] } });
    await expect(app.toast('unstacked_assets_count')).toBeVisible();
    await expect(app.timeline.selected).toHaveCount(0);
  });

  test('unstacking from the viewer closes it', async ({ page, data, api, app }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset()] });
    data.addStacks(stack);
    await page.goto(Route.viewAsset({ id: stack.assets[0].id }));
    await app.viewer.waitForAsset(stack.assets[0]);

    await app.viewer.unstack();

    expect(api.deleteStacks).toHaveBeenCalledWith({ body: { ids: [stack.id] } });
    await expect(app.toast('unstacked_assets_count')).toBeVisible();
    await expect(app.viewer.root).not.toBeVisible();
  });

  test('removing an asset from the stack drops it from the strip', async ({ page, data, api, app }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset(), factory.asset()] });
    data.addStacks(stack);
    const removed = stack.assets[1];
    await page.goto(Route.viewAsset({ id: removed.id }));
    await app.viewer.waitForAsset(removed);

    await app.viewer.removeFromStack();

    expect(api.removeAssetFromStack).toHaveBeenCalledWith({ params: { id: stack.id, assetId: removed.id } });
    await expect(app.toast('removed_from_stack')).toBeVisible();
    await expect(app.viewer.stackAssets).toHaveCount(2);
    await expect(app.viewer.stackThumbnail(removed)).toHaveCount(0);
  });

  test('an asset removed from a stack has no stack icon back on the timeline', async ({ page, data, api, app }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset(), factory.asset()] });
    data.addStacks(stack);
    const [primary, removed] = stack.assets;
    await page.goto(Route.photos());
    await app.timeline.thumbnail(primary).click();
    await app.viewer.waitForAsset(primary);
    await app.viewer.stackThumbnail(removed).click();
    await app.viewer.waitForAsset(removed);

    await app.viewer.removeFromStack();
    expect(api.removeAssetFromStack).toHaveBeenCalledWith({ params: { id: stack.id, assetId: removed.id } });
    await app.viewer.backButton.click();

    await expect(app.viewer.root).not.toBeVisible();
    await expect(app.timeline.thumbnail(removed)).toBeVisible();
    await expect(app.timeline.stackIcon(removed)).toHaveCount(0);
    await expect(app.timeline.stackIcon(primary)).toHaveText('2');
  });

  test('keeping one asset of a stack leaves it alone on the timeline', async ({ page, data, api, app }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset(), factory.asset()] });
    data.addStacks(stack);
    const [primary, kept, other] = stack.assets;
    await page.goto(Route.photos());
    await app.timeline.thumbnail(primary).click();
    await app.viewer.waitForAsset(primary);
    await app.viewer.stackThumbnail(kept).click();
    await app.viewer.waitForAsset(kept);

    await app.viewer.keepThisDeleteOthers();

    await expect(app.viewer.root).not.toBeVisible();
    expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [primary.id, other.id] } });
    expect(api.deleteStacks).toHaveBeenCalledWith({ body: { ids: [stack.id] } });
    await expect(app.timeline.thumbnail(kept)).toBeVisible();
    await expect(app.timeline.stackIcon(kept)).toHaveCount(0);
    await expect(app.timeline.thumbnail(primary)).toHaveCount(0);
    await expect(app.timeline.thumbnail(other)).toHaveCount(0);
  });

  test('setting the primary asset of a stack', async ({ page, data, api, app }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset()] });
    data.addStacks(stack);
    const second = stack.assets[1];
    await page.goto(Route.viewAsset({ id: second.id }));
    await app.viewer.waitForAsset(second);

    await app.viewer.setStackPrimary();

    expect(api.updateStack).toHaveBeenCalledWith({ params: { id: stack.id }, body: { primaryAssetId: second.id } });
    await app.viewer.moreButton.click();
    await expect(page.getByRole('menuitem', { name: 'set_stack_primary_asset', exact: true })).toHaveCount(0);
  });

  test('keep this, delete others trashes the rest and closes the viewer', async ({ page, data, api, app }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset(), factory.asset()] });
    data.addStacks(stack);
    const [primary, kept, other] = stack.assets;
    await page.goto(Route.viewAsset({ id: kept.id }));
    await app.viewer.waitForAsset(kept);

    await app.viewer.keepThisDeleteOthers();

    await expect(app.toast('kept_this_deleted_others')).toBeVisible();
    expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [primary.id, other.id] } });
    expect(api.deleteStacks).toHaveBeenCalledWith({ body: { ids: [stack.id] } });
    await expect(app.viewer.root).not.toBeVisible();
  });

  test('an automatic stack is shown photo by photo while automatic stacks are not grouped', async ({
    page,
    data,
    api,
    app,
  }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset()], source: StackSource.Auto });
    data.addStacks(stack).setPreferences(factory.preferences({ stacks: { groupAuto: false } }));
    await page.goto(Route.viewAsset({ id: stack.assets[0].id }));
    await app.viewer.waitForAsset(stack.assets[0]);

    await expect(app.viewer.stack).toHaveCount(0);
    expect(api.getStack).not.toHaveBeenCalled();
  });

  test('a manual stack stays a stack while automatic stacks are not grouped', async ({ page, data, app }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset()], source: StackSource.Manual });
    data.addStacks(stack).setPreferences(factory.preferences({ stacks: { groupAuto: false } }));
    await page.goto(Route.viewAsset({ id: stack.assets[0].id }));
    await app.viewer.waitForAsset(stack.assets[0]);

    await expect(app.viewer.stackAssets).toHaveCount(2);
  });

  test('an automatic stack is a stack while automatic stacks are grouped', async ({ page, data, app }) => {
    const stack = factory.stack({ assets: [factory.asset(), factory.asset()], source: StackSource.Auto });
    data.addStacks(stack).setPreferences(factory.preferences({ stacks: { groupAuto: true } }));
    await page.goto(Route.viewAsset({ id: stack.assets[0].id }));
    await app.viewer.waitForAsset(stack.assets[0]);

    await expect(app.viewer.stackAssets).toHaveCount(2);
  });

  test('the top bar toggle groups automatic stacks on the timeline', async ({ page, data, api, app }) => {
    data.serverFeatures.stackSource = true;
    const stack = factory.stack({ assets: [factory.asset(), factory.asset()], source: StackSource.Auto });
    data.addStacks(stack).setPreferences(factory.preferences({ stacks: { groupAuto: false } }));
    const [primary, second] = stack.assets;
    await page.goto(Route.photos());
    await expect(app.timeline.thumbnail(primary)).toBeVisible();
    await expect(app.timeline.thumbnail(second)).toBeVisible();
    await expect(app.timeline.stackIcon(primary)).toHaveCount(0);

    await page.getByRole('button', { name: 'group_automatic_stacks', exact: true }).click();

    await expect(app.timeline.thumbnail(second)).toHaveCount(0);
    await expect(app.timeline.stackIcon(primary)).toHaveText('2');
    expect(api.updateMyPreferences).toHaveBeenCalledWith({ body: { stacks: { groupAuto: true } } });
  });
});
