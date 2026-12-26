import type { PageFilter, PageFilterField } from '#lib/utils/page-filter.ts';
import type { StringFilterNullable, TimelineFacet } from '@immich/sdk';
import {
  mdiAccountOutline,
  mdiCalendarBlankOutline,
  mdiCameraOutline,
  mdiHeartOutline,
  mdiImageAlbum,
  mdiImageMultipleOutline,
  mdiMapMarkerOutline,
  mdiStarOutline,
  mdiTagMultipleOutline,
} from '@mdi/js';
import type { Translations } from 'svelte-i18n';

export type FilterMenuName =
  'people' | 'tags' | 'date' | 'type' | 'places' | 'camera' | 'rating' | 'favorites' | 'albums';

export type FilterSide = 'include' | 'exclude';

export type FilterMenuItem = {
  name: FilterMenuName;
  title: Translations;
  icon: string;
  /** the conditions the menu sets, all of them are removed when it is cleared */
  fields: PageFilterField[];
};

export const filterMenus: FilterMenuItem[] = [
  { name: 'people', title: 'people', icon: mdiAccountOutline, fields: ['personIds', 'hasPeople'] },
  { name: 'tags', title: 'tags', icon: mdiTagMultipleOutline, fields: ['tagIds', 'hasTags'] },
  { name: 'date', title: 'date', icon: mdiCalendarBlankOutline, fields: ['localDateTime'] },
  { name: 'type', title: 'type', icon: mdiImageMultipleOutline, fields: ['type'] },
  { name: 'places', title: 'places', icon: mdiMapMarkerOutline, fields: ['city', 'country'] },
  { name: 'camera', title: 'camera', icon: mdiCameraOutline, fields: ['make', 'model', 'lensModel'] },
  { name: 'rating', title: 'rating', icon: mdiStarOutline, fields: ['rating'] },
  { name: 'favorites', title: 'favorites', icon: mdiHeartOutline, fields: ['isFavorite'] },
  { name: 'albums', title: 'albums', icon: mdiImageAlbum, fields: ['albumIds', 'hasAlbums'] },
];

export type IdField = 'personIds' | 'tagIds' | 'albumIds';
export type TextField = 'city' | 'country' | 'make' | 'model' | 'lensModel';
export type MatchMode = 'any' | 'all';

/** "has none at all" next to the ids of the same kind */
const presenceFields = { personIds: 'hasPeople', tagIds: 'hasTags', albumIds: 'hasAlbums' } as const;

export const getMatchMode = (filter: PageFilter, field: IdField): MatchMode => (filter[field]?.all ? 'all' : 'any');

export const getIds = (filter: PageFilter, field: IdField) => {
  const ids = filter[field];
  return { include: [...new Set([...(ids?.any ?? []), ...(ids?.all ?? [])])], exclude: ids?.none ?? [] };
};

const asList = (values: string[] | undefined, value: string | null | undefined) =>
  values ?? (typeof value === 'string' ? [value] : []);

export const getTexts = (filter: PageFilter, field: TextField) => {
  const condition: StringFilterNullable = filter[field] ?? {};
  return { include: asList(condition.in, condition.eq), exclude: asList(condition.notIn, condition.ne) };
};

const toggle = (lists: Record<FilterSide, string[]>, value: string, side: FilterSide): Record<FilterSide, string[]> => {
  const other = side === 'include' ? 'exclude' : 'include';
  const isSet = lists[side].includes(value);
  return {
    [side]: isSet ? lists[side].filter((item) => item !== value) : [...lists[side], value],
    [other]: lists[other].filter((item) => item !== value),
  } as Record<FilterSide, string[]>;
};

/** Add an id to the ones to show or to leave out, or take it away when it is already there */
export const toggleId = (filter: PageFilter, field: IdField, id: string, side: FilterSide): PageFilter => {
  const { include, exclude } = toggle(getIds(filter, field), id, side);
  const mode = getMatchMode(filter, field);
  const next = { ...filter, [field]: { [mode]: include, none: exclude } };
  // nothing can have this person and no people at all
  if (include.length > 0) {
    delete next[presenceFields[field]];
  }
  return next;
};

export const setMatchMode = (filter: PageFilter, field: IdField, mode: MatchMode): PageFilter => {
  const { include, exclude } = getIds(filter, field);
  return { ...filter, [field]: { [mode]: include, none: exclude } };
};

export const togglePresence = (filter: PageFilter, field: IdField, value: boolean): PageFilter => {
  const presence = presenceFields[field];
  if (filter[presence]?.eq === value) {
    return { ...filter, [presence]: undefined };
  }
  return { ...filter, [presence]: { eq: value }, ...(!value && { [field]: undefined }) };
};

export const toggleText = (filter: PageFilter, field: TextField, value: string, side: FilterSide): PageFilter => {
  const { include, exclude } = toggle(getTexts(filter, field), value, side);
  const next = { ...filter, [field]: { in: include, notIn: exclude } };
  // a city and a country to show would have to match both, the last pick wins
  if (include.length > 0 && (field === 'city' || field === 'country')) {
    const other = field === 'city' ? 'country' : 'city';
    next[other] = { notIn: getTexts(filter, other).exclude };
  }
  return next;
};

/**
The filter to count the options of a facet with: the options of one menu widen each other, so its own conditions do not
count. When all picked ids have to match they narrow each other down instead, so they stay.
*/
export const getFacetFilter = (filter: PageFilter, menu: FilterMenuItem): PageFilter => {
  const result = { ...filter };
  for (const field of menu.fields) {
    const matchesAll = (field === 'personIds' || field === 'tagIds') && getMatchMode(filter, field) === 'all';
    if (!matchesAll) {
      delete result[field];
    }
  }
  return result;
};

export type FilterOptionItem = {
  key: string;
  /** missing for an option that has no such value, e.g. the unnamed */
  label: string;
  description?: string;
  count?: number;
  side?: FilterSide;
  depth?: number;
  facet?: TimelineFacet;
};

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase();

export const searchOptions = <T extends { label: string; description?: string }>(options: T[], query: string) => {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return options.filter((option) => {
    const text = normalize(`${option.label} ${option.description ?? ''}`);
    return words.every((word) => text.includes(word));
  });
};
