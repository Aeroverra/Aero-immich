import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import { getAssetActions } from '#lib/services/asset.service.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { AssetJobName } from '@immich/sdk';
import { expect } from 'vitest';

test('refreshes pets only while pet recognition is on', async ({ data, api, app, settle }) => {
  const asset = factory.asset();
  const { RefreshPetsJob } = getAssetActions(await getFormatter(), asset);
  expect(RefreshPetsJob.$if?.()).toBe(false);

  data.serverFeatures.petRecognition = true;
  await featureFlagsManager.init();
  expect(RefreshPetsJob.$if?.()).toBe(true);

  await RefreshPetsJob.onAction?.({ action: RefreshPetsJob } as never);
  await settle();

  expect(api.runAssetJobs).toHaveBeenCalledWith({ body: { name: AssetJobName.RefreshPets, assetIds: [asset.id] } });
  await expect.element(app.toast('refreshing_pets')).toBeVisible();
});
