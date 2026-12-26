import { QueryParameter } from '#lib/constants.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getPersonSuggestionStatisticsQuery } from '#lib/queries/person-suggestion.query.ts';
import { fetchFirstPeoplePage, getPetsQuery } from '#lib/queries/person.query.ts';
import type { PeopleFilter } from '#lib/types.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { noop } from 'lodash-es';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);

  const getBoolean = (key: QueryParameter) => {
    const value = url.searchParams.get(key);
    return value === null ? undefined : value === 'true';
  };

  const filter: PeopleFilter = {
    sharedById: url.searchParams.get(QueryParameter.SHARED_BY_ID) ?? undefined,
    sharedWithId: url.searchParams.get(QueryParameter.SHARED_WITH_ID) ?? undefined,
    isFavorite: getBoolean(QueryParameter.IS_FAVORITE),
    isHidden: getBoolean(QueryParameter.IS_HIDDEN),
    isPet: getBoolean(QueryParameter.IS_PET),
    name: url.searchParams.get(QueryParameter.SEARCHED_PEOPLE) ?? undefined,
  };
  await Promise.all([
    fetchFirstPeoplePage({ withHidden: true, ...filter }),
    // only decides whether pets can be filtered for
    queryClient.query({ ...getPetsQuery(), staleTime: 0 }).catch(noop),
    // the questions are a nice to have: the page works without their count
    queryClient.query({ ...getPersonSuggestionStatisticsQuery({}), staleTime: 0 }).catch(noop),
  ]);
  const $t = await getFormatter();

  return {
    filter,
    meta: {
      title: $t('people'),
    },
  };
}) satisfies PageLoad;
