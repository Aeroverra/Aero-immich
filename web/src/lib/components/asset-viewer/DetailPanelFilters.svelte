<script lang="ts">
  import { getFilterDates, toDateCondition } from '#lib/components/timeline/filter-bar/filter-dates.ts';
  import {
    getIds,
    getTexts,
    toggleId,
    toggleText,
    type IdField,
    type TextField,
  } from '#lib/components/timeline/filter-bar/filter-menus.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { pageFilterManager } from '#lib/managers/page-filter-manager.svelte.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { getCameraName } from '#lib/utils/camera-utils.ts';
  import type { PageFilter } from '#lib/utils/page-filter.ts';
  import { tagName } from '#lib/utils/tag-tree.ts';
  import type { AssetFaceResponseDto, AssetResponseDto } from '@immich/sdk';
  import { Button, Text } from '@immich/ui';
  import {
    mdiAccountOutline,
    mdiCalendarBlankOutline,
    mdiCameraIris,
    mdiCameraOutline,
    mdiMapMarkerOutline,
    mdiTagOutline,
  } from '@mdi/js';
  import { uniqBy } from 'lodash-es';
  import { DateTime } from 'luxon';
  import { t } from 'svelte-i18n';

  type Props = {
    asset: AssetResponseDto;
    assetFaces: AssetFaceResponseDto[];
  };

  let { asset, assetFaces }: Props = $props();

  type Choice = { key: string; label: string; icon: string; getFilter: () => PageFilter };

  const filter = $derived(pageFilterManager.filter);
  const scope = $derived(pageFilterManager.scope);

  const idChoice = (field: IdField, id: string, label: string, icon: string): Choice[] =>
    getIds(filter, field).include.includes(id)
      ? []
      : [
          {
            key: id,
            label,
            icon,
            // photos that have this as well as what was picked before
            getFilter: () => {
              const { include, exclude } = getIds(toggleId(filter, field, id, 'include'), field);
              return { ...toggleId(filter, field, id, 'include'), [field]: { all: include, none: exclude } };
            },
          },
        ];

  const textChoice = (
    field: TextField,
    value: string | null | undefined,
    icon: string,
    label: string | null | undefined = value,
  ): Choice[] =>
    !value || !label || getTexts(filter, field).include.includes(value)
      ? []
      : [
          {
            key: field,
            label,
            icon,
            // this photo has one value only, so it replaces the others
            getFilter: () => toggleText({ ...filter, [field]: undefined }, field, value, 'include'),
          },
        ];

  const day = $derived(DateTime.fromISO(asset.localDateTime, { zone: 'utc' }));
  const isDayActive = $derived.by(() => {
    const { from, to } = getFilterDates(filter);
    return !!from && !!to && from.hasSame(day, 'day') && to.hasSame(day, 'day');
  });

  const choices = $derived.by((): Choice[] => {
    const people = uniqBy(
      assetFaces.flatMap(({ person }) =>
        person?.name && !person.isHidden ? { id: person.id, name: person.name } : [],
      ),
      'id',
    );
    const exif = asset.exifInfo;
    return [
      ...people
        .filter(({ id }) => id !== scope?.personId)
        .flatMap(({ id, name }) => idChoice('personIds', id, name, mdiAccountOutline)),
      ...(authManager.authenticated && authManager.preferences.tags.enabled ? (asset.tags ?? []) : [])
        .filter(({ id }) => id !== scope?.tagId)
        .flatMap(({ id, value }) => idChoice('tagIds', id, tagName(value), mdiTagOutline)),
      ...textChoice('city', exif?.city, mdiMapMarkerOutline),
      ...textChoice('country', exif?.country, mdiMapMarkerOutline),
      ...(isDayActive
        ? []
        : [
            {
              key: 'day',
              label: day.toLocaleString(DateTime.DATE_MED, { locale: $locale }),
              icon: mdiCalendarBlankOutline,
              getFilter: () => ({ ...filter, localDateTime: toDateCondition({ from: day, to: day }) }),
            },
          ]),
      ...textChoice('model', exif?.model, mdiCameraOutline, getCameraName(exif?.make, exif?.model)),
      ...textChoice('lensModel', exif?.lensModel, mdiCameraIris),
    ];
  });
</script>

{#if scope && choices.length > 0}
  <section class="mt-4 px-4" data-testid="detail-panel-filters">
    <div class="flex h-10 items-center">
      <Text size="small" color="muted">{$t('page_filter_details', { values: { title: scope.title } })}</Text>
    </div>
    <div class="flex flex-wrap gap-1.5">
      {#each choices as { key, label, icon, getFilter } (key)}
        <Button
          size="small"
          shape="round"
          variant="outline"
          color="secondary"
          class="max-w-full bg-transparent"
          leadingIcon={icon}
          title={$t('page_filter_show_only', { values: { name: label } })}
          onclick={() => pageFilterManager.set(getFilter(), { assetId: asset.id })}
        >
          <span class="truncate">{label}</span>
        </Button>
      {/each}
    </div>
  </section>
{/if}
