import { QueryParameter } from '#lib/constants.ts';
import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { searchManager } from '#lib/managers/search-manager.svelte.ts';
import { videoSearchMatchManager } from '#lib/managers/video-search-match-manager.svelte.ts';
import { Route } from '#lib/route.ts';
import type { MockData } from '#test/common/data.ts';
import type { App } from '#test/unit/app.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { MockRouter } from '#test/unit/mocks/router.ts';
import {
  AssetTypeEnum,
  AssetVisibility,
  StackSource,
  type AssetResponseDto,
  type MetadataSearchDto,
  type SmartSearchDto,
} from '@immich/sdk';
import { DateTime, Settings } from 'luxon';
import { afterEach, beforeEach, describe, expect } from 'vitest';
import { cleanup } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import Page from './+page.svelte';
import { load } from './+page.ts';

const holiday = factory.tag({ name: 'holiday' });
const family = factory.tag({ name: 'family' });

test.beforeEach(({ data }) => {
  data.setPreferences(factory.preferences({ tags: { enabled: true, sidebarWeb: true } })).addTags([holiday, family]);
});

test.afterEach(() => {
  searchManager.reset();
  assetMultiSelectManager.clear();
});

test('removing a chip drops the tag and keeps focus in the panel', async ({ router, render, settle, app }) => {
  await router.goto(Route.search({ tagIds: [holiday.id, family.id] }));
  await render(Page, load);
  await settle();
  await app.search.openFilter('tag_plus_more_tags');

  await app.search.tags.chip('holiday').click();

  await expect.element(app.search.tags.chip('holiday')).not.toBeInTheDocument();
  await expect.element(app.search.tags.chip('family')).toBeVisible();
  expect([...(searchManager.filter.tagIds ?? [])]).toEqual([family.id]);
  expect(app.search.tags.section().element().contains(document.activeElement)).toBe(true);
});

test('leaves out the excluded tags and removing their chip keeps the included ones', async ({
  router,
  render,
  settle,
  api,
  app,
}) => {
  await router.goto(Route.search({ tagIds: [holiday.id], excludeTagIds: [family.id] }));
  await render(Page, load);
  await settle();
  expect(api.searchAssets).toHaveBeenCalledWith({
    body: expect.objectContaining({ tagIds: [holiday.id], excludeTagIds: [family.id] }),
  });
  await app.search.openFilter('holiday');

  // i18n is not loaded here: the chip's label is the key
  await app.search.tags.chip('search_without_tag').click();

  expect(searchManager.filter.excludeTagIds.size).toBe(0);
  expect([...(searchManager.filter.tagIds ?? [])]).toEqual([holiday.id]);
  expect(app.search.tags.section().element().contains(document.activeElement)).toBe(true);
});

test('searches by video length and shows the bounds as lengths', async ({ router, render, settle, api }) => {
  await router.goto(Route.search({ minDuration: 30_000, maxDuration: 300_000 }));

  await render(Page, load);
  await settle();

  expect(api.searchAssets).toHaveBeenCalledWith({
    body: expect.objectContaining({ minDuration: 30_000, maxDuration: 300_000 }),
  });
  await expect.element(page.getByText('0:30', { exact: true })).toBeVisible();
  await expect.element(page.getByText('5:00', { exact: true })).toBeVisible();
});

describe('albums', () => {
  const trip = factory.album({ albumName: 'Trip' });
  const party = factory.album({ albumName: 'Party' });

  test('searches in the albums and leaves out the excluded ones, named in the chips', async ({
    data,
    router,
    render,
    settle,
    api,
  }) => {
    data.addAlbums([trip, party]);
    await router.goto(Route.search({ albumIds: [trip.id], excludeAlbumIds: [party.id] }));

    await render(Page, load);
    await settle();

    expect(api.searchAssets).toHaveBeenCalledWith({
      body: expect.objectContaining({ albumIds: [trip.id], excludeAlbumIds: [party.id] }),
    });
    await expect.element(page.getByText('Trip', { exact: true })).toBeVisible();
    await expect.element(page.getByText('Party', { exact: true })).toBeVisible();
  });

  test('an album picked to leave out moves out of the searched albums', async ({
    data,
    router,
    render,
    settle,
    app,
  }) => {
    data.addAlbums([trip, party]);
    await router.goto(Route.search({ isFavorite: true }));
    await render(Page, load);
    await settle();
    await app.search.openFilter('albums');

    await app.search.pick('search_include_albums', 'Trip');
    expect([...searchManager.filter.albumIds]).toEqual([trip.id]);
    await expect.element(app.search.albums.chip('Trip')).toBeVisible();

    await app.search.pick('search_exclude_albums', 'Trip');
    expect([...searchManager.filter.excludeAlbumIds]).toEqual([trip.id]);
    expect(searchManager.filter.albumIds.size).toBe(0);
  });

  test('removing a left out album keeps the searched ones and focus in the panel', async ({
    data,
    router,
    render,
    settle,
    app,
  }) => {
    data.addAlbums([trip, party]);
    await router.goto(Route.search({ albumIds: [trip.id], excludeAlbumIds: [party.id] }));
    await render(Page, load);
    await settle();
    // i18n is not loaded here: the left out part of the title and the chip's label are the key
    await app.search.openFilter('Trip · search_not_in_album');

    await app.search.albums.chip('search_not_in_album').click();

    expect(searchManager.filter.excludeAlbumIds.size).toBe(0);
    expect([...searchManager.filter.albumIds]).toEqual([trip.id]);
    expect(app.search.albums.section().element().contains(document.activeElement)).toBe(true);
  });

  test('not in any album turns the album boxes off and back on', async ({ data, router, render, settle, app }) => {
    data.addAlbums([trip, party]);
    await router.goto(Route.search({ albumIds: [trip.id] }));
    await render(Page, load);
    await settle();
    await app.search.openFilter('Trip');

    await app.search.albums.notInAnyAlbumButton().click();
    expect(searchManager.filter.display.isNotInAlbum).toBe(true);
    await expect.element(app.search.albums.combobox('search_include_albums')).toBeDisabled();
    await expect.element(app.search.albums.chip('Trip')).not.toBeInTheDocument();

    await app.search.albums.notInAnyAlbumButton().click();
    expect(searchManager.filter.display.isNotInAlbum).toBe(false);
    await expect.element(app.search.albums.chip('Trip')).toBeVisible();
  });
});

describe('upload date', () => {
  // the server compares real moments, so a picked day runs from local midnight to local midnight
  const startOfDay = (day: DateTime) => day.startOf('day').toUTC().toISO()!;
  const endOfDay = (day: DateTime) => day.endOf('day').toUTC().toISO()!;

  test('searches by upload date and shows the picked days', async ({ router, render, settle, api }) => {
    const terms = {
      uploadedAfter: startOfDay(DateTime.local(2019, 3, 1)),
      uploadedBefore: endOfDay(DateTime.local(2019, 3, 31)),
    };
    await router.goto(Route.search(terms));

    await render(Page, load);
    await settle();

    expect(api.searchAssets).toHaveBeenCalledWith({ body: expect.objectContaining(terms) });
    await expect.element(page.getByText('search_uploaded_after', { exact: true })).toBeVisible();
    await expect.element(page.getByText('March 1, 2019', { exact: true })).toBeVisible();
    await expect.element(page.getByText('March 31, 2019', { exact: true })).toBeVisible();
  });

  test('a preset in the upload range leaves the taken range alone', async ({ router, render, settle, app }) => {
    await router.goto(Route.search({ isFavorite: true }));
    await render(Page, load);
    await settle();
    await app.search.openFilter('date');

    await page
      .getByTestId('search-date-uploaded')
      .getByRole('button', { name: 'search_filter_date_this_year', exact: true })
      .click();
    await app.search.submit();

    const year = DateTime.now().year;
    const terms = submittedTerms(router);
    expect(terms).toMatchObject({
      uploadedAfter: startOfDay(DateTime.local(year, 1, 1)),
      uploadedBefore: endOfDay(DateTime.local(year, 12, 31)),
    });
    expect(terms).not.toHaveProperty('takenAfter');
    expect(terms).not.toHaveProperty('takenBefore');
  });
});

describe('people and faces', () => {
  const ann = factory.person({ name: 'Ann' });
  const peopleOption = (group: string, name: string) =>
    page.getByTestId(group).getByRole('button', { name, exact: true });

  test('searches by the face options and labels each chip by its side', async ({
    data,
    router,
    render,
    settle,
    api,
  }) => {
    data.addPeople(ann);
    const terms = { personIds: [ann.id], onlyPersonIds: true, hasUnnamedFaces: false };
    await router.goto(Route.search(terms));

    await render(Page, load);
    await settle();

    expect(api.searchAssets).toHaveBeenCalledWith({ body: expect.objectContaining(terms) });
    // i18n is not loaded here: the chips' labels are the keys
    await expect.element(page.getByText('search_filter_only_people', { exact: true })).toBeVisible();
    await expect.element(page.getByText('search_filter_no_unnamed_faces', { exact: true })).toBeVisible();
    await expect.element(page.getByText('Ann', { exact: true })).toBeVisible();
  });

  test('removing the people chip drops only these people with it', async ({ data, router, render, settle, app }) => {
    data.addPeople(ann);
    await router.goto(Route.search({ personIds: [ann.id], onlyPersonIds: true, hasUnnamedFaces: false }));
    await render(Page, load);
    await settle();

    await app.search.removeChipButtons.first().click();

    await expect.poll(() => submittedTerms(router)).toEqual({ hasUnnamedFaces: false });
  });

  test('no people sets the picked people and the other face options aside', async ({
    data,
    router,
    render,
    settle,
    app,
  }) => {
    data.addPeople(ann);
    await router.goto(Route.search({ personIds: [ann.id], onlyPersonIds: true }));
    await render(Page, load);
    await settle();
    // i18n is not loaded here: the title is the key
    await app.search.openFilter('search_filter_only_people_title');

    await peopleOption('search-people-any', 'search_filter_no_people').click();

    await expect.element(peopleOption('search-people-only', 'search_filter_only_people')).toBeDisabled();
    await expect.element(peopleOption('search-people-named', 'search_filter_no_named_people')).toBeDisabled();
    await expect.element(peopleOption('search-people-unnamed', 'search_filter_with_unnamed_faces')).toBeDisabled();
    await app.search.submit();
    expect(submittedTerms(router)).toEqual({ hasPeople: false });
  });

  test('searches without the left out people and names them in the chip', async ({
    data,
    router,
    render,
    settle,
    api,
  }) => {
    const bob = factory.person({ name: 'Bob' });
    data.addPeople([ann, bob]);
    await router.goto(Route.search({ excludePersonIds: [bob.id] }));

    await render(Page, load);
    await settle();

    expect(api.searchAssets).toHaveBeenCalledWith({ body: expect.objectContaining({ excludePersonIds: [bob.id] }) });
    // i18n is not loaded here: the chip's label is the key
    await expect.element(page.getByText('search_exclude_people', { exact: true })).toBeVisible();
    await expect.element(page.getByText('Bob', { exact: true })).toBeVisible();
  });

  test('a person picked to leave out moves out of the searched people', async ({
    data,
    router,
    render,
    settle,
    app,
  }) => {
    data.addPeople(ann);
    await router.goto(Route.search({ personIds: [ann.id] }));
    await render(Page, load);
    await settle();
    await app.search.openFilter('Ann');

    await peopleOption('search-people-mode', 'search_exclude_people').click();
    // the person in the list comes after the People filter button, which is titled Ann too
    await app.search.filters.getByRole('button').filter({ hasText: 'Ann' }).last().click();

    expect([...searchManager.filter.excludePersonIds]).toEqual([ann.id]);
    expect(searchManager.filter.personIds.size).toBe(0);
    await expect.element(page.getByTestId('search-person-excluded')).toBeVisible();
    await app.search.submit();
    expect(submittedTerms(router)).toEqual({ excludePersonIds: [ann.id] });
  });
});

test('untagged replaces the tags and toggling it off restores none', async ({ router, render, settle, app }) => {
  await router.goto(Route.search({ tagIds: [holiday.id] }));
  await render(Page, load);
  await settle();
  await app.search.openFilter('holiday');

  await app.search.tags.untaggedButton().click();
  expect(searchManager.filter.tagIds).toBeNull();
  await expect.element(app.search.tags.chip('holiday')).not.toBeInTheDocument();

  await app.search.tags.untaggedButton().click();
  expect([...(searchManager.filter.tagIds ?? [])]).toEqual([]);
});

test('removing a chip clears the asset selection', async ({ data, router, render, settle, app }) => {
  data.addAssets(factory.asset({ isFavorite: true }));
  await router.goto(Route.search({ isFavorite: true, tagIds: [holiday.id] }));
  await render(Page, load);
  await settle();
  await app.gallery.selectAll();
  await expect.element(app.gallery.selectAllButton).toBeVisible();

  await app.search.removeChipButtons.first().click();

  await expect.element(app.gallery.selectAllButton).not.toBeInTheDocument();
});

test.for([
  { name: 'smart', terms: { query: 'beach' }, operation: 'searchSmart' as const },
  { name: 'metadata', terms: { isFavorite: true }, operation: 'searchAssets' as const },
])('$name search asks for timeline visibility', async ({ terms, operation }, { data, router, render, settle, api }) => {
  data.userConfig.machineLearning.enabled = true;
  await router.goto(Route.search(terms));

  await render(Page, load);
  await settle();

  expect(api[operation]).toHaveBeenCalledWith({ body: expect.objectContaining({ ...terms, visibility: 'timeline' }) });
});

const favorites = (count: number) => Array.from({ length: count }, () => factory.asset({ isFavorite: true }));

const expectResults = async (app: App, assets: AssetResponseDto[]) => {
  await expect.element(app.gallery.thumbnail(assets[0])).toBeVisible();
  await expect.poll(() => app.gallery.thumbnails.all()).toHaveLength(assets.length);
};

test('loads every page of results', async ({ data, router, render, settle, api, app }) => {
  data.addAssets(Array.from({ length: 5 }, () => factory.asset({ isFavorite: true, width: 4000, height: 500 })));
  await router.goto(Route.search({ isFavorite: true, size: 2 }));

  await render(Page, load);
  await settle();

  await expect.poll(() => app.gallery.thumbnails.all()).toHaveLength(5);
  expect(api.searchAssets).toHaveBeenCalledWith({ body: expect.objectContaining({ page: 3 }) });
});

// a Video Boost pair: both files match, the second one on the next page (two results a page)
const boostPair = (source: StackSource) => {
  const [video, plain, boosted] = [3, 2, 1].map((day) =>
    factory.asset({
      isFavorite: true,
      fileCreatedAt: new Date(Date.UTC(2025, 0, day)).toISOString(),
      width: 4000,
      height: 500,
    }),
  );
  return { video, plain, boosted, stack: factory.stack({ assets: [video, boosted], source }) };
};

test('a stack found twice shows once, also across pages', async ({ data, router, render, settle, api, app }) => {
  const { video, plain, boosted, stack } = boostPair(StackSource.Manual);
  data.addAssets([video, plain, boosted]).addStacks(stack);
  await router.goto(Route.search({ isFavorite: true, size: 2 }));

  await render(Page, load);
  await settle();

  await expectResults(app, [video, plain]);
  // the page with the other file of the stack was loaded too
  expect(api.searchAssets).toHaveBeenCalledWith({ body: expect.objectContaining({ page: 2 }) });
  await expect.element(app.gallery.thumbnail(boosted)).not.toBeInTheDocument();
});

test('every photo of an automatic stack shows while those are not grouped', async ({
  data,
  router,
  render,
  settle,
  app,
}) => {
  const { video, plain, boosted, stack } = boostPair(StackSource.Auto);
  data
    .setPreferences(factory.preferences({ stacks: { groupAuto: false }, tags: { enabled: true, sidebarWeb: true } }))
    .addAssets([video, plain, boosted])
    .addStacks(stack);
  await router.goto(Route.search({ isFavorite: true, size: 2 }));

  await render(Page, load);
  await settle();

  await expectResults(app, [video, plain, boosted]);
});

test('a new search replaces the results', async ({ data, router, render, settle, app }) => {
  const [favorite, other] = [factory.asset({ isFavorite: true }), factory.asset({ isFavorite: false })];
  data.addAssets([favorite, other]);
  await router.goto(Route.search({ isFavorite: true, tagIds: [holiday.id] }));
  await render(Page, load);
  await settle();
  await expect.element(app.gallery.thumbnail(favorite)).toBeVisible();
  await expect.element(app.gallery.thumbnail(other)).not.toBeInTheDocument();

  await app.search.removeChipButtons.first().click();
  await settle();

  await expectResults(app, [other, favorite]);
});

test('query uses metadata search when smart search is off', async ({ router, render, settle, api }) => {
  await router.goto(Route.search({ query: 'beach' }));

  await render(Page, load);
  await settle();

  expect(api.searchAssets).toHaveBeenCalledWith({ body: expect.objectContaining({ query: 'beach' }) });
  expect(api.searchSmart).not.toHaveBeenCalled();
});

test('deleting removes the assets from the results', async ({ data, router, render, settle, api, app }) => {
  const [kept, deleted] = favorites(2);
  data.addAssets([kept, deleted]);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.gallery.select(deleted);

  await app.gallery.menuButton.click();
  await app.gallery.menuItem('delete').click();
  await settle();

  await expectResults(app, [kept]);
  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [deleted.id], force: false } });
});

test('undoing a delete brings the assets back', async ({ data, router, render, settle, api, app }) => {
  const [kept, deleted] = favorites(2);
  data.addAssets([kept, deleted]);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.gallery.select(deleted);
  await app.gallery.menuButton.click();
  await app.gallery.menuItem('delete').click();
  await settle();
  await expectResults(app, [kept]);

  await app.gallery.undoButton.click();
  await settle();

  await expectResults(app, [kept, deleted]);
  expect(api.deleteAssets).toHaveBeenCalledWith({ body: { ids: [deleted.id], force: false } });
  expect(api.restoreAssets).toHaveBeenCalledWith({ body: { ids: [deleted.id] } });
});

test('returning to the window keeps the loaded results', async ({ data, router, render, settle, api, app }) => {
  data.addAssets(favorites(1));
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();

  app.refocusWindow();
  await settle();

  expect(api.searchAssets.calls).toHaveLength(1);
});

test('favoriting marks the assets in the results', async ({ data, router, render, settle, api, app }) => {
  const asset = factory.asset({ isFavorite: false, visibility: AssetVisibility.Archive });
  data.addAssets(asset);
  await router.goto(Route.search({ visibility: AssetVisibility.Archive }));
  await render(Page, load);
  await settle();
  await app.gallery.select(asset);

  await app.gallery.favoriteButton.click();
  await settle();

  await expect.element(app.gallery.favoriteIcon(asset)).toBeVisible();
  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids: [asset.id], isFavorite: true } });
});

test('unarchiving removes the assets from archive results', async ({ data, router, render, settle, api, app }) => {
  const [kept, unarchived] = [1, 2].map(() => factory.asset({ visibility: AssetVisibility.Archive }));
  data.addAssets([kept, unarchived]);
  await router.goto(Route.search({ visibility: AssetVisibility.Archive }));
  await render(Page, load);
  await settle();
  await app.gallery.select(unarchived);

  await app.gallery.menuButton.click();
  await app.gallery.menuItem('unarchive').click();
  await settle();

  await expectResults(app, [kept]);
  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids: [unarchived.id], visibility: 'timeline' } });
});

test('archiving removes the assets from timeline results', async ({ data, router, render, settle, api, app }) => {
  const [kept, archived] = favorites(2);
  data.addAssets([kept, archived]);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.gallery.select(archived);

  await app.gallery.menuButton.click();
  await app.gallery.menuItem('to_archive').click();
  await settle();

  await expectResults(app, [kept]);
  expect(api.updateAssets).toHaveBeenCalledWith({ body: { ids: [archived.id], visibility: 'archive' } });
});

test.for([
  { name: 'removes them when not in any album', terms: { isNotInAlbum: true }, removed: true },
  { name: 'keeps them without the album filter', terms: {}, removed: false },
])('adding to an album $name', async ({ terms, removed }, { data, router, render, settle, api, app }) => {
  const album = factory.album({ albumName: 'Trip' });
  const [kept, added] = favorites(2);
  data.addAssets([kept, added]).addAlbums(album);
  await router.goto(Route.search({ isFavorite: true, ...terms }));
  await render(Page, load);
  await settle();
  await app.gallery.select(added);

  await app.gallery.addToAlbumButton.click();
  await app.gallery.album('Trip').click();
  await settle();

  await expectResults(app, removed ? [kept] : [kept, added]);
  expect(api.addAssetsToAlbum).toHaveBeenCalledWith({ params: { id: album.id }, body: { ids: [added.id] } });
});

const submittedTerms = (router: MockRouter) => JSON.parse(router.url.searchParams.get(QueryParameter.QUERY) ?? '{}');

test('unknown lens model searches for a missing lens', async ({ router, render, settle, app }) => {
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.open();
  await app.search.showAdvanced();
  await app.search.pick('lens_model', 'unknown');

  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ lensModel: null });
});

test('unknown country searches for a missing country', async ({ router, render, settle, app }) => {
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.openFilter('places');
  await app.search.pick('country', 'unknown');

  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ country: null });
});

test('unknown camera make searches for a missing make', async ({ router, render, settle, app }) => {
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.open();
  await app.search.showAdvanced();
  await app.search.pick('make', 'unknown');

  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ make: null });
});

test('unknown camera model searches for a missing model', async ({ router, render, settle, app }) => {
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.open();
  await app.search.showAdvanced();
  await app.search.pick('model', 'unknown');

  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ model: null });
});

test('unknown state searches for a missing state', async ({ router, render, settle, app }) => {
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.openFilter('places');
  await app.search.pick('state', 'unknown');

  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ state: null });
});

test('unknown city searches for a missing city', async ({ router, render, settle, app }) => {
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.openFilter('places');
  await app.search.pick('city', 'unknown');

  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ city: null });
});

test('reopening a missing country search selects unknown', async ({ router, render, settle, app }) => {
  await router.goto(Route.search({ isFavorite: true, country: null }));
  await render(Page, load);
  await settle();

  await app.search.openFilter('places');

  await expect.element(app.search.combobox('country')).toHaveValue('unknown');
});

const cameras = [
  factory.asset({ exifInfo: { make: 'Canon', model: 'EOS R5', lensModel: 'RF 24-70mm' } }),
  factory.asset({ exifInfo: { make: 'Sony', model: 'A7 IV', lensModel: 'FE 50mm' } }),
];

test('picking a make only offers its models', async ({ data, router, render, settle, app }) => {
  data.addAssets(cameras);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.open();
  await app.search.showAdvanced();
  await app.search.pick('make', 'Canon');
  await settle();

  await app.search.openCombobox('model');

  await expect.element(app.search.option('EOS R5')).toBeVisible();
  await expect.element(app.search.option('A7 IV')).not.toBeInTheDocument();
});

test('changing the make clears the old model', async ({ data, router, render, settle, app }) => {
  data.addAssets(cameras);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.open();
  await app.search.showAdvanced();
  await app.search.pick('make', 'Canon');
  await settle();
  await app.search.pick('model', 'EOS R5');

  await app.search.pick('make', 'Sony');
  await settle();
  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ make: 'Sony' });
  expect(submittedTerms(router)).not.toHaveProperty('model');
});

test('picking a model only offers its lenses', async ({ data, router, render, settle, app }) => {
  data.addAssets(cameras);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.open();
  await app.search.showAdvanced();
  await app.search.pick('model', 'A7 IV');
  await settle();

  await app.search.openCombobox('lens_model');

  await expect.element(app.search.option('FE 50mm')).toBeVisible();
  await expect.element(app.search.option('RF 24-70mm')).not.toBeInTheDocument();
});

test('changing the model clears the old lens', async ({ data, router, render, settle, app }) => {
  data.addAssets(cameras);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.open();
  await app.search.showAdvanced();
  await app.search.pick('model', 'EOS R5');
  await settle();
  await app.search.pick('lens_model', 'RF 24-70mm');

  await app.search.pick('model', 'A7 IV');
  await settle();
  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ model: 'A7 IV' });
  expect(submittedTerms(router)).not.toHaveProperty('lensModel');
});

const places = [
  factory.asset({ exifInfo: { country: 'France', state: 'Île-de-France', city: 'Paris' } }),
  factory.asset({ exifInfo: { country: 'Japan', state: 'Tokyo', city: 'Shinjuku' } }),
];

test('picking a country only offers its cities', async ({ data, router, render, settle, app }) => {
  data.addAssets(places);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.openFilter('places');
  await app.search.pick('country', 'France');
  await settle();

  await app.search.openCombobox('city');

  await expect.element(app.search.option('Paris')).toBeVisible();
  await expect.element(app.search.option('Shinjuku')).not.toBeInTheDocument();
});

test('changing the country clears the old city', async ({ data, router, render, settle, app }) => {
  data.addAssets(places);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.openFilter('places');
  await app.search.pick('country', 'France');
  await settle();
  await app.search.pick('city', 'Paris');

  await app.search.pick('country', 'Japan');
  await settle();
  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ country: 'Japan' });
  expect(submittedTerms(router)).not.toHaveProperty('city');
});

test('picking a country only offers its states', async ({ data, router, render, settle, app }) => {
  data.addAssets(places);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.openFilter('places');
  await app.search.pick('country', 'Japan');
  await settle();

  await app.search.openCombobox('state');

  await expect.element(app.search.option('Tokyo')).toBeVisible();
  await expect.element(app.search.option('Île-de-France')).not.toBeInTheDocument();
});

test('changing the country clears the old state', async ({ data, router, render, settle, app }) => {
  data.addAssets(places);
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.openFilter('places');
  await app.search.pick('country', 'France');
  await settle();
  await app.search.pick('state', 'Île-de-France');

  await app.search.pick('country', 'Japan');
  await settle();
  await app.search.submit();

  expect(submittedTerms(router)).toMatchObject({ country: 'Japan' });
  expect(submittedTerms(router)).not.toHaveProperty('state');
});

describe('ahead of UTC', () => {
  beforeEach(() => {
    Settings.defaultZone = 'Pacific/Auckland';
  });

  afterEach(() => {
    Settings.defaultZone = 'system';
  });

  test('custom start date keeps the local calendar day', async ({ router, render, settle, app }) => {
    await router.goto(Route.search({ isFavorite: true }));
    await render(Page, load);
    await settle();
    await app.search.openFilter('date');
    await app.search.customDateButton.click();
    await app.search.startDate.first().click();
    await userEvent.keyboard('03102024');

    await app.search.submit();

    expect(submittedTerms(router)).toMatchObject({ takenAfter: '2024-03-10T00:00:00.000Z' });
  });
});

test('ratings filter sets appropriate filters', async ({ data, router, render, settle, app }) => {
  data.setPreferences(factory.preferences({ tags: { enabled: true, sidebarWeb: true }, ratings: { enabled: true } }));
  await router.goto(Route.search({ isFavorite: true }));
  await render(Page, load);
  await settle();
  await app.search.open();
  await app.search.showAdvanced();

  expect(searchManager.filter.rating).toBeUndefined();
  const three_star = app.search.filters.getByRole('button', { name: '★★★', exact: true });
  await three_star.click();

  expect(searchManager.filter.rating).toEqual(3);

  const none = app.search.filters.getByRole('button', { name: 'none', exact: true });
  await none.click();
  expect(searchManager.filter.rating).toBeNull();
  await none.click();
  expect(searchManager.filter.rating).toBeUndefined();
});

describe('private filter', () => {
  afterEach(() => {
    privateModeManager.enabled = false;
  });

  test('sends isPrivate true to searchAssets for only private', async ({ router, render, settle, api }) => {
    privateModeManager.enabled = true;
    await router.goto(Route.search({ originalFileName: 'IMG', isPrivate: true }));

    await render(Page, load);
    await settle();

    expect(api.searchAssets).toHaveBeenCalledWith({
      body: expect.objectContaining({ originalFileName: 'IMG', isPrivate: true }),
    });
  });

  test('sends isPrivate false to searchAssets for not private', async ({ router, render, settle, api }) => {
    privateModeManager.enabled = true;
    await router.goto(Route.search({ originalFileName: 'IMG', isPrivate: false }));

    await render(Page, load);
    await settle();

    expect(api.searchAssets).toHaveBeenCalledWith({ body: expect.objectContaining({ isPrivate: false }) });
  });

  test('sends isPrivate to searchSmart', async ({ data, router, render, settle, api }) => {
    data.userConfig.machineLearning.enabled = true;
    privateModeManager.enabled = true;
    await router.goto(Route.search({ query: 'beach', isPrivate: true }));

    await render(Page, load);
    await settle();

    expect(api.searchSmart).toHaveBeenCalledWith({
      body: expect.objectContaining({ query: 'beach', isPrivate: true }),
    });
    expect(api.searchAssets).not.toHaveBeenCalled();
  });

  test('strips a private filter from the URL when opened with the mode off', async ({ router, render, settle }) => {
    await router.goto(Route.search({ originalFileName: 'IMG', isPrivate: true }));

    await render(Page, load);
    await settle();

    expect(submittedTerms(router)).toEqual({ originalFileName: 'IMG' });
  });

  test('drops the private filter when the mode turns off', async ({ router, render, settle }) => {
    privateModeManager.enabled = true;
    await router.goto(Route.search({ originalFileName: 'IMG', isPrivate: true }));
    await render(Page, load);
    await settle();

    privateModeManager.enabled = false;
    await settle();

    expect(submittedTerms(router)).toEqual({ originalFileName: 'IMG' });
  });
});

describe('video search matches', () => {
  test.afterEach(() => {
    videoSearchMatchManager.clear();
  });

  // smart search says where it matched in the video; a search with tags finds no moments
  const withMatch =
    (data: MockData, video: AssetResponseDto) =>
    ({ body }: { body: SmartSearchDto }) => {
      const results = data.searchAssets(body);
      const matchedFrames = body.tagIds ? [] : [{ assetId: video.id, frameTimestamp: 83_000 }];
      return { json: { ...results, assets: { ...results.assets, matchedFrames } } };
    };

  test('remembers where the videos of a smart search matched and forgets it when the page closes', async ({
    data,
    router,
    render,
    settle,
    api,
  }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video });
    data.addAssets([video]);
    data.userConfig.machineLearning.enabled = true;
    api.on({ searchSmart: withMatch(data, video) });
    await router.goto(Route.search({ query: 'dog' }));

    await render(Page, load);
    await settle();

    expect(videoSearchMatchManager.get(video.id)).toBe(83_000);
    cleanup();
    expect(videoSearchMatchManager.get(video.id)).toBeUndefined();
  });

  test('a new search forgets the matches of the previous one', async ({ data, router, render, settle, api }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video });
    data.addAssets([video]);
    data.userConfig.machineLearning.enabled = true;
    api.on({ searchSmart: withMatch(data, video) });
    await router.goto(Route.search({ query: 'dog' }));
    await render(Page, load);
    await settle();
    expect(videoSearchMatchManager.get(video.id)).toBe(83_000);

    await router.goto(Route.search({ query: 'dog', tagIds: [holiday.id] }));
    await settle();

    expect(api.searchSmart).toHaveBeenCalledWith({ body: expect.objectContaining({ tagIds: [holiday.id] }) });
    expect(videoSearchMatchManager.get(video.id)).toBeUndefined();
  });

  test('remembers where a spoken words search matched, as speech', async ({ data, router, render, settle, api }) => {
    const video = factory.asset({ type: AssetTypeEnum.Video });
    data.addAssets([video]);
    api.on({
      searchAssets: ({ body }: { body: MetadataSearchDto }) => {
        const results = data.searchAssets(body);
        const matchedTranscripts = [
          { assetId: video.id, startTime: 484_000, endTime: 488_000, text: 'the full moon party' },
        ];
        return { json: { ...results, assets: { ...results.assets, matchedTranscripts } } };
      },
    });
    await router.goto(Route.search({ transcript: 'full moon party' }));

    await render(Page, load);
    await settle();

    expect(api.searchAssets).toHaveBeenCalledWith({
      body: expect.objectContaining({ transcript: 'full moon party' }),
    });
    expect(videoSearchMatchManager.get(video.id)).toBe(484_000);
    expect(videoSearchMatchManager.getKind(video.id)).toBe('speech');
  });
});
