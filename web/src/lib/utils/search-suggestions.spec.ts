import {
  getMatchRank,
  getSuggestionFilter,
  getSuggestionRoute,
  suggestPeople,
  suggestPlaces,
  suggestTags,
  type SearchSuggestion,
} from '#lib/utils/search-suggestions.ts';
import type { PersonResponseDto, TagResponseDto } from '@immich/sdk';
import { describe, expect, it } from 'vitest';

const person = (name: string) => ({ id: name, name }) as PersonResponseDto;
const tag = (value: string) => ({ id: value, name: value.split('/').at(-1), value }) as TagResponseDto;
const labels = (suggestions: SearchSuggestion[]) => suggestions.map(({ label }) => label);

describe('getMatchRank', () => {
  it('ignores accents and case', () => {
    expect(getMatchRank('Málaga', 'mala')).toBe(0);
    expect(getMatchRank('Malaga', 'MÁLA')).toBe(0);
  });

  it('ranks the start, then a word, then anywhere', () => {
    expect(getMatchRank('New York', 'new')).toBe(0);
    expect(getMatchRank('New York', 'yo')).toBe(1);
    expect(getMatchRank('New York', 'ork')).toBe(2);
    expect(getMatchRank('New York', 'paris')).toBeUndefined();
  });

  it('matches nothing without a text or a name', () => {
    expect(getMatchRank('New York', ' ')).toBeUndefined();
    expect(getMatchRank(null, 'a')).toBeUndefined();
  });
});

it('puts prefix matches first and shows four at most', () => {
  const people = ['Diana', 'Mary Ann', 'Ann', 'Anna', 'Joanna', 'Hannah', ''].map((name) => person(name));
  expect(labels(suggestPeople(people, 'an'))).toEqual(['Ann', 'Anna', 'Mary Ann', 'Diana']);
});

it('names the parents of a tag, and finds a tag by path', () => {
  const tags = [tag('Travel/Spain'), tag('Spanish'), tag('Travel')];
  expect(suggestTags(tags, 'spa').map(({ label, detail }) => [label, detail])).toEqual([
    ['Spain', 'Travel'],
    ['Spanish', undefined],
  ]);
  expect(labels(suggestTags(tags, 'travel/s'))).toEqual(['Spain']);
});

it('finds cities and countries', () => {
  const places = suggestPlaces({ cities: ['Granada', 'Madrid', null], countries: ['Grenada', 'Spain'] }, 'gr');
  expect(places.map(({ type, label }) => [type, label])).toEqual([
    ['city', 'Granada'],
    ['country', 'Grenada'],
  ]);
  expect(getSuggestionRoute(places[0])).toBe(`/search?query=${encodeURIComponent('{"city":"Granada"}')}`);
});

describe('getSuggestionFilter', () => {
  const [ann] = suggestPeople([person('Ann')], 'ann');
  const [madrid] = suggestPlaces({ cities: ['Madrid'], countries: [] }, 'mad');

  it('adds to what is already picked', () => {
    expect(getSuggestionFilter({}, ann)).toEqual({ personIds: { any: ['Ann'], none: [] } });
    expect(getSuggestionFilter({ personIds: { any: ['Bob'], none: ['Ann', 'Eve'] } }, ann)).toEqual({
      personIds: { any: ['Bob', 'Ann'], none: ['Eve'] },
    });
    expect(getSuggestionFilter({ personIds: { all: ['Bob'] } }, ann)).toEqual({
      personIds: { all: ['Bob', 'Ann'], none: [] },
    });
  });

  it('collects places', () => {
    expect(getSuggestionFilter({}, madrid)).toEqual({ city: { in: ['Madrid'] } });
    expect(getSuggestionFilter({ city: { eq: 'Paris' } }, madrid)).toEqual({ city: { in: ['Paris', 'Madrid'] } });
  });
});
