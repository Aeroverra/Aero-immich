import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import { viewManager } from '#lib/managers/view-manager.svelte.ts';
import HiddenAssetViewModal from '#lib/modals/HiddenAssetViewModal.svelte';
import PrivateModePinModal from '#lib/modals/PrivateModePinModal.svelte';
import { getHiddenAsset, handleHiddenAsset, isHiddenAssetError } from '#lib/services/hidden-asset.service.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { ViewAccess, getAssetInfo, type CustomViewActiveResponseDto, type CustomViewResponseDto } from '@immich/sdk';
import { modalManager, toastManager } from '@immich/ui';
import { afterEach, describe, expect, vi } from 'vitest';

const defaultView = factory.customView({ name: 'Default', isDefault: true });
const all = factory.customView({ name: 'All', access: ViewAccess.Private });
const gym = factory.customView({ name: 'Gym', access: ViewAccess.Locked });

const assetId = '00000000-0000-4000-8000-000000000001';
const hiddenError = { status: 400, json: { message: 'Not found or no asset.read access', statusCode: 400 } };

type Served = {
  /** every view the switcher lists */
  views: CustomViewResponseDto[];
  /** the views that show the asset, or undefined when the asset is not readable apart from the view */
  showing?: CustomViewResponseDto[];
  active?: CustomViewActiveResponseDto;
};

const serve = async (
  { data, api }: { data: Mock['data']; api: Mock['api'] },
  { views, showing, active = { viewId: null, view: defaultView, expiresAt: null } }: Served,
  { customViews = true } = {},
) => {
  data.serverFeatures.customViews = customViews || undefined;
  // the feature flags were loaded before the test changed them
  await featureFlagsManager.init();
  api.on({
    getCustomViews: ({ params }) => {
      if (!params?.assetId) {
        return { json: views };
      }
      return showing ? { json: showing } : hiddenError;
    },
    getActiveCustomView: () => ({ json: active }),
    getAssetInfo: () => hiddenError,
  });
};

const choose = (...choices: unknown[]) => {
  const show = vi.spyOn(modalManager, 'show');
  for (const choice of choices) {
    show.mockResolvedValueOnce(choice as never);
  }
  return show;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('isHiddenAssetError', () => {
  test('only treats a 400 as a possibly hidden asset', async ({ api }) => {
    api.on({ getAssetInfo: () => hiddenError });
    const hidden = await getAssetInfo({ id: assetId }).catch((error: unknown) => error);
    api.on({ getAssetInfo: () => ({ status: 500, json: { message: 'Server error', statusCode: 500 } }) });
    const failed = await getAssetInfo({ id: assetId }).catch((error: unknown) => error);

    expect(isHiddenAssetError(hidden)).toBe(true);
    expect(isHiddenAssetError(failed)).toBe(false);
    expect(isHiddenAssetError(new Error('network'))).toBe(false);
  });
});

describe('getHiddenAsset', () => {
  test('offers the PIN while private mode is off, even when nothing can be told about the asset', async ({
    data,
    api,
  }) => {
    data.setAuthStatus({ pinCode: true, privateMode: false });
    await serve({ data, api }, { views: [defaultView, all, gym] });

    await expect(getHiddenAsset(assetId)).resolves.toEqual({ assetId, canUnlock: true, views: [], allPhotos: false });
  });

  test('offers nothing without a PIN, or once private mode is on and no view shows the asset', async ({
    data,
    api,
  }) => {
    await serve({ data, api }, { views: [defaultView, all, gym] });

    data.setAuthStatus({ pinCode: false, privateMode: false });
    await expect(getHiddenAsset(assetId)).resolves.toBeUndefined();

    data.setAuthStatus({ pinCode: true, privateMode: true });
    await expect(getHiddenAsset(assetId)).resolves.toBeUndefined();
  });

  test('offers the views that show the asset', async ({ data, api }) => {
    data.setAuthStatus({ pinCode: true, privateMode: true });
    await serve({ data, api }, { views: [defaultView, all, gym], showing: [all, gym] });

    await expect(getHiddenAsset(assetId)).resolves.toEqual({
      assetId,
      canUnlock: false,
      views: [all, gym],
      allPhotos: false,
      currentViewName: 'Default',
    });
    expect(api.getCustomViews).toHaveBeenCalledWith({ params: { assetId } });
  });

  test('offers all photos when a switched session hides the asset and there is no default view', async ({
    data,
    api,
  }) => {
    data.setAuthStatus({ pinCode: true, privateMode: false });
    await serve(
      { data, api },
      { views: [all, gym], showing: [gym], active: { viewId: gym.id, view: gym, expiresAt: null } },
    );

    await expect(getHiddenAsset(assetId)).resolves.toMatchObject({
      views: [],
      allPhotos: true,
      currentViewName: 'Gym',
    });
  });

  test('does not ask for views when the server has none', async ({ data, api }) => {
    data.setAuthStatus({ pinCode: true, privateMode: false });
    await serve({ data, api }, { views: [] }, { customViews: false });

    await expect(getHiddenAsset(assetId)).resolves.toMatchObject({ canUnlock: true, views: [] });
    expect(api.getCustomViews).not.toHaveBeenCalled();
  });
});

describe('handleHiddenAsset', () => {
  const hidden = { assetId, canUnlock: true, views: [], allPhotos: false };

  test('stops when the PIN dialog is cancelled', async ({ data, api }) => {
    await serve({ data, api }, { views: [defaultView, all, gym] });
    const show = choose(undefined);

    await expect(handleHiddenAsset(hidden)).resolves.toBe(false);
    expect(show).toHaveBeenCalledExactlyOnceWith(PrivateModePinModal, {
      description: 'hidden_asset_unlock_description',
    });
  });

  test('is done once private mode shows the asset', async ({ data, api }) => {
    await serve({ data, api }, { views: [defaultView, all, gym] });
    api.on({ getAssetInfo: () => ({ json: factory.asset({ id: assetId }) }) });
    const show = choose(true);
    const switchView = vi.spyOn(viewManager, 'switch').mockResolvedValue();

    await expect(handleHiddenAsset(hidden)).resolves.toBe(true);
    expect(show).toHaveBeenCalledOnce();
    expect(switchView).not.toHaveBeenCalled();
  });

  test('offers the views that show the asset after the PIN and switches to the chosen one', async ({ data, api }) => {
    await serve({ data, api }, { views: [defaultView, all, gym], showing: [all, gym] });
    const show = choose(true, { view: all });
    const switchView = vi.spyOn(viewManager, 'switch').mockResolvedValue();

    await expect(handleHiddenAsset(hidden)).resolves.toBe(true);
    expect(show).toHaveBeenLastCalledWith(HiddenAssetViewModal, {
      views: [all, gym],
      allPhotos: false,
      currentViewName: 'Default',
    });
    expect(switchView).toHaveBeenCalledExactlyOnceWith(all.id);
  });

  test('skips the PIN when an available view already shows the asset', async () => {
    const show = choose({ view: defaultView });
    const switchView = vi.spyOn(viewManager, 'switch').mockResolvedValue();

    await expect(handleHiddenAsset({ ...hidden, views: [defaultView], currentViewName: 'Gym' })).resolves.toBe(true);
    expect(show).toHaveBeenCalledExactlyOnceWith(HiddenAssetViewModal, {
      views: [defaultView],
      allPhotos: false,
      currentViewName: 'Gym',
    });
    // the default view is the session without a switched view
    expect(switchView).toHaveBeenCalledExactlyOnceWith(null);
  });

  test('asks for the PIN again to switch to a locked view', async () => {
    const show = choose({ view: gym }, true);

    await expect(handleHiddenAsset({ ...hidden, canUnlock: false, views: [gym] })).resolves.toBe(true);
    expect(show).toHaveBeenLastCalledWith(
      PrivateModePinModal,
      expect.objectContaining({ title: 'custom_view_switch_locked_title', onPinCode: expect.any(Function) }),
    );
  });

  test('leaves the view alone when the choice is cancelled', async () => {
    choose(undefined);
    const switchView = vi.spyOn(viewManager, 'switch').mockResolvedValue();

    await expect(handleHiddenAsset({ ...hidden, views: [all] })).resolves.toBe(false);
    expect(switchView).not.toHaveBeenCalled();
  });

  test('reports a missing asset once private mode is on and no view shows it', async ({ data, api }) => {
    await serve({ data, api }, { views: [defaultView, all, gym] });
    const show = choose(true);
    const warning = vi.spyOn(toastManager, 'warning');

    await expect(handleHiddenAsset(hidden)).resolves.toBe(false);
    expect(warning).toHaveBeenCalledWith('hidden_asset_not_found');
    expect(show).toHaveBeenCalledOnce();
  });
});
