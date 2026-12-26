<script lang="ts">
  import ImageThumbnail from '#lib/components/assets/thumbnail/ImageThumbnail.svelte';
  import { createMutation, executeMutation, queryClient } from '#lib/queries/client.ts';
  import {
    createPersonMutation,
    getAllPeopleQuery,
    getPersonAssetCountsQuery,
    updateAssetPeopleMutation,
  } from '#lib/queries/person.query.ts';
  import { getPeopleThumbnailUrl } from '#lib/utils.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { getPersonName } from '#lib/utils/person.ts';
  import { normalizeSearchString } from '#lib/utils/string-utils.ts';
  import {
    BulkIdErrorReason,
    type BulkIdResponseDto,
    type PersonAssetCountResponseDto,
    type PersonResponseDto,
  } from '@immich/sdk';
  import { Checkbox, FormModal, Icon, IconButton, Input, Label, LoadingSpinner, Text, toastManager } from '@immich/ui';
  import { mdiAccount, mdiAccountMultipleOutline, mdiCheck, mdiClose, mdiMagnify, mdiMinus, mdiPlus } from '@mdi/js';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';
  import { SvelteMap } from 'svelte/reactivity';

  interface Props {
    onClose: (updated?: boolean) => void;
    assetIds: string[];
  }

  let { onClose, assetIds }: Props = $props();

  const PAGE_SIZE = 1000;

  let people: PersonResponseDto[] = $state([]);
  // for every person on any of the assets: how many of them they are on, and on how many only through a mark
  let counts = $state<Record<string, PersonAssetCountResponseDto>>({});
  let loading = $state(true);
  let searchName = $state('');
  // whether a removal also takes the people off the faces found in the picture
  let unassign = $state(false);
  const updatePeople = createMutation(updateAssetPeopleMutation);
  // the people to add to every asset (true) or to take off every asset (false)
  const changes = new SvelteMap<string, boolean>();

  const total = $derived(assetIds.length);
  const countOf = (personId: string) => counts[personId]?.count ?? 0;
  const isChecked = (personId: string) => changes.get(personId) ?? countOf(personId) === total;
  const isPartial = (personId: string) => !changes.has(personId) && countOf(personId) > 0 && countOf(personId) < total;

  const search = $derived(normalizeSearchString(searchName.trim()));
  const filteredPeople = $derived(
    search ? people.filter((person) => normalizeSearchString(person.name).includes(search)) : people,
  );
  // a name nobody has yet can be created right here
  const newName = $derived(
    searchName.trim() && people.every((person) => normalizeSearchString(person.name) !== search)
      ? searchName.trim()
      : '',
  );
  const added = $derived(people.filter(({ id }) => changes.get(id) === true));
  const removed = $derived(people.filter(({ id }) => changes.get(id) === false));
  // on how many items the person has a face in the picture, which a removal leaves alone
  const locatedCountOf = (personId: string) => countOf(personId) - (counts[personId]?.removableCount ?? 0);
  const canUnassign = $derived(removed.some(({ id }) => locatedCountOf(id) > 0));

  onMount(async () => {
    try {
      const [all, personCounts] = await Promise.all([
        (async () => {
          const result: PersonResponseDto[] = [];
          for (let page = 1, hasNextPage = true; hasNextPage; page++) {
            const response = await queryClient.query({
              ...getAllPeopleQuery({ withHidden: false, page, size: PAGE_SIZE }),
              staleTime: 0,
            });
            result.push(...response.people);
            hasNextPage = response.hasNextPage ?? false;
          }
          return result;
        })(),
        queryClient.query({ ...getPersonAssetCountsQuery(assetIds), staleTime: 0 }),
      ]);
      counts = Object.fromEntries(personCounts.map((count) => [count.personId, count]));
      // the people already on the selection first, then named people; the server orders by relevance within each
      const rank = (person: PersonResponseDto) => (countOf(person.id) > 0 ? 0 : person.name ? 1 : 2);
      people = [...all].sort((a, b) => rank(a) - rank(b));
    } catch (error) {
      handleError(error, $t('errors.failed_to_load_people'));
    } finally {
      loading = false;
    }
  });

  // an exact name first, then a name starting with the search, then the first person that contains it
  const bestMatch = $derived(
    filteredPeople.find(({ name }) => normalizeSearchString(name) === search) ??
      filteredPeople.find(({ name }) => normalizeSearchString(name).startsWith(search)) ??
      filteredPeople[0],
  );

  const setChecked = (personId: string, checked: boolean) => {
    const count = countOf(personId);
    const unchanged = (checked && count === total) || (!checked && count === 0);
    if (unchanged) {
      changes.delete(personId);
    } else {
      changes.set(personId, checked);
    }
  };

  const toggle = (person: PersonResponseDto) => setChecked(person.id, !isChecked(person.id));

  const onCreate = async () => {
    const name = newName;
    if (!name) {
      return;
    }

    await executeMutation(createPersonMutation, [{ personCreateDto: { name } }], {
      onSuccess: (person) => {
        people = [person, ...people];
        setChecked(person.id, true);
        // keep whatever was typed while the person was being created
        if (searchName.trim() === name) {
          searchName = '';
        }
      },
    });
  };

  const onSearchKeydown = async (event: KeyboardEvent) => {
    if (event.key !== 'Enter') {
      return;
    }

    // Enter adds the best match, or creates the typed name when nobody matches, instead of submitting the form
    event.preventDefault();
    if (!search) {
      return;
    }
    if (bestMatch) {
      setChecked(bestMatch.id, true);
      searchName = '';
    } else if (newName) {
      await onCreate();
    }
  };

  const namesOf = (list: PersonResponseDto[]) => list.map(({ name }) => name || $t('unknown')).join(', ');

  const idsWhere = (results: BulkIdResponseDto[], keep: (result: BulkIdResponseDto) => boolean) => [
    ...new Set(results.filter((result) => keep(result)).map(({ id }) => id)),
  ];

  const onSubmit = () => {
    if (changes.size === 0 || updatePeople.isPending) {
      return;
    }

    const addedPeople = added;
    const removedPeople = removed;
    updatePeople.mutate(
      [
        {
          assetIds,
          addIds: addedPeople.map(({ id }) => id),
          removeIds: removedPeople.map(({ id }) => id),
          unassign: canUnassign && unassign,
        },
      ],
      {
        onSuccess: (results) => {
          const addedIds = idsWhere(results.added, ({ success }) => success);
          const removedIds = idsWhere(results.removed, ({ success }) => success);
          const keptIds = idsWhere(results.removed, ({ error }) => error === BulkIdErrorReason.Validation);
          const changedCount = new Set([...addedIds, ...removedIds]).size;

          if (addedIds.length > 0) {
            toastManager.primary(
              $t('added_people_to_assets', { values: { people: namesOf(addedPeople), count: addedIds.length } }),
            );
          }
          if (removedIds.length > 0) {
            toastManager.primary(
              $t('removed_people_from_assets', {
                values: { people: namesOf(removedPeople), count: removedIds.length },
              }),
            );
          }
          if (keptIds.length > 0) {
            toastManager.info($t('people_kept_on_faces', { values: { count: keptIds.length } }));
          }
          for (const { id, name } of removedPeople) {
            if (results.deletedIds.includes(id)) {
              toastManager.info($t('unassigned_faces_person_deleted', { values: { name: name || null } }));
            }
          }
          if (results.unmatchableFaces > 0) {
            toastManager.info($t('unassigned_faces_unmatchable', { values: { count: results.unmatchableFaces } }));
          }
          if (changedCount === 0 && keptIds.length === 0) {
            toastManager.warning($t('people_nothing_changed'));
          }

          onClose(changedCount > 0);
        },
      },
    );
  };
</script>

{#snippet avatar(person: PersonResponseDto, size: string)}
  {#if person.thumbnailPath}
    <ImageThumbnail
      circle
      shadow={size === '100%'}
      url={getPeopleThumbnailUrl(person)}
      altText={getPersonName($t, person)}
      widthStyle={size}
      heightStyle={size === '100%' ? undefined : size}
    />
  {:else}
    <!-- a person created here has no feature photo until they are on an asset -->
    <span
      class="flex aspect-square shrink-0 items-center justify-center rounded-full bg-subtle text-primary"
      style:width={size}
    >
      <Icon icon={mdiAccount} size={size === '100%' ? '50%' : '75%'} />
    </span>
  {/if}
{/snippet}

{#snippet changeChips(list: PersonResponseDto[], testId: string, label: string)}
  <div class="flex flex-col gap-1" data-testid={testId}>
    <Text size="small">{label}</Text>
    <div class="flex flex-wrap gap-2">
      {#each list as person (person.id)}
        <span class="flex items-center gap-1 rounded-full bg-primary/10 py-1 ps-1 pe-1 text-sm">
          {@render avatar(person, '1.5rem')}
          <span class="max-w-40 truncate">{getPersonName($t, person) || $t('unknown')}</span>
          <IconButton
            icon={mdiClose}
            size="tiny"
            shape="round"
            variant="ghost"
            color="secondary"
            aria-label={$t('remove')}
            onclick={() => changes.delete(person.id)}
          />
        </span>
      {/each}
    </div>
  </div>
{/snippet}

<FormModal
  size="small"
  title={$t('people_edit_assets')}
  icon={mdiAccountMultipleOutline}
  {onClose}
  {onSubmit}
  submitText={$t('save')}
  disabled={changes.size === 0 || updatePeople.isPending}
>
  <div class="my-4 flex flex-col gap-4">
    <Text size="small" color="muted">
      {$t('people_edit_assets_description', { values: { count: total } })}
    </Text>

    <Input
      bind:value={searchName}
      placeholder={$t('search_people')}
      leadingIcon={mdiMagnify}
      autofocus
      onkeydown={onSearchKeydown}
      aria-label={$t('search_people')}
      data-testid="people-search"
    />

    <div class="max-h-[45vh] immich-scrollbar overflow-y-auto">
      {#if loading}
        <div class="flex justify-center p-8">
          <LoadingSpinner />
        </div>
      {:else}
        {#if newName}
          <button
            type="button"
            class="mb-2 flex w-full items-center gap-2 rounded-xl p-2 text-start text-sm hover:bg-subtle"
            onclick={onCreate}
            data-testid="people-create"
          >
            <span class="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Icon icon={mdiPlus} size="20" />
            </span>
            <span class="truncate">{$t('create_person_named', { values: { name: newName } })}</span>
          </button>
        {/if}

        {#if filteredPeople.length > 0}
          <div class="grid grid-cols-3 gap-2 p-1 sm:grid-cols-4" data-testid="people-list">
            {#each filteredPeople as person (person.id)}
              {const checked = $derived(isChecked(person.id))}
              {const partial = $derived(isPartial(person.id))}
              <button
                type="button"
                onclick={() => toggle(person)}
                aria-pressed={partial ? 'mixed' : checked}
                data-partial={partial ? '' : undefined}
                title={partial
                  ? $t('people_on_some_assets', { values: { count: countOf(person.id), total } })
                  : undefined}
                class="relative flex flex-col items-center gap-1 rounded-xl p-2 transition-all hover:bg-subtle {checked
                  ? 'bg-primary/10 ring-2 ring-primary'
                  : partial
                    ? 'outline-2 outline-primary/60 outline-dashed'
                    : ''}"
              >
                {@render avatar(person, '100%')}
                {#if checked || partial}
                  <span
                    class="absolute inset-e-1 top-1 flex size-5 items-center justify-center rounded-full bg-primary text-light"
                  >
                    <Icon icon={checked ? mdiCheck : mdiMinus} size="14" />
                  </span>
                {/if}
                <span class="line-clamp-2 text-center text-xs font-medium">{getPersonName($t, person)}</span>
              </button>
            {/each}
          </div>
        {:else if !newName}
          <p class="py-8 text-center text-sm text-gray-500">{$t('no_people_found')}</p>
        {/if}
      {/if}
    </div>

    {#if added.length > 0}
      {@render changeChips(added, 'people-changes-add', $t('people_changes_add'))}
    {/if}
    {#if removed.length > 0}
      {@render changeChips(removed, 'people-changes-remove', $t('people_changes_remove'))}
      {#each removed as person (person.id)}
        {const kept = $derived(locatedCountOf(person.id))}
        {#if kept > 0 && !unassign}
          <Text size="tiny" color="muted">
            {$t('people_stay_on_faces', { values: { name: getPersonName($t, person) || $t('unknown'), count: kept } })}
          </Text>
        {/if}
      {/each}
      {#if canUnassign}
        <div class="flex gap-2">
          <Checkbox id="people-unassign" bind:checked={unassign} size="small" />
          <div class="flex flex-col gap-1">
            <Label label={$t('people_unassign_located_faces')} for="people-unassign" />
            <Text size="tiny" color="muted">
              {$t('unassign_faces_description')}
              {$t('unassign_faces_last_hint')}
            </Text>
          </div>
        </div>
      {/if}
    {/if}
  </div>
</FormModal>
