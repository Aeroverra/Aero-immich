import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { searchManager } from '#lib/managers/search-manager.svelte.ts';
import { test } from '#test/unit/fixtures.ts';
import type { MockRouter } from '#test/unit/mocks/router.ts';

describe('SearchManager', () => {
  beforeEach(() => {
    localStorage.clear();
    searchManager.reset();
  });

  it('defaults to smart search', () => {
    expect(searchManager.filter.queryType).toBe('smart');
  });

  it('remembers the selected query type', () => {
    searchManager.setQueryType('metadata');
    expect(searchManager.filter.queryType).toBe('metadata');

    searchManager.reset();
    expect(searchManager.filter.queryType).toBe('metadata');
  });

  it('overrides a previously stored query type', () => {
    localStorage.setItem('searchQueryType', 'metadata');
    searchManager.reset();

    searchManager.setQueryType('smart');
    searchManager.reset();
    expect(searchManager.filter.queryType).toBe('smart');
  });

  it('ignores an invalid stored query type', () => {
    localStorage.setItem('searchQueryType', 'invalid');
    searchManager.reset();
    expect(searchManager.filter.queryType).toBe('smart');
  });
});

const submittedQuery = (router: MockRouter) => {
  const query = router.url.searchParams.get('query');
  return query ? (JSON.parse(query) as Record<string, unknown>) : {};
};

describe('SearchManager private filter', () => {
  beforeEach(() => {
    privateModeManager.enabled = true;
    searchManager.reset();
  });

  afterEach(() => {
    privateModeManager.enabled = false;
    searchManager.reset();
  });

  test('defaults to all assets', async ({ router }) => {
    await searchManager.submit();

    expect(searchManager.filter.isPrivate).toBeUndefined();
    expect(submittedQuery(router)).not.toHaveProperty('isPrivate');
  });

  test('submits isPrivate true for only private', async ({ router }) => {
    searchManager.filter.isPrivate = true;

    await searchManager.submit();

    expect(submittedQuery(router)).toMatchObject({ isPrivate: true });
  });

  test('submits isPrivate false for not private', async ({ router }) => {
    searchManager.filter.isPrivate = false;

    await searchManager.submit();

    expect(submittedQuery(router)).toMatchObject({ isPrivate: false });
  });

  test('reads the private filter back from a query while the mode is on', () => {
    searchManager.setQuery({ isPrivate: false });

    expect(searchManager.filter.isPrivate).toBe(false);
  });

  test('ignores the private filter in a query while the mode is off', () => {
    privateModeManager.enabled = false;

    searchManager.setQuery({ isPrivate: true });

    expect(searchManager.filter.isPrivate).toBeUndefined();
  });

  test('never submits the private filter while the mode is off', async ({ router }) => {
    searchManager.filter.isPrivate = true;
    privateModeManager.enabled = false;

    await searchManager.submit();

    expect(submittedQuery(router)).not.toHaveProperty('isPrivate');
  });

  test('drops the private filter when the mode turns off', () => {
    searchManager.filter.isPrivate = true;

    eventManager.emit('PrivateModeChange', false);

    expect(searchManager.filter.isPrivate).toBeUndefined();
  });

  test('keeps the private filter when the mode turns on', () => {
    searchManager.filter.isPrivate = false;

    eventManager.emit('PrivateModeChange', true);

    expect(searchManager.filter.isPrivate).toBe(false);
  });
});

describe('SearchManager excluded tags', () => {
  beforeEach(() => {
    searchManager.reset();
  });

  afterEach(() => {
    searchManager.reset();
  });

  test('reads excluded tags from a query and submits them with the included tags', async ({ router }) => {
    searchManager.setQuery({ tagIds: ['work'], excludeTagIds: ['holiday'] });

    expect([...searchManager.filter.excludeTagIds]).toEqual(['holiday']);
    await searchManager.submit();
    expect(submittedQuery(router)).toMatchObject({ tagIds: ['work'], excludeTagIds: ['holiday'] });
  });

  test('drops excluded tags while searching for untagged assets', async ({ router }) => {
    searchManager.setQuery({ tagIds: null, excludeTagIds: ['holiday'] });

    await searchManager.submit();

    expect(submittedQuery(router)).toMatchObject({ tagIds: null });
    expect(submittedQuery(router)).not.toHaveProperty('excludeTagIds');
  });
});

describe('SearchManager video length', () => {
  beforeEach(() => {
    searchManager.reset();
  });

  afterEach(() => {
    searchManager.reset();
  });

  test('reads the length bounds from a query and submits them', async ({ router }) => {
    searchManager.setQuery({ minDuration: 30_000, maxDuration: 300_000 });

    expect(searchManager.filter.minDuration).toBe(30_000);
    await searchManager.submit();
    expect(submittedQuery(router)).toMatchObject({ minDuration: 30_000, maxDuration: 300_000 });
  });
});
