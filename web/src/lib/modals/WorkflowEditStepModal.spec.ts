import { pluginManager } from '#lib/managers/plugin-manager.svelte.ts';
import WorkflowEditStepModal from '#lib/modals/WorkflowEditStepModal.svelte';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { WorkflowTrigger } from '@immich/sdk';
import { describe, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const groupKey = 'immich-plugin-core#assetFilterGroup';
const fileKey = 'immich-plugin-core#assetFileFilter';

const setup = async (data: MockData) => {
  data.addPluginMethods([
    factory.pluginMethod({
      key: groupKey,
      title: 'Filter group',
      uiHints: ['Filter'],
      schema: {
        type: 'object',
        uiHint: { type: 'FilterGroup' },
        properties: {
          mode: { type: 'string', enum: ['any', 'all', 'none'], default: 'any' },
          filters: { type: 'object', array: true },
        },
        required: ['mode', 'filters'],
      },
    }),
    factory.pluginMethod({
      key: fileKey,
      title: 'File name',
      uiHints: ['Filter'],
      schema: { type: 'object', properties: { pattern: { type: 'string', title: 'Pattern' } }, required: ['pattern'] },
    }),
    factory.pluginMethod({ key: 'immich-plugin-core#assetFavorite', title: 'Mark as favorite' }),
    factory.pluginMethod({ key: 'other-plugin#assetFileFilter', title: 'Other file name', uiHints: ['Filter'] }),
  ]);
  await pluginManager.ready();

  const onClose = vi.fn();
  await render(WorkflowEditStepModal, {
    trigger: WorkflowTrigger.AssetCreate,
    step: {
      method: groupKey,
      config: { mode: 'any', filters: [{ method: fileKey, config: { pattern: 'beach' } }] },
      enabled: true,
    },
    onClose,
  });

  return onClose;
};

const groupFilters = () => page.getByTestId('filter-group-filter');

describe('filter group step', () => {
  test('adds a filter of the same plugin and changes the mode', async ({ data, settle }) => {
    const onClose = await setup(data);

    await expect.element(groupFilters().first()).toHaveTextContent('File name pattern"beach"');
    await page.getByRole('button', { name: 'filter_group_mode_all', exact: true }).click();
    await page.getByRole('button', { name: 'filter_group_add_filter', exact: true }).click();
    await settle();

    const picker = page.getByRole('dialog').last();
    await expect.element(picker.getByRole('button', { name: /^Filter group/ })).toBeVisible();
    await expect.element(picker.getByRole('button', { name: /^Mark as favorite/ })).not.toBeInTheDocument();
    await expect.element(picker.getByRole('button', { name: /^Other file name/ })).not.toBeInTheDocument();
    await picker.getByRole('button', { name: /^File name/ }).click();

    await expect.element(groupFilters()).toHaveLength(2);
    await groupFilters().last().getByRole('textbox', { name: 'Pattern' }).fill('sunset');
    await page.getByRole('button', { name: 'save', exact: true }).click();

    expect(onClose).toHaveBeenCalledWith({
      method: groupKey,
      config: {
        mode: 'all',
        filters: [
          { method: fileKey, config: { pattern: 'beach' } },
          { method: fileKey, config: { pattern: 'sunset' } },
        ],
      },
      enabled: true,
    });
  });

  test('turns the group into its inverse', async ({ data }) => {
    const onClose = await setup(data);

    await page.getByRole('switch', { name: 'filter_group_inverse', exact: true }).click();
    await page.getByRole('button', { name: 'save', exact: true }).click();

    expect(onClose).toHaveBeenCalledWith({
      method: groupKey,
      config: { mode: 'any', filters: [{ method: fileKey, config: { pattern: 'beach' } }], inverse: true },
      enabled: true,
    });
  });

  test('removes a filter', async ({ data }) => {
    const onClose = await setup(data);

    await groupFilters().first().getByRole('button', { name: 'delete', exact: true }).click();

    await expect.element(page.getByText('filter_group_empty', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'save', exact: true }).click();

    expect(onClose).toHaveBeenCalledWith({ method: groupKey, config: { mode: 'any', filters: [] }, enabled: true });
  });
});
