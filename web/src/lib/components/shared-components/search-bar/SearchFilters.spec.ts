import SearchFilters from '#lib/components/shared-components/search-bar/SearchFilters.svelte';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { searchManager } from '#lib/managers/search-manager.svelte.ts';
import { test } from '#test/unit/fixtures.ts';
import { afterEach, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const renderFilters = async () => {
  await authManager.load();
  await render(SearchFilters, {
    id: 'search-filters',
    isOpen: true,
    onSelectSearchTerm: vi.fn(),
    onClearSearchTerm: vi.fn(),
    onClearAllSearchTerms: vi.fn(),
    onActiveSelectionChange: vi.fn(),
    onSearch: vi.fn(),
  });
  await page.getByRole('button', { name: 'advanced_filters' }).click();
};

const privateButton = (name: string) => page.getByRole('button', { name, exact: true });

afterEach(() => {
  privateModeManager.enabled = false;
  searchManager.reset();
});

test('hides the private row while private mode is off', async () => {
  await renderFilters();

  await expect.element(page.getByText('search_private_filter', { exact: true })).not.toBeInTheDocument();
  await expect.element(privateButton('search_private_only')).not.toBeInTheDocument();
});

test('shows the private row with all three options while private mode is on', async () => {
  privateModeManager.enabled = true;

  await renderFilters();

  await expect.element(page.getByText('search_private_filter', { exact: true })).toBeVisible();
  await expect.element(privateButton('search_private_all')).toBeVisible();
  await expect.element(privateButton('search_private_only')).toBeVisible();
  await expect.element(privateButton('search_private_exclude')).toBeVisible();
});

test('maps the options onto the private filter', async () => {
  privateModeManager.enabled = true;
  await renderFilters();

  await privateButton('search_private_only').click();
  expect(searchManager.filter.isPrivate).toBe(true);

  await privateButton('search_private_exclude').click();
  expect(searchManager.filter.isPrivate).toBe(false);

  await privateButton('search_private_all').click();
  expect(searchManager.filter.isPrivate).toBeUndefined();
});
