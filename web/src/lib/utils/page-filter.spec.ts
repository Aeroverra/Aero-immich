import { isPageFilterNavigation, parsePageFilter, serializePageFilter } from '#lib/utils/page-filter.ts';
import { AssetTypeEnum } from '@immich/sdk';

const side = (path: string, params: Record<string, string> = {}, id = '/(user)/photos') => ({
  url: new URL(path, 'http://localhost'),
  params,
  route: { id },
});

describe('page filter', () => {
  it('drops conditions that filter nothing', () => {
    expect(serializePageFilter({ personIds: { any: [], none: [] }, hasTags: undefined })).toBeUndefined();
    expect(serializePageFilter({ personIds: { any: ['1'], none: [] } })).toBe('{"personIds":{"any":["1"]}}');
  });

  it('keeps null, which stands for a missing value', () => {
    expect(serializePageFilter({ rating: { eq: null } })).toBe('{"rating":{"eq":null}}');
  });

  it('writes equal filters the same way', () => {
    expect(serializePageFilter({ isFavorite: { eq: true }, type: { eq: AssetTypeEnum.Video } })).toBe(
      serializePageFilter({ type: { eq: AssetTypeEnum.Video }, isFavorite: { eq: true } }),
    );
  });

  it.each([null, undefined, '', '{broken', '[]', '"text"', '{"visibility":{"eq":"locked"}}', '{"type":"VIDEO"}'])(
    'reads %s as no filter',
    (value) => {
      expect(parsePageFilter(value)).toEqual({});
    },
  );

  it('recognizes a navigation that only changes the filter', () => {
    const filter = '/photos?filter=%7B%7D';
    expect(isPageFilterNavigation(side('/photos'), side(filter))).toBe(true);
    expect(isPageFilterNavigation(side('/photos?at=1'), side(filter))).toBe(true);
    expect(isPageFilterNavigation(side(filter), side(filter))).toBe(false);
    expect(isPageFilterNavigation(side('/photos?path=a'), side(`${filter}&path=b`))).toBe(false);
    expect(isPageFilterNavigation(side(filter), side('/photos/1', { assetId: '1' }))).toBe(false);
    expect(isPageFilterNavigation(side('/photos'), side(filter, {}, '/(user)/archive'))).toBe(false);
    expect(isPageFilterNavigation(null, side(filter))).toBe(false);
  });
});
