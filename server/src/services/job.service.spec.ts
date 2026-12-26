import { AssetType, ImmichWorker, JobName, JobStatus, QueueName } from 'src/enum.js';
import { JobService } from 'src/services/job.service.js';
import type { JobItem } from 'src/types.js';
import { AUTO_STACK_UPLOAD_DELAY } from 'src/utils/auto-stack.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe(JobService.name, () => {
  let sut: JobService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(JobService));

    mocks.config.getWorker.mockReturnValue(ImmichWorker.Microservices);
  });

  it('should work', () => {
    expect(sut).toBeDefined();
  });

  describe('onJobRun', () => {
    it('should queue metadata extraction when sidecar discovery is skipped', async () => {
      const job: JobItem = { name: JobName.SidecarCheck, data: { id: 'asset-1', source: 'upload' } };
      mocks.job.run.mockResolvedValue(JobStatus.Skipped);

      await sut.onJobRun(QueueName.Sidecar, job);

      expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({
        name: JobName.AssetExtractMetadata,
        data: job.data,
      });
    });

    it('should process a successful job', async () => {
      mocks.job.run.mockResolvedValue(JobStatus.Success);

      const job: JobItem = { name: JobName.FileDelete, data: { files: ['path/to/file'] } };
      await sut.onJobRun(QueueName.BackgroundTask, job);

      expect(mocks.event.emit).toHaveBeenCalledWith('JobStart', QueueName.BackgroundTask, job);
      expect(mocks.event.emit).toHaveBeenCalledWith('JobSuccess', { job, response: JobStatus.Success });
      expect(mocks.event.emit).toHaveBeenCalledWith('JobComplete', QueueName.BackgroundTask, job);
      expect(mocks.logger.error).not.toHaveBeenCalled();
    });

    it('should emit JobError and rethrow when a job handler throws', async () => {
      const error = new Error('Job execution failed');
      mocks.job.run.mockRejectedValue(error);

      const job: JobItem = { name: JobName.FileDelete, data: { files: ['path/to/file'] } };
      await expect(sut.onJobRun(QueueName.BackgroundTask, job)).rejects.toThrow(error);

      expect(mocks.event.emit).toHaveBeenCalledWith('JobStart', QueueName.BackgroundTask, job);
      expect(mocks.event.emit).toHaveBeenCalledWith('JobError', { job, error });
      expect(mocks.event.emit).toHaveBeenCalledWith('JobComplete', QueueName.BackgroundTask, job);
      expect(mocks.event.emit).not.toHaveBeenCalledWith('JobSuccess', expect.anything());
    });

    it.each([JobStatus.Success, JobStatus.Skipped])(
      'should queue metadata extraction after a %s sidecar check and preserve its source',
      async (status) => {
        mocks.job.run.mockResolvedValue(status);
        const job: JobItem = { name: JobName.SidecarCheck, data: { id: 'asset-1', source: 'upload' } };

        await sut.onJobRun(QueueName.Sidecar, job);

        expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({
          name: JobName.AssetExtractMetadata,
          data: { id: 'asset-1', source: 'upload' },
        });
        expect(mocks.job.queueAll).not.toHaveBeenCalled();
      },
    );

    it('should not queue metadata extraction after a failed sidecar check', async () => {
      mocks.job.run.mockResolvedValue(JobStatus.Failed);

      await sut.onJobRun(QueueName.Sidecar, { name: JobName.SidecarCheck, data: { id: 'asset-1', source: 'upload' } });

      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    const tests: Array<{ item: JobItem; jobs: JobName[]; stub?: any }> = [
      {
        item: { name: JobName.StorageTemplateMigrationSingle, data: { id: 'asset-1', source: 'upload' } },
        jobs: [JobName.AssetGenerateThumbnails],
      },
      {
        item: { name: JobName.StorageTemplateMigrationSingle, data: { id: 'asset-1' } },
        jobs: [],
      },
      {
        item: { name: JobName.PersonGenerateThumbnail, data: { ownerId: 'owner-1', personGroupId: 'person-group-1' } },
        jobs: [],
      },
      {
        item: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1' } },
        jobs: [],
        stub: [AssetFactory.create({ id: 'asset-1' })],
      },
      {
        item: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1' } },
        jobs: [],
        stub: [AssetFactory.create({ id: 'asset-1', type: AssetType.Video })],
      },
      {
        item: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1', source: 'upload' } },
        jobs: [JobName.SmartSearch, JobName.AssetDetectFaces, JobName.Ocr],
        stub: [AssetFactory.create({ id: 'asset-1', livePhotoVideoId: newUuid() })],
      },
      {
        item: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1', source: 'upload' } },
        jobs: [JobName.SmartSearch, JobName.AssetDetectFaces, JobName.Ocr, JobName.AssetEncodeVideo],
        stub: [AssetFactory.create({ id: 'asset-1', type: AssetType.Video })],
      },
      {
        item: { name: JobName.SmartSearch, data: { id: 'asset-1' } },
        jobs: [],
      },
      {
        item: { name: JobName.SmartSearch, data: { id: 'asset-1', source: 'upload' } },
        jobs: [JobName.AssetDetectDuplicates, JobName.AutoStack],
      },
      {
        item: { name: JobName.AssetDetectFaces, data: { id: 'asset-1' } },
        jobs: [JobName.AssetDetectFaceAttributes],
      },
      {
        item: { name: JobName.AssetDetectFaceAttributes, data: { id: 'asset-1' } },
        jobs: [JobName.AutoStack],
      },
      {
        item: { name: JobName.AssetDetectFaces, data: { id: 'asset-1', source: 'upload' } },
        jobs: [JobName.AssetDetectFaceAttributes],
      },
      {
        item: { name: JobName.FacialRecognition, data: { id: 'asset-1' } },
        jobs: [],
      },
    ];

    it('should pass the upload source from face detection to face attributes', async () => {
      mocks.job.run.mockResolvedValue(JobStatus.Success);

      await sut.onJobRun(QueueName.FaceDetection, {
        name: JobName.AssetDetectFaces,
        data: { id: 'asset-1', source: 'upload' },
      });

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetDetectFaceAttributes,
        data: { id: 'asset-1', source: 'upload' },
      });
    });

    it('should analyze video frames after face detection of an upload when enabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { videoFrameAnalysis: { enabled: true } } });
      mocks.asset.getByIds.mockResolvedValue([AssetFactory.create({ id: 'asset-1', type: AssetType.Video })]);
      mocks.job.run.mockResolvedValue(JobStatus.Success);

      await sut.onJobRun(QueueName.FaceDetection, {
        name: JobName.AssetDetectFaces,
        data: { id: 'asset-1', source: 'upload' },
      });

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetAnalyzeVideoFrames,
        data: { id: 'asset-1', source: 'upload' },
      });
    });

    it('should wait for the rest of a burst after the face attributes of an upload', async () => {
      mocks.job.run.mockResolvedValue(JobStatus.Success);

      await sut.onJobRun(QueueName.FaceAttributes, {
        name: JobName.AssetDetectFaceAttributes,
        data: { id: 'asset-1', source: 'upload' },
      });

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AutoStack,
        data: { id: 'asset-1', delay: AUTO_STACK_UPLOAD_DELAY },
      });
    });

    it('should refresh the automatic stack of an asset whose face attributes were computed again', async () => {
      mocks.job.run.mockResolvedValue(JobStatus.Skipped);

      await sut.onJobRun(QueueName.FaceAttributes, {
        name: JobName.AssetDetectFaceAttributes,
        data: { id: 'asset-1' },
      });

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.AutoStack, data: { id: 'asset-1', refresh: true } });
    });

    it('should transcribe an uploaded video when video transcription is enabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { videoTranscription: { enabled: true } } });
      mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([
        AssetFactory.create({ id: 'asset-1', type: AssetType.Video }),
      ] as never);
      mocks.job.run.mockResolvedValue(JobStatus.Success);

      await sut.onJobRun(QueueName.ThumbnailGeneration, {
        name: JobName.AssetGenerateThumbnails,
        data: { id: 'asset-1', source: 'upload' },
      });

      expect(mocks.job.queueAll).toHaveBeenCalledWith(
        expect.arrayContaining([{ name: JobName.AssetTranscribeVideo, data: { id: 'asset-1' } }]),
      );
    });

    it.each([
      { enabled: true, times: 1 },
      { enabled: false, times: 0 },
    ])('should detect pets after the thumbnails: $enabled', async ({ enabled, times }) => {
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { petRecognition: { enabled } } });
      mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([
        AssetFactory.create({ id: 'asset-1' }),
      ] as never);
      mocks.job.run.mockResolvedValue(JobStatus.Success);

      await sut.onJobRun(QueueName.ThumbnailGeneration, {
        name: JobName.AssetGenerateThumbnails,
        data: { id: 'asset-1', source: 'upload' },
      });

      const names = mocks.job.queueAll.mock.calls.flatMap(([jobs]) => jobs.map(({ name }) => name));
      expect(names.filter((name) => name === JobName.AssetDetectPets)).toHaveLength(times);
    });

    it('should not transcribe a video whose thumbnails were regenerated', async () => {
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { videoTranscription: { enabled: true } } });
      mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([
        AssetFactory.create({ id: 'asset-1', type: AssetType.Video }),
      ] as never);
      mocks.job.run.mockResolvedValue(JobStatus.Success);

      await sut.onJobRun(QueueName.ThumbnailGeneration, {
        name: JobName.AssetGenerateThumbnails,
        data: { id: 'asset-1', notify: true },
      });

      expect(mocks.job.queueAll).not.toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ name: JobName.AssetTranscribeVideo })]),
      );
    });

    it('should not analyze video frames of an uploaded photo', async () => {
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { videoFrameAnalysis: { enabled: true } } });
      mocks.asset.getByIds.mockResolvedValue([AssetFactory.create({ id: 'asset-1' })]);
      mocks.job.run.mockResolvedValue(JobStatus.Success);

      await sut.onJobRun(QueueName.FaceDetection, {
        name: JobName.AssetDetectFaces,
        data: { id: 'asset-1', source: 'upload' },
      });

      expect(mocks.job.queue).not.toHaveBeenCalledWith(
        expect.objectContaining({ name: JobName.AssetAnalyzeVideoFrames }),
      );
    });

    for (const { item, jobs, stub } of tests) {
      it(`should queue ${jobs.length} jobs when a ${item.name} job finishes successfully`, async () => {
        if (stub) {
          mocks.asset.getById.mockResolvedValue(stub[0]);
          mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue(stub);
        }

        mocks.job.run.mockResolvedValue(JobStatus.Success);

        await sut.onJobRun(QueueName.BackgroundTask, item);

        if (jobs.length > 1) {
          expect(mocks.job.queueAll).toHaveBeenCalledWith(
            jobs.map((jobName) => ({ name: jobName, data: expect.anything() })),
          );
        } else {
          expect(mocks.job.queue).toHaveBeenCalledTimes(jobs.length);
          for (const jobName of jobs) {
            expect(mocks.job.queue).toHaveBeenCalledWith({ name: jobName, data: expect.anything() });
          }
        }
      });

      it(`should not queue any jobs when ${item.name} fails`, async () => {
        mocks.job.run.mockResolvedValue(JobStatus.Failed);

        await sut.onJobRun(QueueName.BackgroundTask, item);

        expect(mocks.job.queueAll).not.toHaveBeenCalled();
      });
    }
  });
});
