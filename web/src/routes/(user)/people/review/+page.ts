import { QueryParameter } from '#lib/constants.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getPersonSuggestionAnswersQuery, getPersonSuggestionsQuery } from '#lib/queries/person-suggestion.query.ts';
import { getPersonQuery } from '#lib/queries/person.query.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { noop } from 'lodash-es';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);

  // only the questions about one person, when coming from that person's page
  const personId = url.searchParams.get(QueryParameter.PERSON_ID) ?? undefined;
  const [$t] = await Promise.all([
    getFormatter(),
    queryClient.query({ ...getPersonSuggestionsQuery({ size: 10, personId }), staleTime: 0 }),
    queryClient.query({ ...getPersonSuggestionAnswersQuery({ size: 10 }), staleTime: 0 }),
    personId ? queryClient.query(getPersonQuery(personId)).catch(noop) : undefined,
  ]);

  return {
    personId,
    meta: {
      title: $t('same_person'),
    },
  };
}) satisfies PageLoad;
