import { Route } from '#lib/route.ts';
import type { PageFilter } from '#lib/utils/page-filter.ts';
import { normalizeSearchString } from '#lib/utils/string-utils.ts';
import type { AlbumResponseDto, IdsFilter, PersonResponseDto, StringFilterNullable, TagResponseDto } from '@immich/sdk';
import { union, without } from 'lodash-es';

/** How many suggestions of a kind are shown */
export const MAX_SUGGESTIONS = 4;

export type SearchSuggestion = { key: string; label: string; detail?: string } & (
  | { type: 'person'; person: PersonResponseDto }
  | { type: 'album'; album: AlbumResponseDto }
  | { type: 'tag'; tag: TagResponseDto }
  | { type: 'city' | 'country' }
);

/** 0 = starts with the text, 1 = a word in it does, 2 = contains it, undefined = no match; accents and case are ignored */
export const getMatchRank = (value: string | null | undefined, text: string) => {
  const query = normalizeSearchString(text);
  const candidate = normalizeSearchString(value ?? '');
  if (!query || !candidate) {
    return undefined;
  }
  const index = candidate.indexOf(query);
  if (index <= 0) {
    return index === 0 ? 0 : undefined;
  }
  return candidate.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(query)) ||
    /[^\p{L}\p{N}]/u.test(candidate[index - 1])
    ? 1
    : 2;
};

const rankBy = <T>(items: T[], text: string, getName: (item: T) => string | null) =>
  items
    .map((item) => ({ item, name: getName(item) ?? '', rank: getMatchRank(getName(item), text) }))
    .filter((match): match is typeof match & { rank: number } => match.rank !== undefined)
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ item }) => item);

export const suggestPeople = (people: PersonResponseDto[], text: string): SearchSuggestion[] =>
  rankBy(people, text, ({ name }) => name).map((person) => ({
    type: 'person',
    key: `person-${person.id}`,
    label: person.name ?? '',
    person,
  }));

export const suggestAlbums = (albums: AlbumResponseDto[], text: string): SearchSuggestion[] =>
  rankBy(albums, text, ({ albumName }) => albumName).map((album) => ({
    type: 'album',
    key: `album-${album.id}`,
    label: album.albumName,
    album,
  }));

export const suggestTags = (tags: TagResponseDto[], text: string): SearchSuggestion[] =>
  // a text with a slash looks for a path
  rankBy(tags, text, ({ name, value }) => (text.includes('/') ? value : name)).map((tag) => ({
    type: 'tag',
    key: `tag-${tag.id}`,
    label: tag.name,
    detail: tag.value.includes('/') ? tag.value.slice(0, tag.value.lastIndexOf('/')) : undefined,
    tag,
  }));

export const suggestPlaces = (
  { cities, countries }: { cities: Array<string | null>; countries: Array<string | null> },
  text: string,
): SearchSuggestion[] => {
  const places = [
    ...countries.map((name) => ({ type: 'country' as const, name })),
    ...cities.map((name) => ({ type: 'city' as const, name })),
  ];
  return rankBy(places, text, ({ name }) => name).map(({ type, name }) => ({
    type,
    key: `${type}-${name}`,
    label: name ?? '',
  }));
};

/** The page of a suggestion; a place has none of its own, so it is searched for */
export const getSuggestionRoute = (suggestion: SearchSuggestion) => {
  switch (suggestion.type) {
    case 'person': {
      return Route.viewPerson(suggestion.person);
    }
    case 'album': {
      return Route.viewAlbum(suggestion.album);
    }
    case 'tag': {
      return Route.tags({ path: suggestion.tag.value });
    }
    default: {
      return Route.search({ [suggestion.type]: suggestion.label });
    }
  }
};

const addId = (condition: IdsFilter = {}, id: string): IdsFilter => ({
  ...condition,
  // once all of the ids have to match, a new one has to as well
  ...(condition.all?.length ? { all: union(condition.all, [id]) } : { any: union(condition.any, [id]) }),
  none: without(condition.none, id),
});

const addValue = ({ eq, in: values }: StringFilterNullable = {}, value: string): StringFilterNullable => ({
  in: union(values, eq ? [eq] : [], [value]),
});

/** The conditions of a page filter that change when it is narrowed to a suggestion */
export const getSuggestionFilter = (filter: PageFilter, suggestion: SearchSuggestion): PageFilter => {
  switch (suggestion.type) {
    case 'person': {
      return { personIds: addId(filter.personIds, suggestion.person.id) };
    }
    case 'album': {
      return { albumIds: addId(filter.albumIds, suggestion.album.id) };
    }
    case 'tag': {
      return { tagIds: addId(filter.tagIds, suggestion.tag.id) };
    }
    default: {
      return { [suggestion.type]: addValue(filter[suggestion.type], suggestion.label) };
    }
  }
};
