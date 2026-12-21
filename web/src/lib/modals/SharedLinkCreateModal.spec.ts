import SharedLinkCreateModal from '#lib/modals/SharedLinkCreateModal.svelte';
import { queryClient } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { modalManager } from '@immich/ui';
import { afterEach, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

afterEach(() => {
  vi.restoreAllMocks();
});

test('saves an empty description, password and slug as null', async ({ settle, api, app }) => {
  const assetIds = [crypto.randomUUID()];
  await queryClient.query(getUserConfigQuery());
  api.on({ createSharedLink: () => ({ status: 201, json: factory.sharedLink() }) });

  await render(SharedLinkCreateModal, { assetIds, onClose: vi.fn() });
  await app.dialogButton('create_link').click();
  await settle();

  expect(api.createSharedLink).toHaveBeenCalledWith({
    body: expect.objectContaining({ assetIds, description: null, password: null, slug: null }),
  });
});

test('asks before sharing private assets and forwards confirmPrivate', async ({ settle, api, app }) => {
  const assetIds = [crypto.randomUUID()];
  await queryClient.query(getUserConfigQuery());
  api.on({ createSharedLink: () => ({ status: 201, json: factory.sharedLink() }) });
  const showDialog = vi
    .spyOn(modalManager, 'showDialog')
    .mockReturnValue(Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>);

  await render(SharedLinkCreateModal, { assetIds, hasPrivate: true, onClose: vi.fn() });
  await app.dialogButton('create_link').click();
  await settle();

  expect(showDialog).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: 'share_private_assets_confirmation', confirmText: 'create_link' }),
  );
  expect(api.createSharedLink).toHaveBeenCalledWith({
    body: expect.objectContaining({ assetIds, confirmPrivate: true }),
  });
});

test('does not create the link when sharing private assets is cancelled', async ({ settle, api, app }) => {
  await queryClient.query(getUserConfigQuery());
  vi.spyOn(modalManager, 'showDialog').mockReturnValue(
    Promise.resolve(false) as ReturnType<typeof modalManager.showDialog>,
  );

  await render(SharedLinkCreateModal, { assetIds: [crypto.randomUUID()], hasPrivate: true, onClose: vi.fn() });
  await app.dialogButton('create_link').click();
  await settle();

  expect(api.createSharedLink).not.toHaveBeenCalled();
});
