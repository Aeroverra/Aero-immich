<script lang="ts">
  import { getSpeciesName } from '#lib/utils/person.ts';
  import type { PetSpecies } from '@immich/sdk';
  import { Icon } from '@immich/ui';
  import { mdiPaw } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    species?: PetSpecies;
  };

  let { species }: Props = $props();
</script>

{#if species}
  <span
    class="absolute inset-e-1 bottom-1 flex size-6 items-center justify-center rounded-full bg-black/70 text-white"
    title={getSpeciesName($t, species)}
    data-testid="pet-badge"
  >
    <Icon icon={mdiPaw} size="16" aria-label={getSpeciesName($t, species)} />
  </span>
{/if}
