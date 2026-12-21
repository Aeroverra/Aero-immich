import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';

test.describe('workflow editor', () => {
  test('shows the workflow as styled json', async ({ page, data }) => {
    const workflow = factory.workflow({ name: 'Favorites' });
    data.addWorkflows(workflow);
    await page.goto(Route.viewWorkflow(workflow));

    await page.getByRole('button', { name: 'JSON', exact: true }).click();

    await expect(page.locator('.cm-content')).toContainText('"name": "Favorites"');
    await expect(page.locator('.cm-editor')).toHaveCSS('display', 'flex');
    await expect(page.locator('.jse-status-bar')).toBeVisible();
  });
});

test.describe('deleting a workflow', () => {
  test('skips the unsaved changes prompt', async ({ page, data, api, app }) => {
    const workflow = factory.workflow({ name: 'Favorites' });
    data.addWorkflows(workflow);
    await page.goto(Route.viewWorkflow(workflow));

    await app.workflow.nameInput.fill('Renamed');
    await page.getByRole('button', { name: 'delete', exact: true }).click();
    await app.dialogButton('confirm').click();

    await expect(page).toHaveURL(Route.workflows());
    await expect(app.dialog).toHaveCount(0);
    expect(api.deleteWorkflow).toHaveBeenCalledWith({ params: { id: workflow.id } });
  });
});

test.describe('filter groups', () => {
  test('show their filters on the step card', async ({ page, data, app }) => {
    const groupKey = 'immich-plugin-core#assetFilterGroup';
    data.addPluginMethods([
      factory.pluginMethod({
        key: groupKey,
        title: 'Filter group',
        uiHints: ['Filter'],
        schema: { type: 'object', uiHint: { type: 'FilterGroup' }, properties: {} },
      }),
      factory.pluginMethod({ key: 'immich-plugin-core#assetFileFilter', title: 'File name', uiHints: ['Filter'] }),
      factory.pluginMethod({ key: 'immich-plugin-core#assetTypeFilter', title: 'Asset type', uiHints: ['Filter'] }),
    ]);
    const workflow = factory.workflow({
      name: 'Screenshots',
      steps: [
        {
          method: groupKey,
          enabled: true,
          config: {
            mode: 'any',
            filters: [
              { method: 'immich-plugin-core#assetFileFilter', config: { pattern: 'screenshot' } },
              {
                method: groupKey,
                config: {
                  mode: 'all',
                  filters: [{ method: 'immich-plugin-core#assetTypeFilter', config: { allowedTypes: ['IMAGE'] } }],
                },
              },
            ],
          },
        },
      ],
    });
    data.addWorkflows(workflow);
    await page.goto(Route.viewWorkflow(workflow));

    await expect(app.text('filter_group_summary_any')).toBeVisible();
    await expect(app.text('File name')).toBeVisible();
    await expect(page.getByText('pattern"screenshot"')).toBeVisible();
    await expect(app.text('filter_group_summary_all')).toBeVisible();
    await expect(app.text('Asset type')).toBeVisible();
    await expect(page.getByText('allowedTypes"IMAGE"')).toBeVisible();
  });
});
