<script lang="ts">
  import ImageThumbnail from '#lib/components/assets/thumbnail/ImageThumbnail.svelte';
  import PeopleSelectionModal from '#lib/modals/PeopleSelectionModal.svelte';
  import { queryClient } from '#lib/queries/client.ts';
  import { getAllPeopleQuery, getPersonQuery } from '#lib/queries/person.query.ts';
  import { getPeopleThumbnailUrl } from '#lib/utils.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { getPersonName } from '#lib/utils/person.ts';
  import type { PersonResponseDto } from '@immich/sdk';
  import { Button, Icon, Label, LoadingSpinner, Text, modalManager } from '@immich/ui';
  import { mdiClose } from '@mdi/js';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';

  type Props = {
    label: string;
    description?: string;
    personIds: string[];
    array?: boolean;
  };

  let { array, label, description, personIds = $bindable([]) }: Props = $props();

  let people = $state<PersonResponseDto[]>();
  let unlistedPeople = $state<PersonResponseDto[]>([]);

  const listedIds = $derived(new Set((people ?? []).map(({ id }) => id)));
  const peopleById = $derived(new Map([...unlistedPeople, ...(people ?? [])].map((person) => [person.id, person])));

  const loadPeople = async () => {
    const pages: PersonResponseDto[] = [];

    for (let page = 1, hasNextPage = true; hasNextPage; page++) {
      const result = await queryClient.query({
        ...getAllPeopleQuery({ withHidden: true, page, size: 1000 }),
        staleTime: 0,
      });
      pages.push(...result.people);
      hasNextPage = result.hasNextPage ?? false;
    }

    return pages;
  };

  // a person without a face in any asset is not in the list of people, but can still be looked up
  const loadUnlistedPeople = async (listed: PersonResponseDto[]) => {
    const ids = new Set(listed.map(({ id }) => id));
    const found = await Promise.all(
      personIds.filter((id) => !ids.has(id)).map((id) => queryClient.query(getPersonQuery(id)).catch(() => undefined)),
    );

    return found.filter((person) => person !== undefined);
  };

  onMount(async () => {
    try {
      const listed = await loadPeople();
      unlistedPeople = await loadUnlistedPeople(listed);
      people = listed;
    } catch (error) {
      handleError(error, $t('errors.failed_to_get_people'));
      people = [];
    }
  });

  const onChoose = async () => {
    if (!people) {
      return;
    }

    const selected = await modalManager.show(PeopleSelectionModal, {
      title: $t('select_people'),
      people,
      selectedPeople: people.filter(({ id }) => personIds.includes(id)),
    });
    if (!selected) {
      return;
    }

    // people that cannot be chosen from the list stay until they are removed by hand
    const unlistedIds = personIds.filter((id) => !listedIds.has(id));
    const ids = [...unlistedIds, ...selected.map(({ id }) => id)];
    personIds = array ? ids : ids.slice(-1);
  };
</script>

<div class="flex flex-col gap-2">
  <div class="flex flex-col gap-0.5">
    <Label size="small" class="font-medium" {label} />
    {#if description}
      <Text color="muted" size="small">{description}</Text>
    {/if}
  </div>

  {#if !people}
    <LoadingSpinner />
  {:else}
    {#if personIds.length > 0}
      <div class="flex flex-wrap gap-2" data-testid="person-picker-selected">
        {#each personIds as personId (personId)}
          {const person = $derived(peopleById.get(personId))}
          <div class="flex max-w-full items-center gap-2 rounded-full border border-light-200 bg-subtle py-1 ps-1 pe-2">
            {#if person}
              <ImageThumbnail
                circle
                url={getPeopleThumbnailUrl(person)}
                altText={getPersonName($t, person)}
                widthStyle="2rem"
                heightStyle="2rem"
              />
            {/if}
            <Text size="small" fontWeight="medium" class="truncate {person ? '' : 'ps-2'}">
              {person ? getPersonName($t, person) || $t('no_name') : $t('unknown')}
            </Text>
            <button
              type="button"
              class="rounded-full p-0.5 text-light-500 hover:bg-light-200 hover:text-dark"
              title={$t('remove')}
              aria-label={$t('remove')}
              onclick={() => (personIds = personIds.filter((id) => id !== personId))}
            >
              <Icon icon={mdiClose} size="16" />
            </button>
          </div>
        {/each}
      </div>
    {/if}

    <div>
      <Button size="small" shape="round" color="secondary" onclick={() => onChoose()}>
        {$t('choose')}
      </Button>
    </div>
  {/if}
</div>
