import { AfterDeleteTrigger, Column, ForeignKeyColumn, Table, type Generated } from '@immich/sql-tools';
import { UpdateIdColumn } from 'src/decorators.js';
import { ViewTagMode } from 'src/enum.js';
import { view_tag_mode_enum } from 'src/schema/enums.js';
import { view_tag_delete_audit } from 'src/schema/functions.js';
import { TagTable } from 'src/schema/tables/tag.table.js';
import { ViewTable } from 'src/schema/tables/view.table.js';

/** A tag rule of a view; rows are only inserted and deleted, never updated */
@Table('view_tag')
@AfterDeleteTrigger({
  scope: 'statement',
  function: view_tag_delete_audit,
  referencingOldTableAs: 'old',
  when: 'pg_trigger_depth() = 0',
})
export class ViewTagTable {
  @ForeignKeyColumn(() => ViewTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  viewId!: string;

  @ForeignKeyColumn(() => TagTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true, index: true })
  tagId!: string;

  @Column({ enum: view_tag_mode_enum })
  mode!: ViewTagMode;

  @UpdateIdColumn({ index: true })
  updateId!: Generated<string>;
}
