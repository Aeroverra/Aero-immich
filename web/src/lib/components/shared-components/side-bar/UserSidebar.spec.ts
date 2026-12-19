import UserSidebar from '#lib/components/shared-components/side-bar/UserSidebar.svelte';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { Route } from '#lib/route.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { LockTrigger } from '@immich/sdk';
import { afterEach, expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

afterEach(() => {
  privateModeManager.enabled = false;
});

test.for([
  { sidebarWeb: true, enabled: true, shown: true },
  { sidebarWeb: true, enabled: false, shown: false },
  { sidebarWeb: false, enabled: true, shown: false },
  { sidebarWeb: false, enabled: false, shown: false },
])(
  'shows the private page only when the preference and the mode are on (sidebarWeb $sidebarWeb, mode $enabled)',
  async ({ sidebarWeb, enabled, shown }, { data, settle }) => {
    data.setPreferences(
      factory.preferences({
        privateMode: { sidebarWeb, timeoutMinutes: 30, includeInMemories: false, lockTrigger: LockTrigger.AppPause },
      }),
    );
    await authManager.load();
    privateModeManager.enabled = enabled;

    await render(UserSidebar);
    await settle();

    const link = page.getByRole('link', { name: 'private_photos', exact: true });
    if (shown) {
      await expect.element(link).toHaveAttribute('href', Route.private());
    } else {
      await expect.element(link).not.toBeInTheDocument();
    }
  },
);
