import { CreateDateColumn, ForeignKeyColumn, Table, type Generated, type Timestamp } from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';

/** Photos and videos their owner looked at on the review page and kept. An asset without a row is still to review. */
@Table('asset_review')
export class AssetReviewTable {
  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  assetId!: string;

  @CreateDateColumn()
  reviewedAt!: Generated<Timestamp>;
}
