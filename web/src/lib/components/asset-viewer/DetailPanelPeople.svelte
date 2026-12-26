<script lang="ts">
  import ImageThumbnail from '#lib/components/assets/thumbnail/ImageThumbnail.svelte';
  import PetBadge from '#lib/components/faces-page/PetBadge.svelte';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { getPeopleThumbnailUrl } from '#lib/utils.ts';
  import { formatVideoPosition, getFramePositions } from '#lib/utils/people-utils.ts';
  import { getPersonName } from '#lib/utils/person.ts';
  import { AssetTypeEnum, type AssetFaceResponseDto, type AssetResponseDto, type PersonResponseDto } from '@immich/sdk';
  import { IconButton, Text } from '@immich/ui';
  import { mdiEye, mdiEyeOff, mdiPencil, mdiPlus } from '@mdi/js';
  import { DateTime } from 'luxon';
  import { t } from 'svelte-i18n';
  import { SvelteMap } from 'svelte/reactivity';

  type Props = {
    asset: AssetResponseDto;
    assetFaces: AssetFaceResponseDto[];
    isOwner: boolean;
    previousRoute: string;
  };

  const { asset, assetFaces, isOwner, previousRoute }: Props = $props();

  const people = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const people = new Map<string, PersonResponseDto>();

    for (const face of assetFaces) {
      if (face.person) {
        people.set(face.person.id, face.person);
      }
    }

    return Array.from(people.values());
  });

  const facesByPersonId = $derived.by(() => {
    const map = new SvelteMap<string, AssetFaceResponseDto[]>();
    for (const face of assetFaces) {
      if (!face.person) {
        continue;
      }
      const existing = map.get(face.person.id);
      if (existing) {
        existing.push(face);
      } else {
        map.set(face.person.id, [face]);
      }
    }
    return map;
  });
  const visiblePeople = $derived(
    people
      .filter((p) => assetViewerManager.isShowingHiddenPeople || !p.isHidden)
      .map((person) => {
        if (!person.birthDate) {
          return { formattedBirthDate: undefined, formattedAge: undefined, ...person };
        }
        const personBirthDate = DateTime.fromISO(person.birthDate);
        const ageInYears = Math.floor(DateTime.fromISO(asset.localDateTime).diff(personBirthDate, 'years').years);
        const ageInMonths = Math.floor(DateTime.fromISO(asset.localDateTime).diff(personBirthDate, 'months').months);

        let formattedAge;
        if (ageInYears < 0) {
          return { formattedBirthDate: undefined, formattedAge: undefined, ...person };
        }
        if (ageInMonths < 12) {
          formattedAge = $t('age_months', { values: { months: ageInMonths } });
        } else if (ageInMonths > 12 && ageInMonths < 24) {
          formattedAge = $t('age_year_months', { values: { months: ageInMonths - 12 } });
        } else {
          formattedAge = $t('age_years', { values: { years: ageInYears } });
        }

        const formattedBirthDate = personBirthDate.toLocaleString(
          {
            month: 'long',
            day: 'numeric',
            year: 'numeric',
          },
          { locale: $locale },
        );
        return { formattedBirthDate, formattedAge, ...person };
      }),
  );
</script>

{#if !authManager.isSharedLink}
  <section class="px-4 pt-4 text-sm">
    {#if isOwner || visiblePeople.length > 0}
      <div class="flex h-10 w-full items-center justify-between">
        <Text size="small" color="muted">{$t('people')}</Text>
        <div class="flex items-center gap-2">
          {#if isOwner}
            {#if people.some((person) => person.isHidden)}
              <IconButton
                aria-label={$t('show_hidden_people')}
                icon={assetViewerManager.isShowingHiddenPeople ? mdiEyeOff : mdiEye}
                size="medium"
                shape="round"
                color="secondary"
                variant="ghost"
                onclick={() => assetViewerManager.toggleHiddenPeople()}
              />
            {/if}
            <IconButton
              aria-label={$t('tag_people')}
              icon={mdiPlus}
              size="medium"
              shape="round"
              color="secondary"
              variant="ghost"
              onclick={() => assetViewerManager.toggleFaceEditMode()}
            />

            {#if assetFaces.length > 0}
              <IconButton
                aria-label={$t('edit_people')}
                icon={mdiPencil}
                size="medium"
                shape="round"
                color="secondary"
                variant="ghost"
                onclick={() => assetViewerManager.openEditFacesPanel()}
              />
            {/if}
          {/if}
        </div>
      </div>
    {/if}

    <div class="mt-2 grid {visiblePeople.length <= 6 ? 'grid-cols-3 gap-3' : 'grid-cols-4 gap-2'}">
      {#each visiblePeople as person (person.id)}
        {const personFaces = $derived(facesByPersonId.get(person.id) ?? [])}
        {const isHighlighted = $derived(
          personFaces.some((f) => assetViewerManager.highlightedFaces.some((b) => b.id === f.id)),
        )}
        {const framePositions = $derived(asset.type === AssetTypeEnum.Video ? getFramePositions(personFaces) : [])}
        {const name = $derived(getPersonName($t, person))}
        <div class="min-w-0">
          <a
            class="group outline-none"
            href={Route.viewPerson(person, { previousRoute })}
            onfocus={() => assetViewerManager.setHighlightedFaces(personFaces)}
            onblur={() => assetViewerManager.clearHighlightedFaces()}
            onpointerenter={() => assetViewerManager.setHighlightedFaces(personFaces)}
            onpointerleave={() => assetViewerManager.clearHighlightedFaces()}
          >
            <div class="relative">
              <ImageThumbnail
                curve
                shadow
                url={getPeopleThumbnailUrl(person, asset.id)}
                altText={name}
                title={name}
                widthStyle="100%"
                hidden={person.isHidden}
                highlighted={isHighlighted}
                class="outline-offset-2 outline-immich-primary group-focus-visible:outline-2 dark:outline-immich-dark-primary"
              />
              <PetBadge species={person.species} />
            </div>
            <p class="mt-1 truncate font-medium" title={name}>{name}</p>
            {#if person.birthDate && person.formattedAge}
              <p class="font-light {visiblePeople.length > 6 ? 'text-xs' : ''}" title={person.formattedBirthDate!}>
                {person.formattedAge}
              </p>
            {/if}
          </a>
          {#if framePositions.length > 0}
            <div class="mt-1 flex flex-wrap gap-1">
              {#each framePositions as position (position)}
                {const time = $derived(formatVideoPosition(position))}
                <button
                  type="button"
                  class="rounded-full bg-immich-primary/15 px-2 py-0.5 text-xs font-medium text-immich-primary hover:bg-immich-primary/25 dark:bg-immich-dark-primary/15 dark:text-immich-dark-primary"
                  title={$t('jump_to_time', { values: { time } })}
                  aria-label={$t('jump_to_time', { values: { time } })}
                  onclick={() => assetViewerManager.emit('VideoSeek', position)}
                >
                  {time}
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </section>
{/if}
