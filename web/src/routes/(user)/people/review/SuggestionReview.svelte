<script lang="ts">
  import { Route } from '#lib/route.ts';
  import { getFaceThumbnailUrl } from '#lib/utils.ts';
  import type { PersonResponseDto } from '@immich/sdk';
  import { Button, Icon, LoadingSpinner } from '@immich/ui';
  import { mdiAccountQuestionOutline, mdiArrowLeft, mdiMagnify } from '@mdi/js';
  import type { ComponentProps } from 'svelte';
  import { t } from 'svelte-i18n';
  import SuggestionAnswers from './SuggestionAnswers.svelte';
  import SuggestionQuestion from './SuggestionQuestion.svelte';
  import type { SuggestionQueue } from './suggestion-queue.svelte.ts';

  interface Props {
    queue: SuggestionQueue;
    /** set when only the questions about one person are asked */
    person?: PersonResponseDto;
    keyHints?: ComponentProps<typeof SuggestionQuestion>['keyHints'];
  }

  let { queue, person, keyHints }: Props = $props();

  const personName = $derived(person?.name || $t('same_person_unknown'));

  // the next question's faces load while this one is answered
  $effect(() => {
    const next = queue.questions[1];
    for (const face of [...(next?.candidate.faces ?? []), ...(next?.target.faces ?? [])]) {
      const image = new Image();
      image.src = getFaceThumbnailUrl(face);
    }
  });
</script>

{#if queue.current}
  <SuggestionQuestion
    suggestion={queue.current}
    busy={queue.busy}
    {keyHints}
    onAnswer={(...args) => queue.answer(...args)}
  />
  <p class="text-center text-sm text-gray-600 dark:text-gray-400" data-testid="suggestion-left">
    {$t('same_person_questions_left', { values: { count: queue.total } })}
  </p>
{:else}
  <div class="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center" data-testid="suggestion-empty">
    <Icon icon={mdiAccountQuestionOutline} size="3.5em" />
    {#if person}
      <p class="text-2xl font-medium">{$t('same_person_no_questions_about', { values: { name: personName } })}</p>
      <div class="flex flex-wrap justify-center gap-2">
        <Button href={Route.viewPerson(person)} variant="outline" color="secondary" leadingIcon={mdiArrowLeft}>
          {$t('same_person_back_to_person', { values: { name: personName } })}
        </Button>
        <Button href={Route.peopleSuggestions()}>{$t('same_person_all_questions')}</Button>
      </div>
    {:else}
      <p class="text-2xl font-medium">{$t('same_person_no_questions')}</p>
      <p class="max-w-md text-sm text-gray-600 dark:text-gray-400">
        {$t('same_person_no_questions_description')}
      </p>
    {/if}
    {#if person}
      <!-- looking for more works out the questions about everyone; the full list is one click away -->
    {:else if queue.isLooking}
      <div class="flex items-center gap-2 text-sm" data-testid="suggestion-looking">
        <LoadingSpinner />
        <span>{$t('same_person_looking')}</span>
      </div>
    {:else}
      <Button leadingIcon={mdiMagnify} onclick={() => queue.lookForMore()} data-testid="suggestion-look">
        {$t('same_person_look_for_more')}
      </Button>
    {/if}
  </div>
{/if}

{#if queue.answers.length > 0}
  <SuggestionAnswers answers={queue.answers} busy={queue.busy} onUndo={(answer) => queue.undo(answer)} />
{/if}
