import { AssetVisibility, JobName, JobStatus, PetSpecies, QueueName, SourceType } from 'src/enum.js';
import { PetService } from 'src/services/pet.service.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, makeStream, newTestService } from 'test/utils.js';

const enabled = { machineLearning: { petRecognition: { enabled: true } } };

const newPet = (dto: Record<string, unknown> = {}) => ({
  id: 'pet-1',
  assetId: 'asset-1',
  personGroupId: null,
  sourceType: SourceType.MachineLearning,
  embedding: '[1]',
  species: PetSpecies.Dog,
  modelName: 'pet-recognition-large',
  ownerId: 'user-1',
  visibility: AssetVisibility.Timeline,
  fileCreatedAt: new Date('2024-01-01'),
  clusterGroupId: 'cluster-1',
  ...dto,
});

const newMatch = (id: string) => ({
  id,
  assetId: newUuid(),
  personGroupId: null,
  distance: 0.1,
});

describe(PetService.name, () => {
  let sut: PetService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(PetService));
    mocks.systemMetadata.get.mockResolvedValue(enabled);
    mocks.database.withLock.mockImplementation((_, callback) => callback());
    mocks.pet.getOthersOnAsset.mockResolvedValue([]);
  });

  it('should skip every job when pet recognition is off, which is the default', async () => {
    mocks.systemMetadata.get.mockResolvedValue({});

    await expect(sut.handleQueueDetectPets({ force: true })).resolves.toBe(JobStatus.Skipped);
    await expect(sut.handleDetectPets({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);
    await expect(sut.handleQueueRecognizePets({ force: true })).resolves.toBe(JobStatus.Skipped);
    await expect(sut.handleRecognizePet({ id: 'pet-1' })).resolves.toBe(JobStatus.Skipped);

    expect(mocks.pet.deleteDetected).not.toHaveBeenCalled();
    expect(mocks.pet.unassignDetected).not.toHaveBeenCalled();
    expect(mocks.machineLearning.detectPets).not.toHaveBeenCalled();
  });

  describe('handleQueueDetectPets', () => {
    it('should queue missing photos without deleting anything', async () => {
      mocks.assetJob.streamForDetectPetsJob.mockReturnValue(makeStream([{ id: 'asset-1' }]));

      await sut.handleQueueDetectPets({ force: false });

      expect(mocks.assetJob.streamForDetectPetsJob).toHaveBeenCalledWith(false, 'pet-recognition-large');
      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.AssetDetectPets, data: { id: 'asset-1' } }]);
      expect(mocks.pet.deleteDetected).not.toHaveBeenCalled();
    });
  });

  describe('handleDetectPets', () => {
    it('should fail without a preview and skip a hidden asset', async () => {
      mocks.assetJob.getForDetectPetsJob.mockResolvedValue(void 0);
      await expect(sut.handleDetectPets({ id: 'asset-1' })).resolves.toBe(JobStatus.Failed);

      mocks.assetJob.getForDetectPetsJob.mockResolvedValue({
        visibility: AssetVisibility.Hidden,
        previewFile: { path: 'preview.jpg' },
      } as never);
      await expect(sut.handleDetectPets({ id: 'asset-1' })).resolves.toBe(JobStatus.Skipped);
    });

    it('should not count a photo as read when the machine learning service cannot detect pets', async () => {
      mocks.assetJob.getForDetectPetsJob.mockResolvedValue({
        id: 'asset-1',
        visibility: AssetVisibility.Timeline,
        previewFile: { path: 'preview.jpg' },
        faces: [],
        edits: [],
      } as never);
      mocks.machineLearning.detectPets.mockRejectedValue(new Error('failed for all URLs'));

      await expect(sut.handleDetectPets({ id: 'asset-1' })).rejects.toThrow('failed for all URLs');
      expect(mocks.asset.upsertJobStatus).not.toHaveBeenCalled();
    });
  });

  describe('handleQueueRecognizePets', () => {
    it('should not queue pets again while recognition jobs are waiting', async () => {
      mocks.job.getJobCounts.mockResolvedValue({ active: 1, completed: 0, failed: 0, delayed: 0, waiting: 2 });

      await expect(sut.handleQueueRecognizePets({ force: false })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.job.waitForQueueCompletion).toHaveBeenCalledWith(
        QueueName.ThumbnailGeneration,
        QueueName.PetDetection,
      );
      expect(mocks.pet.streamUnassigned).not.toHaveBeenCalled();
    });
  });

  describe('handleRecognizePet', () => {
    it('should skip a pet that has a name, or was read by another model', async () => {
      mocks.pet.getForRecognition.mockResolvedValue(newPet({ personGroupId: 'group-1' }) as never);
      await expect(sut.handleRecognizePet({ id: 'pet-1' })).resolves.toBe(JobStatus.Skipped);

      mocks.pet.getForRecognition.mockResolvedValue(newPet({ modelName: 'other' }) as never);
      await expect(sut.handleRecognizePet({ id: 'pet-1' })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.pet.search).not.toHaveBeenCalled();
    });

    it('should try a pet with few matches again after the others', async () => {
      mocks.pet.getForRecognition.mockResolvedValue(newPet() as never);
      mocks.pet.search.mockResolvedValue([newMatch('pet-1'), newMatch('pet-2')]);

      await expect(sut.handleRecognizePet({ id: 'pet-1' })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.PetRecognition,
        data: { id: 'pet-1', deferred: true },
      });
    });

    it('should not start a pet from an archived photo', async () => {
      mocks.pet.getForRecognition.mockResolvedValue(newPet({ visibility: AssetVisibility.Archive }) as never);
      mocks.pet.search
        .mockResolvedValueOnce([newMatch('pet-1'), newMatch('pet-2'), newMatch('pet-3')])
        .mockResolvedValueOnce([]);

      await expect(sut.handleRecognizePet({ id: 'pet-1', deferred: true })).resolves.toBe(JobStatus.Success);
      expect(mocks.person.createGroup).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });
  });
});
