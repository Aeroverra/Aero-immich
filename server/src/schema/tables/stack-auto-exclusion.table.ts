import { Column, CreateDateColumn, ForeignKeyColumn, Table, Timestamp, type Generated } from '@immich/sql-tools';
import type { StackAutoExclusionReason } from 'src/enum.js';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';

/**
Assets the user took out of an automatic stack, or that are in an automatic stack the user changed. The automatic
stack job never puts these assets into a stack again.
*/
@Table('stack_auto_exclusion')
export class StackAutoExclusionTable {
  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  assetId!: string;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  ownerId!: string;

  @Column({ type: 'character varying' })
  reason!: StackAutoExclusionReason;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;
}
