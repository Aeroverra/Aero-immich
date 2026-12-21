import {
  Column,
  CreateDateColumn,
  ForeignKeyColumn,
  PrimaryGeneratedColumn,
  Table,
  type Generated,
  type Timestamp,
} from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';

/**
A face the detector saw in the preview of an asset without accepting it: its score stayed under the minimum, also
after the image was turned to bring the face upright. Kept so the limits can be tuned without detecting again.
*/
@Table('asset_face_candidate')
export class AssetFaceCandidateTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  assetId!: string;

  @Column({ type: 'integer' })
  imageWidth!: number;

  @Column({ type: 'integer' })
  imageHeight!: number;

  @Column({ type: 'integer' })
  boundingBoxX1!: number;

  @Column({ type: 'integer' })
  boundingBoxY1!: number;

  @Column({ type: 'integer' })
  boundingBoxX2!: number;

  @Column({ type: 'integer' })
  boundingBoxY2!: number;

  @Column({ type: 'real' })
  score!: number;

  /** x and y of the left eye, the right eye, the nose and the left and right corner of the mouth */
  @Column({ type: 'real', array: true })
  landmarks!: number[];

  /** Degrees the image was turned counter-clockwise when the face was last seen, 0 when it never was turned */
  @Column({ type: 'real' })
  angle!: number;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;
}
