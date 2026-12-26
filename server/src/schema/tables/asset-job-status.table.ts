import { Column, ForeignKeyColumn, Table, Timestamp } from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';

@Table('asset_job_status')
export class AssetJobStatusTable {
  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  assetId!: string;

  @Column({ type: 'timestamp with time zone', nullable: true })
  facesRecognizedAt!: Timestamp | null;

  /** When face detection last ran with the retry for faces that are not upright */
  @Column({ type: 'timestamp with time zone', nullable: true })
  facesRotationCheckedAt!: Timestamp | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  metadataExtractedAt!: Timestamp | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  duplicatesDetectedAt!: Timestamp | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  ocrAt!: Timestamp | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  autoStackedAt!: Timestamp | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  videoFramesAnalyzedAt!: Timestamp | null;

  /** When faces were last looked for in the sampled frames of the video */
  @Column({ type: 'timestamp with time zone', nullable: true })
  videoFrameFacesDetectedAt!: Timestamp | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  petsDetectedAt!: Timestamp | null;
}
