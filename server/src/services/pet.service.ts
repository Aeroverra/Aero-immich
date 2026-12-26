import { Injectable } from '@nestjs/common';
import type { Insertable } from 'kysely';
import { OnJob } from 'src/decorators.js';
import {
  AssetVisibility,
  DatabaseLock,
  JobName,
  JobStatus,
  PetSpecies,
  QueueName,
  SourceType,
  VectorIndex,
} from 'src/enum.js';
import type { RefreshPets } from 'src/repositories/pet.repository.js';
import { PetSearchTable } from 'src/schema/tables/pet-search.table.js';
import { BaseService } from 'src/services/base.service.js';
import type { JobItem, JobOf } from 'src/types.js';
import { getDimensions } from 'src/utils/asset.util.js';
import { batched, isPetRecognitionEnabled } from 'src/utils/misc.js';
import { getBoxOverlap, getOutputDimensions, inverseTransformFaceBoundingBox } from 'src/utils/transform.js';

/** how much of a detected pet and a known one have to overlap to be the same one */
const MIN_OVERLAP = 0.5;

const isDetected = ({ sourceType }: { sourceType: SourceType }) => sourceType === SourceType.MachineLearning;

@Injectable()
export class PetService extends BaseService {
  @OnJob({ name: JobName.AssetDetectPetsQueueAll, queue: QueueName.PetDetection })
  async handleQueueDetectPets({ force }: JobOf<JobName.AssetDetectPetsQueueAll>): Promise<JobStatus> {
    const { machineLearning } = await this.getConfig({ withCache: false });
    if (!isPetRecognitionEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    if (force) {
      await this.petRepository.deleteDetected();
      await this.cleanup();
    }

    const { modelName } = machineLearning.petRecognition;
    for await (const assets of batched(this.assetJobRepository.streamForDetectPetsJob(force, modelName))) {
      await this.jobRepository.queueAll(
        assets.map((asset) => ({ name: JobName.AssetDetectPets, data: { id: asset.id } })),
      );
    }

    if (force === undefined) {
      await this.jobRepository.queue({ name: JobName.PersonCleanup });
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetDetectPets, queue: QueueName.PetDetection })
  async handleDetectPets({ id }: JobOf<JobName.AssetDetectPets>): Promise<JobStatus> {
    const { machineLearning } = await this.getConfig({ withCache: true });
    if (!isPetRecognitionEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    const asset = await this.assetJobRepository.getForDetectPetsJob(id);
    const previewFile = asset?.previewFile;
    if (!asset || !previewFile) {
      return JobStatus.Failed;
    }

    if (asset.visibility === AssetVisibility.Hidden) {
      return JobStatus.Skipped;
    }

    const { modelName } = machineLearning.petRecognition;
    const { imageHeight, imageWidth, pets } = await this.machineLearningRepository.detectPets(
      previewFile.path,
      machineLearning.petRecognition,
    );
    this.logger.debug(`${pets.length} pets detected in ${previewFile.path}`);

    const edits = previewFile.isEdited ? asset.edits : [];
    const originalDimensions = getDimensions(asset.exifInfo);
    const editedDimensions = getOutputDimensions(edits, originalDimensions);

    const facesToAdd: RefreshPets['facesToAdd'] = [];
    const embeddings: Insertable<PetSearchTable>[] = [];
    const recognize: string[] = [];
    const known = new Map(asset.faces.map((face) => [face.id, face]));

    for (const { boundingBox, embedding, species } of pets) {
      const box = inverseTransformFaceBoundingBox(
        {
          boundingBoxX1: boundingBox.x1,
          boundingBoxY1: boundingBox.y1,
          boundingBoxX2: boundingBox.x2,
          boundingBoxY2: boundingBox.y2,
          imageWidth,
          imageHeight,
        },
        edits,
        { editedDimensions, originalDimensions },
      );

      // each known pet is matched once, and a box drawn by hand before one that was detected
      const [match] = known
        .values()
        .map((face) => ({ face, overlap: getBoxOverlap(face, box) }))
        .filter(({ overlap }) => overlap > MIN_OVERLAP)
        .toArray()
        .toSorted((a, b) => Number(isDetected(a.face)) - Number(isDetected(b.face)) || b.overlap - a.overlap);

      if (!match) {
        const faceId = this.cryptoRepository.randomUUID();
        facesToAdd.push({ ...box, id: faceId, assetId: asset.id });
        embeddings.push({ faceId, embedding, species, modelName });
        recognize.push(faceId);
        continue;
      }

      const { face } = match;
      known.delete(face.id);
      embeddings.push({ faceId: face.id, embedding, species: face.petSpecies ?? species, modelName });
      if (!face.personGroupId && !face.deletedAt) {
        recognize.push(face.id);
      }
    }

    const missing = known
      .values()
      .filter(({ detectedSpecies }) => !!detectedSpecies)
      .toArray();
    const faceIdsToRemove = missing.filter((face) => isDetected(face)).map(({ id }) => id);
    const faceIdsToClear = missing.filter((face) => !isDetected(face)).map(({ id }) => id);

    if (embeddings.length > 0 || missing.length > 0) {
      await this.petRepository.refresh({ facesToAdd, faceIdsToRemove, faceIdsToClear, embeddings });
      this.logger.log(
        `Detected ${pets.length} pets in asset ${id}: ${facesToAdd.length} new, ${faceIdsToRemove.length} removed`,
      );
    }

    if (recognize.length > 0) {
      await this.jobRepository.queueAll([
        { name: JobName.PetRecognitionQueueAll, data: { force: false } },
        ...recognize.map((id): JobItem => ({ name: JobName.PetRecognition, data: { id } })),
      ]);
    }

    await this.assetRepository.upsertJobStatus({ assetId: asset.id, petsDetectedAt: new Date() });

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.PetRecognitionQueueAll, queue: QueueName.PetRecognition })
  handleQueueRecognizePets({ force, clusterGroupId }: JobOf<JobName.PetRecognitionQueueAll>): Promise<JobStatus> {
    return this.databaseRepository.withLock(DatabaseLock.PetRecognition, async () => {
      const { machineLearning } = await this.getConfig({ withCache: false });
      if (!isPetRecognitionEnabled(machineLearning)) {
        return JobStatus.Skipped;
      }

      await this.jobRepository.waitForQueueCompletion(QueueName.ThumbnailGeneration, QueueName.PetDetection);

      const { modelName } = machineLearning.petRecognition;
      if (force) {
        await this.petRepository.unassignDetected(modelName, clusterGroupId);
        await this.cleanup();
      } else {
        const { waiting } = await this.jobRepository.getJobCounts(QueueName.PetRecognition);
        if (waiting) {
          this.logger.debug(`Skipping pet recognition queueing because ${waiting} job(s) are already queued`);
          return JobStatus.Skipped;
        }
      }

      await this.databaseRepository.prewarm(VectorIndex.Pet);

      const pets = this.petRepository.streamUnassigned(modelName, clusterGroupId);
      for await (const batch of batched(pets)) {
        await this.jobRepository.queueAll(
          batch.map(({ id }) => ({ name: JobName.PetRecognition, data: { id, deferred: false } })),
        );
      }

      return JobStatus.Success;
    });
  }

  @OnJob({ name: JobName.PetRecognition, queue: QueueName.PetRecognition })
  handleRecognizePet({ id, deferred }: JobOf<JobName.PetRecognition>): Promise<JobStatus> {
    return this.databaseRepository.withLock(DatabaseLock.PetRecognition, async () => {
      const { machineLearning } = await this.getConfig({ withCache: true });
      if (!isPetRecognitionEnabled(machineLearning)) {
        return JobStatus.Skipped;
      }

      const pet = await this.petRepository.getForRecognition(id);
      if (!pet) {
        this.logger.warn(`Detected pet ${id} not found`);
        return JobStatus.Failed;
      }

      const { modelName, maxDistance, minFaces } = machineLearning.petRecognition;
      if (pet.personGroupId || pet.modelName !== modelName) {
        this.logger.debug(`Detected pet ${id} is already recognized, or waits to be read by the current model`);
        return JobStatus.Skipped;
      }

      const search = {
        clusterGroupId: pet.clusterGroupId,
        embedding: pet.embedding,
        species: pet.species,
        modelName,
        maxDistance,
        excludePersonGroupIds: await this.petRepository.getOthersOnAsset(pet.assetId, id),
        minBirthDate: new Date(pet.fileCreatedAt),
      };
      const matches = await this.petRepository.search({ ...search, numResults: minFaces });

      // `matches` also includes the pet itself
      if (minFaces > 1 && matches.length <= 1) {
        this.logger.debug(`Detected pet ${id} only matched itself, skipping`);
        return JobStatus.Skipped;
      }

      const isCore = matches.length >= minFaces && pet.visibility === AssetVisibility.Timeline;
      if (!isCore && !deferred) {
        this.logger.debug(`Deferring non-core pet ${id} for later processing`);
        await this.jobRepository.queue({ name: JobName.PetRecognition, data: { id, deferred: true } });
        return JobStatus.Skipped;
      }

      let personGroupId = matches.find((match) => match.personGroupId)?.personGroupId;
      if (!personGroupId) {
        const [match] = await this.petRepository.search({ ...search, numResults: 1, hasPerson: true });
        personGroupId = match?.personGroupId;
      }

      if (!personGroupId && isCore) {
        personGroupId = await this.createPet(pet.ownerId, pet.species);
      }

      if (personGroupId) {
        await this.assign(pet, personGroupId);
      }

      return JobStatus.Success;
    });
  }

  private async createPet(ownerId: string, species: PetSpecies): Promise<string> {
    const { id } = await this.personRepository.createGroup(ownerId);
    await this.petRepository.setSpecies(id, species);
    this.logger.log(`Created person group ${id} for a ${species}`);
    return id;
  }

  private async assign({ id, ownerId }: { id: string; ownerId: string }, personGroupId: string): Promise<void> {
    const person = await this.personRepository.getByGroupId({ ownerId, personGroupId });
    if (!person) {
      await this.personRepository.create({ ownerId, faceAssetId: id, personGroupId });
      await this.jobRepository.queue({ name: JobName.PersonGenerateThumbnail, data: { ownerId, personGroupId } });
    }

    this.logger.debug(`Assigning detected pet ${id} to person group ${personGroupId}`);
    await this.personRepository.reassignFaces({ faceIds: [id], newPersonGroupId: personGroupId });
  }

  /** Removes the pets that were left without a picture */
  private async cleanup(): Promise<void> {
    await this.jobRepository.run({ name: JobName.PersonCleanup });
    for (const table of ['asset_face', 'person', 'pet_search'] as const) {
      await this.databaseRepository.vacuum({ analyze: true, table });
    }
  }
}
