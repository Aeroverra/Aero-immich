import { queryClient } from '#lib/queries/client.ts';
import { getPersonSuggestionStatisticsQuery } from '#lib/queries/person-suggestion.query.ts';
import { getPersonQuery, getPersonStatisticsQuery } from '#lib/queries/person.query.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { getPersonName } from '#lib/utils/person.ts';
import { noop } from 'lodash-es';
import type { PageLoad } from './$types';

export const load = (async ({ params, url }) => {
  await authenticate(url);

  const [person] = await Promise.all([
    queryClient.query({ ...getPersonQuery(params.personId), staleTime: 0 }),
    queryClient.query({ ...getPersonStatisticsQuery(params.personId), staleTime: 0 }),
    // the questions are a nice to have: the page works without their count
    queryClient
      .query({ ...getPersonSuggestionStatisticsQuery({ personId: params.personId }), staleTime: 0 })
      .catch(noop),
  ]);
  const $t = await getFormatter();

  return {
    meta: {
      title: getPersonName($t, person) || $t('person'),
    },
  };
}) satisfies PageLoad;
