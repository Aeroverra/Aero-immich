import { BadRequestException } from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import { SystemConfig, defaults } from 'src/dtos/config.dto.js';
import { ImmichWorker, JobName, QueueCommand, QueueName } from 'src/enum.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { Resource } from 'src/resource-paths.js';
import { QueueService } from 'src/services/queue.service.js';
import { SystemConfigService } from 'src/services/system-config.service.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { mockAdmins } from 'test/repositories/user.repository.mock.js';
import { factory } from 'test/small.factory.js';
import { ServiceMocks, expectResourceEvents, newTestService } from 'test/utils.js';

describe(QueueService.name, () => {
  let sut: QueueService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(QueueService));

    mocks.config.getWorker.mockReturnValue(ImmichWorker.Microservices);
    mocks.user.getAdminIds.mockResolvedValue([]);
  });

  it('should work', () => {
    expect(sut).toBeDefined();
  });

  describe('onBootstrap', () => {
    it('should set up the queues without starting the workers', () => {
      sut.onBootstrap();

      expect(mocks.job.setup).toHaveBeenCalledOnce();
      expect(mocks.job.startWorkers).not.toHaveBeenCalled();
    });
  });

  describe('onStartWorkers', () => {
    it('should start the workers with the configured concurrency', async () => {
      await sut.onStartWorkers();

      expect(mocks.job.startWorkers).toHaveBeenCalledOnce();
      expect(mocks.job.setConcurrency).toHaveBeenCalledTimes(Object.values(QueueName).length);
      expect(mocks.job.setConcurrency).toHaveBeenCalledWith(QueueName.BackgroundTask, 5);
      expect(mocks.job.startWorkers.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.job.setConcurrency.mock.invocationCallOrder[0],
      );
    });

    it('should not start the workers before machine learning is set up', async () => {
      const services = new Map<unknown, unknown>([[QueueService, sut]]);
      const moduleRef = { get: (token: unknown) => (token === Reflector ? new Reflector() : services.get(token)) };
      const eventRepository = new EventRepository(
        moduleRef as unknown as ModuleRef,
        mocks.config as unknown as ConfigRepository,
        mocks.logger as unknown as LoggingRepository,
      );
      const { sut: systemConfigService, mocks: systemConfigMocks } = newTestService(SystemConfigService, {
        event: eventRepository,
      });
      services.set(SystemConfigService, systemConfigService);
      eventRepository.setup({ services: [SystemConfigService, QueueService] });

      await eventRepository.emit('AppBootstrap');

      expect(systemConfigMocks.machineLearning.setup).toHaveBeenCalledOnce();
      expect(mocks.job.startWorkers).toHaveBeenCalledOnce();
      expect(systemConfigMocks.machineLearning.setup.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.job.startWorkers.mock.invocationCallOrder[0],
      );
    });
  });

  describe('onConfigUpdate', () => {
    it('should update concurrency', () => {
      sut.onConfigUpdate({ newConfig: defaults, oldConfig: {} as SystemConfig });

      expect(mocks.job.setConcurrency).toHaveBeenCalledTimes(24);
      expect(mocks.job.setConcurrency).toHaveBeenCalledWith(QueueName.Takeout, 2);
      expect(mocks.job.setConcurrency).toHaveBeenNthCalledWith(5, QueueName.FacialRecognition, 1);
      expect(mocks.job.setConcurrency).toHaveBeenNthCalledWith(7, QueueName.DuplicateDetection, 1);
      expect(mocks.job.setConcurrency).toHaveBeenNthCalledWith(8, QueueName.AutoStack, 1);
      expect(mocks.job.setConcurrency).toHaveBeenNthCalledWith(9, QueueName.BackgroundTask, 5);
      expect(mocks.job.setConcurrency).toHaveBeenNthCalledWith(10, QueueName.StorageTemplateMigration, 1);
    });
  });

  describe('handleNightlyJobs', () => {
    it('should run the scheduled jobs', async () => {
      await sut.handleNightlyJobs();

      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.AssetDeleteCheck },
        { name: JobName.UserDeleteCheck },
        { name: JobName.PersonCleanup },
        { name: JobName.MemoryCleanup },
        { name: JobName.SessionCleanup },
        { name: JobName.AuthChallengeCleanup },
        { name: JobName.HlsSessionCleanup },
        { name: JobName.AuditTableCleanup },
        { name: JobName.MemoryGenerate },
        { name: JobName.UserSyncUsage },
        { name: JobName.AssetUploadCleanupQueueAll },
        { name: JobName.AssetGenerateThumbnailsQueueAll, data: { force: false } },
        { name: JobName.AutoStackQueueAll, data: { force: false } },
        { name: JobName.AssetAnalyzeVideoFramesQueueAll, data: { force: false, nightly: true } },
        { name: JobName.FacialRecognitionQueueAll, data: { force: false, nightly: true } },
      ]);
    });

    it('should leave the person suggestions to the facial recognition run, which skips while a job waits behind it', async () => {
      await sut.handleNightlyJobs();

      const [jobs] = mocks.job.queueAll.mock.calls[0];
      expect(jobs.map(({ name }) => name)).not.toContain(JobName.PersonSuggestionsQueueAll);
    });

    it('should not analyze missed videos when that nightly task is off', async () => {
      mocks.systemMetadata.get.mockResolvedValue({ nightlyTasks: { missingVideoFrames: false } });

      await sut.handleNightlyJobs();

      const [jobs] = mocks.job.queueAll.mock.calls[0];
      expect(jobs.map(({ name }) => name)).not.toContain(JobName.AssetAnalyzeVideoFramesQueueAll);
    });
  });

  describe('getAllJobStatus', () => {
    it('should get all job statuses', async () => {
      const stats = factory.queueStatistics({ active: 1 });
      const expected = { jobCounts: stats, queueStatus: { isActive: true, isPaused: true } };

      mocks.job.getJobCounts.mockResolvedValue(stats);
      mocks.job.isPaused.mockResolvedValue(true);

      await expect(sut.getAllLegacy(factory.auth())).resolves.toEqual({
        [QueueName.BackgroundTask]: expected,
        [QueueName.DuplicateDetection]: expected,
        [QueueName.AutoStack]: expected,
        [QueueName.SmartSearch]: expected,
        [QueueName.MetadataExtraction]: expected,
        [QueueName.Search]: expected,
        [QueueName.StorageTemplateMigration]: expected,
        [QueueName.Migration]: expected,
        [QueueName.ThumbnailGeneration]: expected,
        [QueueName.VideoConversion]: expected,
        [QueueName.FaceDetection]: expected,
        [QueueName.FacialRecognition]: expected,
        [QueueName.Sidecar]: expected,
        [QueueName.Library]: expected,
        [QueueName.Notification]: expected,
        [QueueName.BackupDatabase]: expected,
        [QueueName.Ocr]: expected,
        [QueueName.FaceAttributes]: expected,
        [QueueName.Workflow]: expected,
        [QueueName.IntegrityCheck]: expected,
        [QueueName.Editor]: expected,
        [QueueName.VideoFrameAnalysis]: expected,
        [QueueName.Takeout]: expected,
        [QueueName.VideoTranscription]: expected,
      });
    });
  });

  describe('update', () => {
    it('should tell every admin when a queue is paused', async () => {
      const adminIds = mockAdmins(mocks.user);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.update(AuthFactory.create(), QueueName.MetadataExtraction, { isPaused: true });

      expectResourceEvents(mocks, {
        userIds: adminIds,
        changed: [Resource.queue({ name: QueueName.MetadataExtraction }), Resource.jobs()],
      });
    });

    it('should not tell anyone when nothing changes', async () => {
      mockAdmins(mocks.user);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.update(AuthFactory.create(), QueueName.MetadataExtraction, {});

      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should not pause the background task queue', async () => {
      mockAdmins(mocks.user);

      await expect(
        sut.update(AuthFactory.create(), QueueName.BackgroundTask, { isPaused: true }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.job.pause).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });
  });

  describe('emptyQueue', () => {
    it('should tell every admin', async () => {
      const adminIds = mockAdmins(mocks.user);

      await sut.emptyQueue(AuthFactory.create(), QueueName.MetadataExtraction, { failed: true });

      expectResourceEvents(mocks, {
        userIds: adminIds,
        changed: [Resource.queue({ name: QueueName.MetadataExtraction }), Resource.jobs()],
      });
    });
  });

  describe('handleCommand', () => {
    it.each([QueueCommand.Pause, QueueCommand.Resume, QueueCommand.Empty, QueueCommand.ClearFailed])(
      'should tell every admin after a %s command',
      async (command) => {
        const adminIds = mockAdmins(mocks.user);
        mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

        await sut.runCommandLegacy(QueueName.MetadataExtraction, { command, force: false });

        expectResourceEvents(mocks, {
          userIds: adminIds,
          changed: [Resource.queue({ name: QueueName.MetadataExtraction }), Resource.jobs()],
        });
      },
    );

    it('should not tell anyone after a start command', async () => {
      mockAdmins(mocks.user);
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.MetadataExtraction, { command: QueueCommand.Start, force: false });

      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should handle a pause command', async () => {
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.MetadataExtraction, { command: QueueCommand.Pause, force: false });

      expect(mocks.job.pause).toHaveBeenCalledWith(QueueName.MetadataExtraction);
    });

    it('should handle a resume command', async () => {
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.MetadataExtraction, { command: QueueCommand.Resume, force: false });

      expect(mocks.job.resume).toHaveBeenCalledWith(QueueName.MetadataExtraction);
    });

    it('should handle an empty command', async () => {
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.MetadataExtraction, { command: QueueCommand.Empty, force: false });

      expect(mocks.job.empty).toHaveBeenCalledWith(QueueName.MetadataExtraction);
    });

    it('should not start a job that is already running', async () => {
      mocks.job.isActive.mockResolvedValue(true);

      await expect(
        sut.runCommandLegacy(QueueName.VideoConversion, { command: QueueCommand.Start, force: false }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should handle a start automatic stacks command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.AutoStack, { command: QueueCommand.Start, force: true });

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.AutoStackQueueAll, data: { force: true } });
    });

    it('should handle a start video conversion command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.VideoConversion, { command: QueueCommand.Start, force: false });

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.AssetEncodeVideoQueueAll, data: { force: false } });
    });

    it('should handle a start storage template migration command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.StorageTemplateMigration, { command: QueueCommand.Start, force: false });

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.StorageTemplateMigration });
    });

    it('should handle a start smart search command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.SmartSearch, { command: QueueCommand.Start, force: false });

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.SmartSearchQueueAll, data: { force: false } });
    });

    it('should handle a start metadata extraction command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.MetadataExtraction, { command: QueueCommand.Start, force: false });

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetExtractMetadataQueueAll,
        data: { force: false },
      });
    });

    it('should handle a start sidecar command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.Sidecar, { command: QueueCommand.Start, force: false });

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.SidecarQueueAll, data: { force: false } });
    });

    it('should handle a start thumbnail generation command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.ThumbnailGeneration, { command: QueueCommand.Start, force: false });

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetGenerateThumbnailsQueueAll,
        data: { force: false },
      });
    });

    it('should handle a start face detection command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.FaceDetection, { command: QueueCommand.Start, force: false });

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.AssetDetectFacesQueueAll, data: { force: false } });
    });

    it('should handle a start facial recognition command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.FacialRecognition, { command: QueueCommand.Start, force: false });

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.FacialRecognitionQueueAll, data: { force: false } });
    });

    it('should handle a start backup database command', async () => {
      mocks.job.isActive.mockResolvedValue(false);
      mocks.job.getJobCounts.mockResolvedValue(factory.queueStatistics());

      await sut.runCommandLegacy(QueueName.BackupDatabase, { command: QueueCommand.Start, force: false });

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.DatabaseBackup, data: { force: false } });
    });

    it('should throw a bad request when an invalid queue is used', async () => {
      mocks.job.isActive.mockResolvedValue(false);

      await expect(
        sut.runCommandLegacy(QueueName.BackgroundTask, { command: QueueCommand.Start, force: false }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });
  });
});
