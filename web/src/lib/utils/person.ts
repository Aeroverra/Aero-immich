import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import {
  PersonUpdateStrategy,
  PetSpecies,
  type AssetFaceResponseDto,
  type PersonResponseDto,
  type PersonUpdateDto,
} from '@immich/sdk';
import { t, type MessageFormatter } from 'svelte-i18n';
import { derived } from 'svelte/store';
import { normalizeSearchString } from './string-utils';

export const searchNameLocal = (
  name: string,
  people: PersonResponseDto[],
  slice: number,
  personId?: string,
): PersonResponseDto[] => {
  const normalizedName = normalizeSearchString(name);
  return name.includes(' ')
    ? people
        .filter((person: PersonResponseDto) => {
          return personId
            ? normalizeSearchString(person.name).startsWith(normalizedName) && person.id !== personId
            : normalizeSearchString(person.name).startsWith(normalizedName);
        })
        .slice(0, slice)
    : people
        .filter((person: PersonResponseDto) => {
          const nameParts = (person.name ?? '').split(' ');
          return personId
            ? nameParts.some((splitName) => normalizeSearchString(splitName).startsWith(normalizedName)) &&
                person.id !== personId
            : nameParts.some((splitName) => normalizeSearchString(splitName).startsWith(normalizedName));
        })
        .slice(0, slice);
};

export const getSpeciesName = ($t: MessageFormatter, species: PetSpecies) =>
  species === PetSpecies.Dog ? $t('dog') : $t('cat');

export const getUnnamedPetName = ($t: MessageFormatter, species: PetSpecies) =>
  species === PetSpecies.Dog ? $t('unnamed_dog') : $t('unnamed_cat');

/** The name, for a pet without one its species, and empty for a person without one */
export const getPersonName = ($t: MessageFormatter, person: Pick<PersonResponseDto, 'name' | 'species'>) =>
  person.name || (person.species ? getUnnamedPetName($t, person.species) : '');

export const getFaceName = ($t: MessageFormatter, face: Pick<AssetFaceResponseDto, 'person' | 'species'>) => {
  if (face.person) {
    return getPersonName($t, face.person);
  }
  return face.species ? getUnnamedPetName($t, face.species) : $t('face_unassigned');
};

/** Whether both are pets or both are people, only those can be merged */
export const isSameKind = (
  a?: Pick<PersonResponseDto, 'species'> | null,
  b?: Pick<PersonResponseDto, 'species'> | null,
) => !!a?.species === !!b?.species;

export const getPersonNameWithHiddenValue = derived(t, ($t) => {
  return (name: string | null, isHidden: boolean) =>
    $t('person_hidden', { values: { name: name ?? '', hidden: isHidden } });
});

export const withUpdateStrategy = (dto: PersonUpdateDto): PersonUpdateDto =>
  authManager.preferences.people?.updateStrategy === PersonUpdateStrategy.Self
    ? { ...dto, userId: authManager.user.id }
    : dto;
