import { Column, ForeignKeyColumn, Index, Table } from '@immich/sql-tools';
import { PetSpecies } from 'src/enum.js';
import { AssetFaceTable } from 'src/schema/tables/asset-face.table.js';

/** An asset face with a row here is a detected pet: it is only ever compared with other pets, never with people */
@Table({ name: 'pet_search' })
@Index({
  name: 'pet_index',
  using: 'hnsw',
  expression: `embedding vector_cosine_ops`,
  with: 'ef_construction = 300, m = 16',
  synchronize: false,
})
export class PetSearchTable {
  @ForeignKeyColumn(() => AssetFaceTable, { onDelete: 'CASCADE', primary: true, index: false })
  faceId!: string;

  @Column({ type: 'vector', length: 512, synchronize: false })
  embedding!: string;

  @Column()
  species!: PetSpecies;

  /** The recognition model the embedding comes from, embeddings of different models are never compared */
  @Column()
  modelName!: string;
}
