import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { viewManager } from '#lib/managers/view-manager.svelte.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import { ViewAccess, type CustomViewResponseDto } from '@immich/sdk';
import { modalManager } from '@immich/ui';
import { page } from 'vitest/browser';
import ViewSwitcherButton from './ViewSwitcherButton.svelte';

const defaultView = factory.customView({ name: 'Reviewed', isDefault: true, includeAll: true });
const family = factory.customView({ name: 'Family' });
const gym = factory.customView({ name: 'Gym', access: ViewAccess.Locked });

const setup = async (
  { data, api, settle }: { data: Mock['data']; api: Mock['api']; settle: Mock['settle'] },
  views: CustomViewResponseDto[] = [defaultView, family, gym],
) => {
  data.serverFeatures.customViews = true;
  api.on({
    getCustomViews: () => ({ json: views }),
    getActiveCustomView: () => ({ json: { viewId: null, view: defaultView, expiresAt: null } }),
  });
  // the feature flags were loaded before the test changed them
  await featureFlagsManager.init();
  await authManager.load();
  // the menu button has a tooltip, which needs the provider the app layout normally sets up
  await renderWithTooltips(ViewSwitcherButton, {});
  await settle();
};

// translations are keys in unit tests, so the button is named by the key and the active view shows next to it
const switcher = () => page.getByRole('button', { name: 'custom_view_switcher_title', exact: true });
const activeName = () => page.getByTestId('view-switcher-name');

describe('ViewSwitcherButton', () => {
  beforeEach(() => {
    viewManager.reset();
    vi.spyOn(privateModeManager, 'invalidate').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    viewManager.reset();
  });

  test('is hidden while the user has no views', async ({ data, api, settle }) => {
    await setup({ data, api, settle }, []);

    await expect.element(page.getByTestId('view-switcher')).not.toBeInTheDocument();
  });

  test('shows the active view and switches to an open view without a pin', async ({ data, api, settle }) => {
    api.on({ setActiveCustomView: () => ({ json: { viewId: family.id, view: family, expiresAt: null } }) });
    await setup({ data, api, settle });
    await expect.element(activeName()).toHaveTextContent('Reviewed');

    await switcher().click();
    await page.getByText('Family', { exact: true }).click();
    await settle();

    expect(api.setActiveCustomView).toHaveBeenCalledWith({ body: { viewId: family.id } });
    await expect.element(activeName()).toHaveTextContent('Family');
  });

  test('asks for the pin before switching to a locked view', async ({ data, api, settle }) => {
    const show = vi.spyOn(modalManager, 'show').mockResolvedValue(undefined as never);
    await setup({ data, api, settle });

    await switcher().click();
    await page.getByText('Gym', { exact: true }).click();
    await settle();

    expect(show).toHaveBeenCalledOnce();
    expect(show.mock.calls[0][1]).toEqual(expect.objectContaining({ title: 'custom_view_switch_locked_title' }));
    expect(api.setActiveCustomView).not.toHaveBeenCalled();
  });
});
