import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { pluginManager } from '#lib/managers/plugin-manager.svelte.ts';
import WorkflowTemplatePickerModal from '#lib/modals/WorkflowTemplatePickerModal.svelte';
import { test } from '#test/unit/fixtures.ts';
import { WorkflowTrigger, type PluginTemplateResponseDto } from '@immich/sdk';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const template = (key: string, title: string): PluginTemplateResponseDto => ({
  key,
  title,
  description: `${title} description`,
  trigger: WorkflowTrigger.AssetCreate,
  steps: [{ method: 'immich-plugin-core#assetFavorite', config: null }],
  uiHints: [],
});

const templates = [
  template('tiktok', 'TikTok saves'),
  template('screenshots', 'Screenshots'),
  template('nsfw', 'NSFW'),
];
const option = (title: string) => page.getByRole('button', { name: new RegExp(`^${title}`) });

test('creates every picked template as a disabled workflow', async ({ api, data, settle }) => {
  api.on({
    searchPluginTemplates: () => ({ json: templates }),
    createWorkflow: ({ body }) => ({ status: 201, json: data.createWorkflow(body) }),
  });
  // the manager loads its templates once, so drop what an earlier load kept
  eventManager.emit('AuthLogout');
  await pluginManager.ready();
  const onClose = vi.fn();
  await render(WorkflowTemplatePickerModal, { onClose });

  await option('TikTok saves').click();
  await option('NSFW').click();
  await option('Screenshots').click();
  // picking one again leaves it out
  await option('Screenshots').click();
  await page.getByRole('button', { name: 'use_templates', exact: true }).click();
  await settle();

  const toDto = ({ trigger, steps, title, description }: PluginTemplateResponseDto) => ({
    body: { trigger, steps, name: title, description, enabled: false },
  });
  expect(api.createWorkflow).toHaveBeenCalledWith(toDto(templates[0]));
  expect(api.createWorkflow).toHaveBeenCalledWith(toDto(templates[2]));
  expect(api.createWorkflow.calls).toHaveLength(2);
  expect(onClose).toHaveBeenCalled();
});
