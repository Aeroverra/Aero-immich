// load the editor first, as the app does: it and the transform manager import each other
import '#lib/managers/edit/edit-manager.svelte.ts';
import { isRotateOnlyAsset, transformManager } from '#lib/managers/edit/transform-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { AssetEditAction, AssetTypeEnum } from '@immich/sdk';
import { afterEach, describe, expect, it } from 'vitest';

describe('TransformManager', () => {
  afterEach(() => {
    transformManager.reset();
  });

  describe('isRotateOnlyAsset', () => {
    it('should only rotate videos and motion photos', () => {
      expect(isRotateOnlyAsset(factory.asset({ type: AssetTypeEnum.Video }))).toBe(true);
      expect(isRotateOnlyAsset(factory.asset({ type: AssetTypeEnum.Image, livePhotoVideoId: 'motion-1' }))).toBe(true);
      expect(isRotateOnlyAsset(factory.asset({ type: AssetTypeEnum.Image, livePhotoVideoId: null }))).toBe(false);
    });
  });

  describe('getEdits', () => {
    it('should only save the rotation of a video', () => {
      transformManager.rotateOnly = true;
      transformManager.imageRotation = -90;
      transformManager.mirrorHorizontal = true;
      transformManager.region = { x: 10, y: 10, width: 20, height: 20 };

      expect(transformManager.getEdits()).toEqual([{ action: AssetEditAction.Rotate, parameters: { angle: 270 } }]);
    });

    it('should save nothing for a video turned back upright', () => {
      transformManager.rotateOnly = true;
      transformManager.imageRotation = 360;

      expect(transformManager.getEdits()).toEqual([]);
    });
  });
});
