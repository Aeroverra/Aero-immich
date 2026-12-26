import { executeMutation, queryClient, readPreloadedQuery } from '#lib/queries/client.ts';
import {
  answerPersonSuggestionMutation,
  getPersonSuggestionAnswersQuery,
  getPersonSuggestionStatisticsQuery,
  getPersonSuggestionsQuery,
  refreshPersonSuggestionsMutation,
  undoPersonSuggestionAnswerMutation,
} from '#lib/queries/person-suggestion.query.ts';
import { mergePeopleMutation } from '#lib/queries/person.query.ts';
import { handleError } from '#lib/utils/handle-error.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { PersonResponseDto, PersonSuggestionAnswer, PersonSuggestionResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';

/**
The "same person?" questions that are open, and the last answers.
It keeps its own list from the preloaded queries on: answers take questions off it and undo puts them back.
*/
export class SuggestionQueue {
  #personId?: string;
  #lookTimer?: ReturnType<typeof setTimeout>;

  questions = $state.raw<PersonSuggestionResponseDto[]>([]);
  answers = $state.raw<PersonSuggestionResponseDto[]>([]);
  total = $state(0);
  busy = $state(false);
  isLooking = $state(false);

  /** `personId` keeps it to the questions about one person */
  constructor(personId?: string) {
    this.#personId = personId;
    const { suggestions, total } = readPreloadedQuery(getPersonSuggestionsQuery({ size: 10, personId }));
    this.questions = suggestions;
    this.total = total;
    this.answers = readPreloadedQuery(getPersonSuggestionAnswersQuery({ size: 10 }));
  }

  get current(): PersonSuggestionResponseDto | undefined {
    return this.questions[0];
  }

  async answer(answer: PersonSuggestionAnswer, name?: string, existing?: PersonResponseDto) {
    const suggestion = this.current;
    if (!suggestion || this.busy) {
      return;
    }

    this.busy = true;
    const translate = await getFormatter();
    try {
      // a name that already belongs to someone means the merged person goes into them
      const answered = await executeMutation(
        () => answerPersonSuggestionMutation(),
        [{ id: suggestion.id, personSuggestionAnswerDto: { answer, name: existing ? undefined : name } }],
      );
      if (!answered) {
        return;
      }

      if (existing && answered.target.person && existing.id !== answered.target.person.id) {
        await executeMutation(
          () => mergePeopleMutation(),
          [{ mergePersonDto: { ids: [existing.id, answered.target.person.id] } }],
        );
      }

      this.answers = [answered, ...this.answers.filter(({ id }) => id !== answered.id)].slice(0, 10);
      this.questions = this.questions.filter(({ id }) => id !== suggestion.id);
      this.total = Math.max(0, this.total - 1);
      await this.#refill();
      if (!this.current) {
        toastManager.primary(translate('same_person_done'));
      }
    } catch (error) {
      handleError(error, translate('errors.something_went_wrong'));
    } finally {
      this.busy = false;
    }
  }

  async undo(answer?: PersonSuggestionResponseDto) {
    const target = answer ?? this.answers[0];
    if (!target || this.busy) {
      return;
    }

    this.busy = true;
    const translate = await getFormatter();
    try {
      const reopened = await executeMutation(() => undoPersonSuggestionAnswerMutation(), [{ id: target.id }]);
      if (!reopened) {
        return;
      }

      this.answers = this.answers.filter(({ id }) => id !== reopened.id);
      this.questions = [reopened, ...this.questions.filter(({ id }) => id !== reopened.id)];
      this.total += 1;
      toastManager.primary(translate('same_person_undone'));
    } finally {
      this.busy = false;
    }
  }

  async lookForMore() {
    if (this.isLooking) {
      return;
    }

    this.isLooking = true;
    await executeMutation(() => refreshPersonSuggestionsMutation(), [], { onError: () => this.stopLooking() });
    if (!this.isLooking) {
      return;
    }

    // the search runs as a job; check back for a few minutes
    let attempts = 0;
    const check = async (): Promise<void> => {
      attempts++;
      try {
        const { pending } = await queryClient.query({
          ...getPersonSuggestionStatisticsQuery({ personId: this.#personId }),
          staleTime: 0,
        });
        if (pending > this.questions.length) {
          await this.#refill();
          this.stopLooking();
          return;
        }
      } catch {
        // try again next time
      }

      if (attempts < 36 && this.isLooking) {
        this.#lookTimer = setTimeout(() => void check(), 5000);
      } else {
        this.stopLooking();
      }
    };
    this.#lookTimer = setTimeout(() => void check(), 3000);
  }

  stopLooking() {
    clearTimeout(this.#lookTimer);
    this.isLooking = false;
  }

  async #refill() {
    if (this.questions.length >= 3) {
      return;
    }

    const response = await queryClient.query({
      ...getPersonSuggestionsQuery({ size: 10, personId: this.#personId }),
      staleTime: 0,
    });
    const added = response.suggestions.filter(({ id }) => this.questions.every((question) => question.id !== id));
    this.questions = [...this.questions, ...added];
    this.total = response.total;
  }
}
