import { getSearchTextTerm, pageFilterToSearchTerms } from '#lib/utils/page-filter-search.ts';
import { AssetTypeEnum } from '@immich/sdk';
import { describe, expect, it } from 'vitest';

describe('pageFilterToSearchTerms', () => {
  it('returns nothing for an empty filter', () => {
    expect(pageFilterToSearchTerms({})).toEqual({ terms: {}, dropped: [] });
  });

  it('turns the album, person or tag of the page into terms', () => {
    expect(pageFilterToSearchTerms({}, { albumId: 'album' }).terms).toEqual({ albumIds: ['album'] });
    expect(pageFilterToSearchTerms({}, { personId: 'person' }).terms).toEqual({ personIds: ['person'] });
    expect(pageFilterToSearchTerms({}, { tagId: 'tag' }).terms).toEqual({ tagIds: ['tag'] });
  });

  it('adds picked people to the person of the page', () => {
    expect(pageFilterToSearchTerms({ personIds: { any: ['b'], none: ['c'] } }, { personId: 'a' })).toEqual({
      terms: { personIds: ['a', 'b'], excludePersonIds: ['c'] },
      dropped: [],
    });
  });

  it('keeps ids that must all match, and the opposites', () => {
    expect(
      pageFilterToSearchTerms({ tagIds: { all: ['a', 'b'], none: ['c'] }, albumIds: { none: ['d', 'e'] } }),
    ).toEqual({
      terms: { tagIds: ['a', 'b'], excludeTagIds: ['c'], excludeAlbumIds: ['d', 'e'] },
      dropped: [],
    });
  });

  it('drops "any of" several ids, a search needs all of them', () => {
    expect(
      pageFilterToSearchTerms({ personIds: { any: ['a', 'b'], none: ['c'] }, tagIds: { any: ['d', 'e'] } }),
    ).toEqual({ terms: { excludePersonIds: ['c'] }, dropped: ['personIds', 'tagIds'] });
  });

  it('leaves out "any of" several ids that the page already guarantees', () => {
    expect(pageFilterToSearchTerms({ personIds: { any: ['a', 'b'] } }, { personId: 'a' })).toEqual({
      terms: { personIds: ['a'] },
      dropped: [],
    });
  });

  it('maps single values, unknown included', () => {
    expect(
      pageFilterToSearchTerms({
        type: { eq: AssetTypeEnum.Video },
        isFavorite: { eq: false },
        rating: { eq: null },
        city: { in: ['Madrid'] },
        country: { eq: 'Spain' },
        make: { eq: null },
        hasPeople: { eq: false },
      }),
    ).toEqual({
      terms: {
        type: AssetTypeEnum.Video,
        isFavorite: false,
        rating: null,
        city: 'Madrid',
        country: 'Spain',
        make: null,
        hasPeople: false,
      },
      dropped: [],
    });
  });

  it('drops several values, negations and ranges', () => {
    expect(
      pageFilterToSearchTerms({
        rating: { gte: 3 },
        city: { in: ['Madrid', 'Paris'] },
        country: { ne: 'Spain' },
        model: { eq: 'Pixel', notIn: ['X'] },
        lensModel: { notIn: ['Y'] },
      }),
    ).toEqual({ terms: {}, dropped: ['rating', 'country', 'city', 'model', 'lensModel'] });
  });

  it('makes exclusive dates inclusive', () => {
    expect(
      pageFilterToSearchTerms({
        localDateTime: { gte: '2024-01-01T00:00:00.000Z', lt: '2025-01-01T00:00:00.000Z' },
      }),
    ).toEqual({
      terms: { takenAfter: '2024-01-01T00:00:00.000Z', takenBefore: '2024-12-31T23:59:59.999Z' },
      dropped: [],
    });
    expect(pageFilterToSearchTerms({ localDateTime: { ne: '2024-01-01T00:00:00.000Z' } }).dropped).toEqual([
      'localDateTime',
    ]);
  });

  it('maps assets without any tag or album', () => {
    expect(pageFilterToSearchTerms({ hasTags: { eq: false }, hasAlbums: { eq: false } })).toEqual({
      terms: { tagIds: null, isNotInAlbum: true },
      dropped: [],
    });
  });

  it('drops tag and album presence that has no term', () => {
    expect(pageFilterToSearchTerms({ hasTags: { eq: true }, hasAlbums: { eq: true } })).toEqual({
      terms: {},
      dropped: ['hasTags', 'hasAlbums'],
    });
    expect(pageFilterToSearchTerms({ hasAlbums: { eq: true } }, { albumId: 'album' })).toEqual({
      terms: { albumIds: ['album'] },
      dropped: [],
    });
    expect(pageFilterToSearchTerms({ hasAlbums: { eq: false } }, { albumId: 'album' })).toEqual({
      terms: { albumIds: ['album'] },
      dropped: ['hasAlbums'],
    });
  });
});

it('puts the text in the term of the search type', () => {
  expect(getSearchTextTerm('smart', 'dog')).toEqual({ query: 'dog' });
  expect(getSearchTextTerm('metadata', 'dog')).toEqual({ originalFileName: 'dog' });
  expect(getSearchTextTerm('fullPath', ' /dog ')).toEqual({ originalPath: '/dog' });
  expect(getSearchTextTerm('ocr', 'dog')).toEqual({ ocr: 'dog' });
  expect(getSearchTextTerm('transcript', 'dog')).toEqual({ transcript: 'dog' });
  expect(getSearchTextTerm('description', 'dog')).toEqual({ description: 'dog' });
});
