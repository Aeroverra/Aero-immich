<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import { queryClient } from '#lib/queries/client.ts';
  import { getPersonQuery } from '#lib/queries/person.query.ts';
  import { Route } from '#lib/route.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { Button, shortcuts } from '@immich/ui';
  import { mdiArrowLeft, mdiUndo } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';
  import SuggestionReview from './SuggestionReview.svelte';
  import { SuggestionQueue } from './suggestion-queue.svelte.ts';

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();

  // when coming from a person's page, only the questions about that person
  const personId = $derived(data.personId);
  const person = $derived(personId ? queryClient.getQueryData(getPersonQuery(personId).queryKey) : undefined);
  const personName = $derived(person?.name || $t('same_person_unknown'));

  const queue = $derived(new SuggestionQueue(personId));

  $effect(() => {
    const current = queue;
    return () => current.stopLooking();
  });
</script>

<svelte:window
  {@attach shortcuts([
    { shortcut: { key: 'z' }, onShortcut: () => queue.undo() },
    { shortcut: { key: 'z', ctrl: true }, onShortcut: () => queue.undo() },
    { shortcut: { key: 'z', meta: true }, onShortcut: () => queue.undo() },
  ])}
/>

<UserPageLayout
  title={$t('same_person')}
  description={queue.total > 0 ? `(${queue.total.toLocaleString($locale)})` : undefined}
>
  {#snippet buttons()}
    <div class="flex items-center gap-1">
      <Button
        href={Route.people()}
        size="small"
        variant="ghost"
        color="secondary"
        leadingIcon={mdiArrowLeft}
        class="hidden sm:inline-flex"
      >
        {$t('people')}
      </Button>
      <Button
        size="small"
        variant="ghost"
        color="secondary"
        leadingIcon={mdiUndo}
        disabled={queue.busy || queue.answers.length === 0}
        onclick={() => queue.undo()}
        data-testid="suggestion-undo"
      >
        {$t('same_person_undo')}
      </Button>
    </div>
  {/snippet}

  <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 px-2 pt-2 pb-8 sm:px-4">
    {#if person}
      <div
        class="flex flex-wrap items-center justify-center gap-2 text-sm text-gray-600 dark:text-gray-400"
        data-testid="suggestion-filter"
      >
        <span>{$t('same_person_about', { values: { name: personName } })}</span>
        <Button href={Route.peopleSuggestions()} size="tiny" variant="outline" color="secondary">
          {$t('same_person_show_all')}
        </Button>
      </div>
    {/if}
    <SuggestionReview {queue} {person} />
  </div>
</UserPageLayout>
