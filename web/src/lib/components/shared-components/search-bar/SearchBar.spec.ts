import SearchBar from '#lib/components/shared-components/search-bar/SearchBar.svelte';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { pageFilterManager, type PageFilterScope } from '#lib/managers/page-filter-manager.svelte.ts';
import { searchManager } from '#lib/managers/search-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { searchStore } from '#lib/stores/search.svelte.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { renderWithTooltips } from '#test/unit/helpers.ts';
import type { MockRouter } from '#test/unit/mocks/router.ts';
import { afterEach, expect, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

const input = page.getByRole('combobox', { name: 'search_your_photos' });
const option = (name: string) => page.getByRole('option').filter({ hasText: name });
const searched = (router: MockRouter) => JSON.parse(router.url.searchParams.get('query') ?? '{}') as unknown;

let unregister: (() => void) | undefined;
const renderSearchBar = async (data: MockData, scope?: PageFilterScope) => {
  const anna = factory.person({ name: 'Ánna' });
  const album = factory.album({ albumName: 'Annual trip' });
  data.addPeople([anna]).addAlbums([album]);
  await authManager.load();
  await queryClient.query(getUserConfigQuery());
  if (scope) {
    unregister = pageFilterManager.register(scope);
  }
  await renderWithTooltips(SearchBar, { grayTheme: false });
  return { anna, album };
};

afterEach(() => {
  unregister?.();
  unregister = undefined;
  searchManager.reset();
  searchStore.clearCache();
});

test('stays short until a filter is opened', async ({ data }) => {
  await renderSearchBar(data);
  await input.click();

  const actions = page.getByTestId('search-actions');
  await expect.element(page.getByTestId('search-filter-pills')).toBeVisible();
  await expect.element(actions).not.toBeInTheDocument();

  await page.getByRole('button', { name: 'date', exact: true }).click();
  await expect.element(actions).toBeVisible();
  await page.getByRole('button', { name: 'date', exact: true }).click();
  await expect.element(actions).not.toBeInTheDocument();
});

test('suggests people and albums, and opens the picked one', async ({ data, router }) => {
  const { anna } = await renderSearchBar(data);
  await input.fill('anna');

  await expect.element(option('Ánna')).toBeVisible();
  await expect.element(option('Annual trip')).not.toBeInTheDocument();
  await userEvent.keyboard('{ArrowDown}');
  await expect.element(option('Ánna')).toHaveAttribute('aria-selected', 'true');
  await userEvent.keyboard('{Enter}');

  await vi.waitFor(() => expect(router.url.pathname).toBe(`/people/${anna.id}`));
});

test('searches on enter while nothing is highlighted', async ({ data, router }) => {
  await renderSearchBar(data);
  await input.fill('ann');
  await expect.element(option('Annual trip')).toBeVisible();
  await userEvent.keyboard('{Enter}');

  await vi.waitFor(() => expect(searched(router)).toEqual({ query: 'ann' }));
});

test('searches by another type once, without changing the preferred one', async ({ data, router }) => {
  localStorage.removeItem('searchQueryType');
  await renderSearchBar(data);
  await input.fill('ann');
  await option('file_name_text').click();

  await vi.waitFor(() => expect(searched(router)).toEqual({ originalFileName: 'ann' }));
  expect(localStorage.getItem('searchQueryType')).toBeNull();
});

test('filters the page on screen, and opens the page of a suggestion with ctrl and enter', async ({ data, router }) => {
  const { anna, album } = await renderSearchBar(data, { title: 'Photos' });
  await input.fill('ann');
  await option('Ánna').click();

  await vi.waitFor(() => expect(pageFilterManager.filter).toEqual({ personIds: { any: [anna.id] } }));
  await expect.element(input).toHaveValue('');

  await input.fill('annual');
  await expect.element(option('Annual trip')).toBeVisible();
  await userEvent.keyboard('{ArrowDown}{Control>}{Enter}{/Control}');
  await vi.waitFor(() => expect(router.url.pathname).toBe(`/albums/${album.id}`));
});

test('searches inside the page', async ({ data, router }) => {
  await renderSearchBar(data, { title: 'Summer', albumId: 'summer' });
  await input.fill('dog');
  await option('search_in_page').click();

  await vi.waitFor(() => expect(searched(router)).toEqual({ albumIds: ['summer'], query: 'dog' }));
});

test('drops the suggestions when private mode changes', async ({ data }) => {
  await renderSearchBar(data);
  await input.fill('ann');
  await expect.element(option('Annual trip')).toBeVisible();

  eventManager.emit('PrivateModeChange', false);

  await expect.element(option('Annual trip')).not.toBeInTheDocument();
  await expect.element(option('Ánna')).not.toBeInTheDocument();
});

test('focuses on slash, but not while typing', async ({ data }) => {
  await renderSearchBar(data);
  await userEvent.keyboard('/');
  await expect.element(input).toHaveFocus();
  await expect.element(input).toHaveValue('');

  await userEvent.keyboard('a/b');
  await expect.element(input).toHaveValue('a/b');
});
