import { getCameraName } from '#lib/utils/camera-utils.ts';
import type { PageFilter } from '#lib/utils/page-filter.ts';
import { AssetTypeEnum } from '@immich/sdk';
import type { MessageFormatter } from 'svelte-i18n';
import { formatDates, getFilterDates } from './filter-dates.ts';
import { getIds, getMatchMode, getTexts, type FilterMenuName, type IdField, type TextField } from './filter-menus.ts';

type Context = {
  $t: MessageFormatter;
  locale: string | undefined;
  getName: (field: IdField, id: string) => string | undefined;
};

/** What a menu filters by, short enough for a chip; undefined when it does not filter */
export const getFilterSummary = (menu: FilterMenuName, filter: PageFilter, { $t, locale, getName }: Context) => {
  const join = (names: string[], type: 'conjunction' | 'disjunction') =>
    new Intl.ListFormat(locale, { type }).format(names);
  const shorten = (names: string[], type: 'conjunction' | 'disjunction') =>
    names.length > 2 ? `${names[0]} +${names.length - 1}` : join(names, type);
  const combine = (lists: { include: string[]; exclude: string[] }, type: 'conjunction' | 'disjunction') =>
    [
      lists.include.length > 0 ? shorten(lists.include, type) : undefined,
      lists.exclude.length > 0
        ? $t('page_filter_without', { values: { names: shorten(lists.exclude, 'disjunction') } })
        : undefined,
    ].filter((text) => text !== undefined);

  const ids = (field: IdField) => {
    const { include, exclude } = getIds(filter, field);
    const name = (id: string) => getName(field, id)?.split('/').at(-1) ?? '…';
    return combine(
      { include: include.map((id) => name(id)), exclude: exclude.map((id) => name(id)) },
      getMatchMode(filter, field) === 'all' ? 'conjunction' : 'disjunction',
    );
  };
  const texts = (field: TextField) => combine(getTexts(filter, field), 'disjunction');
  const presence = (value: boolean | undefined, yes: string, no: string) =>
    value === undefined ? [] : [value ? yes : no];

  const parts = (() => {
    switch (menu) {
      case 'people': {
        return [
          ...presence(filter.hasPeople?.eq, $t('search_filter_with_people'), $t('search_filter_no_people')),
          ...ids('personIds'),
        ];
      }
      case 'tags': {
        return [...presence(filter.hasTags?.eq, $t('page_filter_with_tags'), $t('untagged')), ...ids('tagIds')];
      }
      case 'date': {
        const dates = getFilterDates(filter);
        const text = formatDates(dates, locale);
        if (typeof text === 'string') {
          return [text];
        }
        const { start, end } = text;
        if (start && end) {
          return [start === end ? start : $t('search_filter_date_interval', { values: { start, end } })];
        }
        return start
          ? [$t('page_filter_since', { values: { date: start } })]
          : end
            ? [$t('page_filter_until', { values: { date: end } })]
            : [];
      }
      case 'type': {
        return filter.type?.eq ? [$t(filter.type.eq === AssetTypeEnum.Video ? 'videos' : 'photos')] : [];
      }
      case 'places': {
        return [...texts('city'), ...texts('country')];
      }
      case 'camera': {
        const makes = getTexts(filter, 'make');
        const models = getTexts(filter, 'model');
        // one camera, as the details of a photo set it
        if (makes.include.length === 1 && models.include.length === 1) {
          return [getCameraName(makes.include[0], models.include[0]), ...texts('lensModel')];
        }
        return [...texts('make'), ...texts('model'), ...texts('lensModel')];
      }
      case 'rating': {
        if (filter.rating?.eq === null) {
          return [$t('rating_count', { values: { count: 0 } })];
        }
        return filter.rating?.gte ? [$t('page_filter_rating_at_least', { values: { count: filter.rating.gte } })] : [];
      }
      case 'favorites': {
        return presence(filter.isFavorite?.eq, $t('favorites'), $t('page_filter_not_favorites'));
      }
      case 'albums': {
        return presence(filter.hasAlbums?.eq, $t('page_filter_in_album'), $t('not_in_any_album'));
      }
    }
  })();

  return parts.length > 0 ? parts.join(', ') : undefined;
};
