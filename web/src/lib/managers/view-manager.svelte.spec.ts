import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { viewManager } from '#lib/managers/view-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { ViewAccess, type CustomViewActiveResponseDto, type CustomViewResponseDto } from '@immich/sdk';

const none: CustomViewActiveResponseDto = { viewId: null, view: null, expiresAt: null };

type ServedViews = { views: CustomViewResponseDto[]; active: CustomViewActiveResponseDto };

// read on every request, so a test can change what the server answers between two loads
const serveViews = (api: Mock['api'], served: ServedViews) =>
  api.on({
    getCustomViews: () => ({ json: served.views }),
    getActiveCustomView: () => ({ json: served.active }),
  });

const setup = async (data: Mock['data'], { customViews = true } = {}) => {
  data.serverFeatures.customViews = customViews || undefined;
  // the feature flags were loaded before the test changed them
  await featureFlagsManager.init();
  await authManager.load();
};

describe('ViewManager', () => {
  beforeEach(() => {
    viewManager.reset();
    vi.spyOn(privateModeManager, 'invalidate').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    viewManager.reset();
  });

  test('does nothing on a server without views', async ({ data, api }) => {
    await setup(data, { customViews: false });

    await viewManager.load();

    expect(api.getCustomViews).not.toHaveBeenCalled();
  });

  test('loads the views and the active view, and separates the default view', async ({ data, api }) => {
    const defaultView = factory.customView({ name: 'Reviewed', isDefault: true });
    const family = factory.customView();
    serveViews(api, { views: [defaultView, family], active: { ...none, view: defaultView } });
    await setup(data);

    await viewManager.load();

    expect(viewManager.defaultView).toEqual(defaultView);
    expect(viewManager.otherViews).toEqual([family]);
    expect(viewManager.active.view).toEqual(defaultView);
    expect(privateModeManager.invalidate).not.toHaveBeenCalled();
  });

  test('reloads what is on screen when the server fell back to the default view', async ({ data, api }) => {
    const family = factory.customView();
    const served: ServedViews = { views: [family], active: { ...none, viewId: family.id, view: family } };
    serveViews(api, served);
    await setup(data);
    await viewManager.load();

    served.active = none;
    await viewManager.load();

    expect(viewManager.active.viewId).toBeNull();
    expect(privateModeManager.invalidate).toHaveBeenCalledOnce();
  });

  test('switches with the pin code and reloads what is on screen', async ({ data, api }) => {
    const locked = factory.customView({ access: ViewAccess.Locked });
    api.on({ setActiveCustomView: () => ({ json: { ...none, viewId: locked.id, view: locked } }) });
    await setup(data);

    await viewManager.switch(locked.id, '123456');

    expect(api.setActiveCustomView).toHaveBeenCalledWith({ body: { viewId: locked.id, pinCode: '123456' } });
    expect(viewManager.active.viewId).toBe(locked.id);
    expect(privateModeManager.invalidate).toHaveBeenCalledOnce();
  });

  test('keeps the current view when a switch fails', async ({ data, api }) => {
    const locked = factory.customView({ access: ViewAccess.Locked });
    api.on({ setActiveCustomView: () => ({ status: 400, json: { message: 'Wrong PIN code', statusCode: 400 } }) });
    await setup(data);

    await expect(viewManager.switch(locked.id, '000000')).rejects.toThrow();

    expect(api.setActiveCustomView).toHaveBeenCalledWith({ body: { viewId: locked.id, pinCode: '000000' } });
    expect(viewManager.active.viewId).toBeNull();
    expect(privateModeManager.invalidate).not.toHaveBeenCalled();
  });
});
