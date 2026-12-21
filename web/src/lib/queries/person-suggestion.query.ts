import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import {
  answerPersonSuggestion,
  getPersonSuggestionAnswers,
  getPersonSuggestionStatistics,
  getPersonSuggestions,
  refreshPersonSuggestions,
  undoPersonSuggestionAnswer,
} from '@immich/sdk';
import { queryOptions } from '@tanstack/svelte-query';

type GetPersonSuggestionsParams = Parameters<typeof getPersonSuggestions>[0];
type GetPersonSuggestionAnswersParams = Parameters<typeof getPersonSuggestionAnswers>[0];
type GetPersonSuggestionStatisticsParams = Parameters<typeof getPersonSuggestionStatistics>[0];

const invalidatePeople = () => queryClient.invalidateQueries({ queryKey: QueryKeys.people() });

export const getPersonSuggestionsQuery = (params: GetPersonSuggestionsParams) =>
  queryOptions({
    queryKey: QueryKeys.personSuggestions(params),
    queryFn: ({ signal }) => getPersonSuggestions(params, { signal }),
  });

export const getPersonSuggestionAnswersQuery = (params: GetPersonSuggestionAnswersParams) =>
  queryOptions({
    queryKey: QueryKeys.personSuggestionAnswers(params),
    queryFn: ({ signal }) => getPersonSuggestionAnswers(params, { signal }),
  });

export const getPersonSuggestionStatisticsQuery = (params: GetPersonSuggestionStatisticsParams) =>
  queryOptions({
    queryKey: QueryKeys.personSuggestionStatistics(params),
    queryFn: ({ signal }) => getPersonSuggestionStatistics(params, { signal }),
  });

export const answerPersonSuggestionMutation = () => asMutation(answerPersonSuggestion, { onSuccess: invalidatePeople });

export const undoPersonSuggestionAnswerMutation = () =>
  asMutation(undoPersonSuggestionAnswer, { onSuccess: invalidatePeople });

export const refreshPersonSuggestionsMutation = () => asMutation(refreshPersonSuggestions);
