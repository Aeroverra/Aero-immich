import { Column, ForeignKeyColumn, Table, type Generated } from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';

/**
The people of an asset as its workflows last heard about them. The AssetPeopleChanged trigger compares the people of
an asset with these rows to tell who was added and who was removed.
*/
@Table('workflow_asset_person')
export class WorkflowAssetPersonTable {
  @ForeignKeyColumn(() => AssetTable, {
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
    primary: true,
    // [assetId, personGroupId] is the PK constraint
    index: false,
  })
  assetId!: string;

  /** the person of the asset owner; not a foreign key, so a workflow still hears that a deleted person left the asset */
  @Column({ type: 'uuid', primary: true })
  personGroupId!: string;

  /** the name the person had, for when the person is gone */
  @Column({ default: '' })
  name!: Generated<string>;
}
