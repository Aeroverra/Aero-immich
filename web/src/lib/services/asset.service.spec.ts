import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { getAssetActions } from '#lib/services/asset.service.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { AssetTypeEnum } from '@immich/sdk';
import { expect } from 'vitest';

const $t = ((key: string) => key) as never;

const setup = async () => {
  await authManager.load();
  await queryClient.fetchQuery(getUserConfigQuery());
  return authManager.user.id;
};

test('offers the editor for the photos of the owner', async () => {
  const ownerId = await setup();
  const photo = factory.asset({ ownerId, type: AssetTypeEnum.Image, originalPath: 'photo.jpg' });

  expect(getAssetActions($t, photo).Edit.$if?.()).toBe(true);
});

test('offers the editor (rotate only) for the videos and motion photos of the owner', async () => {
  const ownerId = await setup();
  const video = factory.asset({ ownerId, type: AssetTypeEnum.Video, originalPath: 'video.mp4' });
  const motionPhoto = factory.asset({
    ownerId,
    type: AssetTypeEnum.Image,
    originalPath: 'photo.jpg',
    livePhotoVideoId: 'motion-1',
  });

  expect(getAssetActions($t, video).Edit.$if?.()).toBe(true);
  expect(getAssetActions($t, motionPhoto).Edit.$if?.()).toBe(true);
});

test('does not offer the editor for the videos of someone else', async () => {
  await setup();
  const video = factory.asset({ ownerId: 'someone-else', type: AssetTypeEnum.Video, originalPath: 'video.mp4' });

  expect(getAssetActions($t, video).Edit.$if?.()).toBe(false);
});
