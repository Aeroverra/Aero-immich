import { Column, ForeignKeyColumn, Table } from '@immich/sql-tools';
import { PetSpecies } from 'src/enum.js';
import { PersonGroupTable } from 'src/schema/tables/person-group.table.js';

/** A person group with a row here is a pet */
@Table('person_group_pet')
export class PersonGroupPetTable {
  @ForeignKeyColumn(() => PersonGroupTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true, index: false })
  personGroupId!: string;

  @Column()
  species!: PetSpecies;
}
