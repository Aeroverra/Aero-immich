import type { PageFilterScope } from '#lib/managers/page-filter-manager.svelte.ts';
import type { SearchFilter } from '#lib/types.ts';
import type { PageFilter, PageFilterField } from '#lib/utils/page-filter.ts';
import type { IdsFilter, MetadataSearchDto, SmartSearchDto } from '@immich/sdk';
import { DateTime } from 'luxon';

/** The flat terms the search page keeps in its URL */
export type SearchTerms = MetadataSearchDto & Pick<SmartSearchDto, 'query' | 'queryAssetId'>;

type Comparison<T> = { eq?: T | null; in?: T[]; [operator: string]: unknown };

/** The one value a comparison asks for, undefined when it asks for anything else */
const getSingleValue = <T>(condition: Comparison<T>): T | null | undefined => {
  const { eq, in: values, ...rest } = condition;
  if (Object.values(rest).some((value) => value !== undefined)) {
    return undefined;
  }
  if (eq !== undefined) {
    return values === undefined ? eq : undefined;
  }
  return values?.length === 1 ? values[0] : undefined;
};

/** Flat ids must all match, so "any of" only fits while it names a single one */
const getIds = (condition: IdsFilter = {}, scopeId?: string) => {
  const any = condition.any ?? [];
  const ids = new Set([...(scopeId ? [scopeId] : []), ...(condition.all ?? [])]);
  const isDropped = any.length > 1 && any.every((id) => !ids.has(id));
  if (any.length === 1) {
    ids.add(any[0]);
  }
  return {
    ids: ids.size > 0 ? [...ids] : undefined,
    excludeIds: condition.none?.length ? condition.none : undefined,
    isDropped,
  };
};

const shift = (date: string | undefined, milliseconds: number) =>
  date === undefined
    ? undefined
    : (DateTime.fromISO(date, { zone: 'utc' }).plus({ milliseconds }).toISO() ?? undefined);

/**
The filter of a page, and the album, person or tag the page shows, as terms for the search page.
Those terms are simpler than a page filter: conditions they cannot express are listed in [dropped].
*/
export const pageFilterToSearchTerms = (
  filter: PageFilter,
  scope: Omit<PageFilterScope, 'title'> = {},
): { terms: SearchTerms; dropped: PageFilterField[] } => {
  const terms: SearchTerms = {};
  const dropped: PageFilterField[] = [];

  const people = getIds(filter.personIds, scope.personId);
  const tags = getIds(filter.tagIds, scope.tagId);
  const albums = getIds(filter.albumIds, scope.albumId);
  terms.personIds = people.ids;
  terms.excludePersonIds = people.excludeIds;
  terms.tagIds = tags.ids;
  terms.excludeTagIds = tags.excludeIds;
  terms.albumIds = albums.ids;
  terms.excludeAlbumIds = albums.excludeIds;
  if (people.isDropped) {
    dropped.push('personIds');
  }
  if (tags.isDropped) {
    dropped.push('tagIds');
  }
  if (albums.isDropped) {
    dropped.push('albumIds');
  }

  const setSingle = <K extends 'type' | 'rating' | 'city' | 'country' | 'make' | 'model' | 'lensModel'>(key: K) => {
    const condition = filter[key];
    if (!condition) {
      return;
    }
    const value = getSingleValue(condition as Comparison<SearchTerms[K]>);
    if (value === undefined) {
      dropped.push(key);
    } else {
      terms[key] = value as SearchTerms[K];
    }
  };
  setSingle('type');
  setSingle('rating');
  setSingle('country');
  setSingle('city');
  setSingle('make');
  setSingle('model');
  setSingle('lensModel');

  terms.isFavorite = filter.isFavorite?.eq;
  terms.hasPeople = filter.hasPeople?.eq;

  // having a tag or an album follows from the ones picked, and only "without any" has a term of its own
  if (filter.hasTags && !(filter.hasTags.eq && tags.ids)) {
    if (filter.hasTags.eq || tags.ids) {
      dropped.push('hasTags');
    } else {
      terms.tagIds = null;
    }
  }
  if (filter.hasAlbums && !(filter.hasAlbums.eq && albums.ids)) {
    if (filter.hasAlbums.eq || albums.ids) {
      dropped.push('hasAlbums');
    } else {
      terms.isNotInAlbum = true;
    }
  }

  if (filter.localDateTime) {
    const { gte, gt, lte, lt, eq, ne } = filter.localDateTime;
    // the bounds of a search are inclusive
    terms.takenAfter = gte ?? shift(gt, 1);
    terms.takenBefore = lte ?? shift(lt, -1);
    if (eq !== undefined || ne !== undefined) {
      dropped.push('localDateTime');
    }
  }

  return {
    terms: Object.fromEntries(Object.entries(terms).filter(([, value]) => value !== undefined)) as SearchTerms,
    dropped,
  };
};

/** The term that looks for [text] with a search type */
export const getSearchTextTerm = (queryType: SearchFilter['queryType'], text: string): SearchTerms => {
  switch (queryType) {
    case 'smart': {
      return { query: text };
    }
    case 'metadata': {
      return { originalFileName: text };
    }
    case 'fullPath': {
      return { originalPath: text.trim() };
    }
    default: {
      return { [queryType]: text };
    }
  }
};
