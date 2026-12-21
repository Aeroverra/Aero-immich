import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { searchManager } from '#lib/managers/search-manager.svelte.ts';
import { test } from '#test/unit/fixtures.ts';
import type { MockRouter } from '#test/unit/mocks/router.ts';
import { DateTime } from 'luxon';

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

describe('SearchManager albums and upload date', () => {
  beforeEach(() => {
    searchManager.reset();
  });

  afterEach(() => {
    searchManager.reset();
  });

  test('reads albums from a query and submits them', async ({ router }) => {
    searchManager.setQuery({ albumIds: ['trip'], excludeAlbumIds: ['party'] });

    expect([...searchManager.filter.albumIds]).toEqual(['trip']);
    expect([...searchManager.filter.excludeAlbumIds]).toEqual(['party']);
    await searchManager.submit();
    expect(submittedQuery(router)).toMatchObject({ albumIds: ['trip'], excludeAlbumIds: ['party'] });
  });

  test('drops the albums while searching for assets outside every album', async ({ router }) => {
    searchManager.setQuery({ albumIds: ['trip'], excludeAlbumIds: ['party'], isNotInAlbum: true });

    await searchManager.submit();

    expect(submittedQuery(router)).toMatchObject({ isNotInAlbum: true });
    expect(submittedQuery(router)).not.toHaveProperty('albumIds');
    expect(submittedQuery(router)).not.toHaveProperty('excludeAlbumIds');
  });

  test('sends the picked upload days as local midnight to local midnight and reads them back', async ({ router }) => {
    searchManager.filter.date.uploadedAfter = DateTime.utc(2019, 3, 1);
    searchManager.filter.date.uploadedBefore = DateTime.utc(2019, 3, 31);

    await searchManager.submit();

    const query = submittedQuery(router) as { uploadedAfter: string; uploadedBefore: string };
    expect(query.uploadedAfter).toBe(DateTime.local(2019, 3, 1).startOf('day').toUTC().toISO());
    expect(query.uploadedBefore).toBe(DateTime.local(2019, 3, 31).endOf('day').toUTC().toISO());
    expect(query).not.toHaveProperty('takenAfter');

    searchManager.setQuery(query);

    expect(searchManager.filter.date.uploadedAfter?.toISODate()).toBe('2019-03-01');
    expect(searchManager.filter.date.uploadedBefore?.toISODate()).toBe('2019-03-31');
  });
});

describe('SearchManager people and faces', () => {
  beforeEach(() => {
    searchManager.reset();
  });

  afterEach(() => {
    searchManager.reset();
  });

  test('reads both sides of the face options from a query and submits them', async ({ router }) => {
    searchManager.setQuery({ personIds: ['ann'], onlyPersonIds: false, hasUnnamedFaces: false, hasNamedFaces: true });

    expect(searchManager.filter.onlyPersonIds).toBe(false);
    expect(searchManager.filter.hasUnnamedFaces).toBe(false);
    expect(searchManager.filter.hasNamedFaces).toBe(true);
    expect(searchManager.filter.hasPeople).toBeUndefined();
    await searchManager.submit();
    expect(submittedQuery(router)).toEqual({
      personIds: ['ann'],
      onlyPersonIds: false,
      hasUnnamedFaces: false,
      hasNamedFaces: true,
    });
  });

  test('only sends only these people with people picked', async ({ router }) => {
    searchManager.filter.onlyPersonIds = true;

    await searchManager.submit();

    expect(submittedQuery(router)).not.toHaveProperty('onlyPersonIds');
  });

  test('drops every other face option while searching for photos without people', async ({ router }) => {
    searchManager.setQuery({
      personIds: ['ann'],
      excludePersonIds: ['bob'],
      onlyPersonIds: true,
      hasUnnamedFaces: true,
      hasNamedFaces: false,
      hasPeople: false,
    });

    await searchManager.submit();

    expect(submittedQuery(router)).toEqual({ hasPeople: false });
  });

  test('drops the people but keeps unnamed faces while searching for photos without anyone named', async ({
    router,
  }) => {
    searchManager.setQuery({
      personIds: ['ann'],
      excludePersonIds: ['bob'],
      onlyPersonIds: true,
      hasUnnamedFaces: true,
      hasNamedFaces: false,
    });

    await searchManager.submit();

    expect(submittedQuery(router)).toEqual({ hasNamedFaces: false, hasUnnamedFaces: true });
  });

  test('reads the left out people from a query and submits them with the picked people', async ({ router }) => {
    searchManager.setQuery({ personIds: ['ann'], excludePersonIds: ['bob', 'carol'] });

    expect([...searchManager.filter.excludePersonIds]).toEqual(['bob', 'carol']);
    await searchManager.submit();
    expect(submittedQuery(router)).toEqual({ personIds: ['ann'], excludePersonIds: ['bob', 'carol'] });
  });

  test('sends left out people on their own and nothing for an empty list', async ({ router }) => {
    searchManager.filter.excludePersonIds.add('bob');
    await searchManager.submit();
    expect(submittedQuery(router)).toEqual({ excludePersonIds: ['bob'] });

    searchManager.filter.excludePersonIds.delete('bob');
    await searchManager.submit();
    expect(submittedQuery(router)).not.toHaveProperty('excludePersonIds');
  });

  test('sends with people alone', async ({ router }) => {
    searchManager.filter.hasPeople = true;

    await searchManager.submit();

    expect(submittedQuery(router)).toEqual({ hasPeople: true });
  });
});

describe('SearchManager spoken words', () => {
  beforeEach(() => {
    localStorage.clear();
    searchManager.reset();
  });

  afterEach(() => {
    localStorage.clear();
    searchManager.reset();
  });

  test('submits the query as the words said in videos', async ({ router }) => {
    searchManager.setQueryType('transcript');
    searchManager.filter.query = 'full moon party';

    await searchManager.submit();

    expect(submittedQuery(router)).toMatchObject({ transcript: 'full moon party' });
    expect(submittedQuery(router)).not.toHaveProperty('query');
  });

  test('reads a spoken words search back from a query', () => {
    searchManager.setQuery({ transcript: 'full moon party' });

    expect(searchManager.filter.queryType).toBe('transcript');
    expect(searchManager.filter.query).toBe('full moon party');
  });
});
