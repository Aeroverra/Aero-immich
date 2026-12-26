<script lang="ts">
  import { executeMutation } from '#lib/queries/client.ts';
  import { updatePersonMutation } from '#lib/queries/person.query.ts';
  import { PetSpecies, type PersonResponseDto } from '@immich/sdk';
  import { BasicModal, Icon, ListButton, Stack, Text } from '@immich/ui';
  import { mdiAccountOutline, mdiCat, mdiDog, mdiPaw } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    person: PersonResponseDto;
    onClose: () => void;
  };

  const { person, onClose }: Props = $props();

  const options = $derived([
    { species: PetSpecies.Dog, icon: mdiDog, label: $t('dog') },
    { species: PetSpecies.Cat, icon: mdiCat, label: $t('cat') },
    ...(person.species ? [{ species: null, icon: mdiAccountOutline, label: $t('not_a_pet') }] : []),
  ]);

  const onSelect = async (species: PetSpecies | null) => {
    if (species === person.species) {
      onClose();
      return;
    }

    await executeMutation(
      () => updatePersonMutation({ success: { toast: true } }),
      [{ id: person.id, personUpdateDto: { species } }],
      { onSuccess: onClose },
    );
  };
</script>

<BasicModal title={$t('mark_as_pet')} icon={mdiPaw} {onClose} size="small">
  <Stack>
    <Text size="small" color="muted">{$t('mark_as_pet_description')}</Text>
    {#each options as { species, icon, label } (label)}
      <ListButton selected={species === person.species} onclick={() => onSelect(species)}>
        <Icon {icon} size="24" />
        <Text fontWeight="medium" class="grow text-start">{label}</Text>
      </ListButton>
    {/each}
  </Stack>
</BasicModal>
