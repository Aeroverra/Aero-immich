import { cleanPageFilter } from '#lib/utils/page-filter.ts';
import {
  filterMenus,
  getFacetFilter,
  searchOptions,
  setMatchMode,
  toggleId,
  togglePresence,
  toggleText,
} from './filter-menus.ts';

const people = filterMenus.find(({ name }) => name === 'people')!;

describe('filter menus', () => {
  it('moves an id between showing and leaving out', () => {
    const included = toggleId({}, 'personIds', 'a', 'include');
    expect(cleanPageFilter(included)).toEqual({ personIds: { any: ['a'] } });

    const excluded = toggleId(included, 'personIds', 'a', 'exclude');
    expect(cleanPageFilter(excluded)).toEqual({ personIds: { none: ['a'] } });

    expect(cleanPageFilter(toggleId(excluded, 'personIds', 'a', 'exclude'))).toEqual({});
  });

  it('keeps the match mode when more ids are picked', () => {
    const filter = setMatchMode({ tagIds: { any: ['a', 'b'], none: ['c'] } }, 'tagIds', 'all');
    expect(filter).toEqual({ tagIds: { all: ['a', 'b'], none: ['c'] } });
    expect(toggleId(filter, 'tagIds', 'd', 'include')).toEqual({ tagIds: { all: ['a', 'b', 'd'], none: ['c'] } });
  });

  it('does not combine a person with no people', () => {
    const none = togglePresence({ personIds: { any: ['a'] } }, 'personIds', false);
    expect(cleanPageFilter(none)).toEqual({ hasPeople: { eq: false } });
    expect(cleanPageFilter(toggleId(none, 'personIds', 'a', 'include'))).toEqual({ personIds: { any: ['a'] } });
    expect(cleanPageFilter(togglePresence(none, 'personIds', false))).toEqual({});
  });

  it('shows a city or a country, and leaves out cities of a country', () => {
    const city = toggleText({ country: { in: ['Spain'] } }, 'city', 'Paris', 'include');
    expect(cleanPageFilter(city)).toEqual({ city: { in: ['Paris'] } });

    const withoutCity = toggleText({ country: { in: ['Spain'] } }, 'city', 'Madrid', 'exclude');
    expect(cleanPageFilter(withoutCity)).toEqual({ country: { in: ['Spain'] }, city: { notIn: ['Madrid'] } });
  });

  it('reads single values too', () => {
    expect(cleanPageFilter(toggleText({ model: { eq: 'A' } }, 'model', 'B', 'include'))).toEqual({
      model: { in: ['A', 'B'] },
    });
  });

  it('counts the options of a menu without its own conditions, unless all have to match', () => {
    const filter = { personIds: { any: ['a'] }, isFavorite: { eq: true } };
    expect(getFacetFilter(filter, people)).toEqual({ isFavorite: { eq: true } });
    expect(getFacetFilter({ personIds: { all: ['a'] } }, people)).toEqual({ personIds: { all: ['a'] } });
  });

  it('finds options by any word, without accents', () => {
    const options = [{ label: 'Málaga', description: 'Spain' }, { label: 'Paris' }];
    expect(searchOptions(options, 'malaga')).toEqual([options[0]]);
    expect(searchOptions(options, 'spa mal')).toEqual([options[0]]);
    expect(searchOptions(options, '')).toEqual(options);
  });
});
