import type { SearchFilter } from '@immich/sdk';
import { isArray, isEmpty, isEqual, isPlainObject, omitBy, pick } from 'lodash-es';

/** URL parameter that holds the filter of a page, as a JSON encoded SearchFilter */
export const PAGE_FILTER_PARAM = 'filter';

/** The conditions a page can be filtered by, in the order their chips are shown */
export const PAGE_FILTER_FIELDS = [
  'type',
  'isFavorite',
  'rating',
  'personIds',
  'hasPeople',
  'tagIds',
  'hasTags',
  'localDateTime',
  'country',
  'city',
  'make',
  'model',
  'lensModel',
  'albumIds',
  'hasAlbums',
] as const satisfies (keyof SearchFilter)[];

export type PageFilterField = (typeof PAGE_FILTER_FIELDS)[number];
export type PageFilter = Pick<SearchFilter, PageFilterField>;

/** Drop conditions that do not filter anything, so equal filters have the same shape */
export const cleanPageFilter = (filter: PageFilter): PageFilter => {
  const result: Record<string, unknown> = {};
  const conditions: Record<string, unknown> = pick(filter, PAGE_FILTER_FIELDS);
  for (const [field, condition] of Object.entries(conditions)) {
    if (!isPlainObject(condition)) {
      continue;
    }
    const values = omitBy(
      condition as object,
      (value: unknown) => value === undefined || (isArray(value) && value.length === 0),
    );
    if (!isEmpty(values)) {
      result[field] = values;
    }
  }
  // pick() keeps the order of PAGE_FILTER_FIELDS, so this is also a stable order
  return result as PageFilter;
};

export const isPageFilterEmpty = (filter: PageFilter) => Object.keys(cleanPageFilter(filter)).length === 0;

export const serializePageFilter = (filter: PageFilter) => {
  const cleaned = cleanPageFilter(filter);
  return Object.keys(cleaned).length === 0 ? undefined : JSON.stringify(cleaned);
};

export const parsePageFilter = (value: string | null | undefined): PageFilter => {
  if (!value) {
    return {};
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    return isPlainObject(parsed) ? cleanPageFilter(parsed as PageFilter) : {};
  } catch {
    return {};
  }
};

type NavigationSide = {
  url: URL;
  params?: Record<string, string> | null;
  route?: { id?: string | null } | null;
} | null;

/** Whether a navigation only changes the filter of the page it is on */
export const isPageFilterNavigation = (from: NavigationSide, to: NavigationSide) => {
  if (!from || !to || from.route?.id !== to.route?.id || !isEqual(from.params, to.params)) {
    return false;
  }
  if (from.url.searchParams.get(PAGE_FILTER_PARAM) === to.url.searchParams.get(PAGE_FILTER_PARAM)) {
    return false;
  }
  const rest = [from.url, to.url].map(({ searchParams }) => {
    const params = new URLSearchParams(searchParams);
    params.delete(PAGE_FILTER_PARAM);
    // the asset to scroll to belongs to the filter it was opened with
    params.delete('at');
    return params.toString();
  });
  return rest[0] === rest[1];
};
