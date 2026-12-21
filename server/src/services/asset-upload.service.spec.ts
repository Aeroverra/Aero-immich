import { UnauthorizedException } from '@nestjs/common';
import { ASSET_VISIBILITY_DEPENDENT_PATHS } from 'src/constants.js';
import { AssetMediaStatus } from 'src/dtos/asset-media-response.dto.js';
import { AssetStatus, AssetVisibility, DeletedReimportMode, JobName, JobStatus, UserMetadataKey } from 'src/enum.js';
import { Resource } from 'src/resource-paths.js';
import { AssetUploadService } from 'src/services/asset-upload.service.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { factory } from 'test/small.factory.js';
import { ServiceMocks, expectResourceEvents, makeStream, newTestService } from 'test/utils.js';

const deletedReimportPreferences = (mode: DeletedReimportMode) => [
  { key: UserMetadataKey.Preferences, value: { deletedReimport: { mode } } },
];

describe(AssetUploadService.name, () => {
  let sut: AssetUploadService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetUploadService));
  });

  describe('startUpload', () => {
    it('should reject a shared link without upload permission', async () => {
      const auth = AuthFactory.from().sharedLink({ allowUpload: false }).build();

      await expect(sut.startUpload(auth, {} as any, {} as any, {} as any)).rejects.toThrow(UnauthorizedException);
    });

    it('should answer a previously deleted file with a duplicate before it is sent in skip mode', async () => {
      const auth = AuthFactory.create();
      const checksum = Buffer.from('checksum');
      const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), send: vi.fn() };
      const dto = {
        isResumable: true,
        isComplete: true,
        checksum,
        assetData: { originalFileName: 'test.jpg' },
        uploadLength: 1024,
        contentLength: 1024,
      };
      mocks.systemMetadata.get.mockResolvedValue({});
      mocks.asset.getUploadAssetIdByChecksum.mockResolvedValue(undefined);
      mocks.assetDeletedChecksum.get.mockResolvedValue({
        assetId: 'deleted-asset-id',
        originalFileName: 'test.jpg',
        deletedAt: new Date(),
      });
      mocks.user.getMetadata.mockResolvedValue(deletedReimportPreferences(DeletedReimportMode.Skip));

      await sut.startUpload(auth, {} as any, res as any, dto as any);

      expect(res.send).toHaveBeenCalledWith({ id: 'deleted-asset-id', status: AssetMediaStatus.DUPLICATE });
      expect(res.setHeader).toHaveBeenCalledWith('Upload-Complete', '?1');
      expect(mocks.assetUpload.create).not.toHaveBeenCalled();
      expect(mocks.assetDeletedChecksum.markReimported).toHaveBeenCalledWith(
        auth.user.id,
        checksum,
        DeletedReimportMode.Skip,
      );
      expect(mocks.event.emit).toHaveBeenCalledWith('AssetDeletedReimport', { userId: auth.user.id });
    });
  });

  describe('onStart', () => {
    const assetData = {
      originalFileName: 'test.jpg',
      fileCreatedAt: new Date('2025-01-01T00:00:00Z'),
      fileModifiedAt: new Date('2025-01-01T12:00:00Z'),
      isFavorite: false,
    };
    const checksum = Buffer.from('checksum');
    const auth = AuthFactory.create();
    const overQuota = AuthFactory.create({ quotaSizeInBytes: 2000, quotaUsageInBytes: 1500 });

    it.each([
      ['an unsupported file type', auth, { ...assetData, originalFileName: 'document.xyz' }, 'unsupported file type'],
      ['an upload over quota', overQuota, assetData, 'Quota has been exceeded!'],
      [
        'a live photo video the shared link cannot access',
        AuthFactory.from().sharedLink().build(),
        { ...assetData, livePhotoVideoId: factory.uuid() },
        'Not found or no asset.update permission',
      ],
    ])('should reject %s before creating the upload', async (_, auth, data, message) => {
      mocks.assetUpload.getByChecksum.mockResolvedValue(void 0);

      await expect(sut.onStart(auth, data, checksum, 1024)).rejects.toThrow(message);

      expect(mocks.assetUpload.create).not.toHaveBeenCalled();
    });

    it('should return the existing upload of the same file when over quota', async () => {
      const existing = {
        id: factory.uuid(),
        path: '/upload/existing.jpg',
        createdAt: new Date('2025-01-01T00:00:00Z'),
      };
      mocks.assetUpload.getByChecksum.mockResolvedValue(existing);

      await expect(sut.onStart(overQuota, assetData, checksum, 1024)).resolves.toBe(existing);

      expect(mocks.assetUpload.create).not.toHaveBeenCalled();
    });
  });

  describe('onComplete', () => {
    it('should notify and queue metadata extraction only after the commit and utimes finish', async () => {
      const [assetId, albumId, motionAssetId] = [factory.uuid(), factory.uuid(), factory.uuid()];
      const userIds = [factory.uuid()];
      const checksum = Buffer.from('checksum');
      const auth = AuthFactory.from().sharedLink({ albumId }).build();
      mocks.assetUpload.complete.mockResolvedValue({
        duplicateId: null,
        motionId: motionAssetId,
        albumUserIds: userIds,
      });
      mocks.storage.utimes.mockResolvedValue();
      mocks.event.emit.mockImplementation(() => {
        expect(mocks.assetUpload.complete).toHaveResolved();
        return Promise.resolve();
      });
      mocks.job.queue.mockImplementation(() => {
        expect(mocks.assetUpload.complete).toHaveResolved();
        expect(mocks.storage.utimes).toHaveResolved();
        return Promise.resolve();
      });

      const path = `/upload/${assetId}.jpg`;
      await expect(sut.onComplete(auth, assetId, path, checksum, checksum, new Date())).resolves.toEqual({
        id: assetId,
        status: AssetMediaStatus.CREATED,
      });

      expect(mocks.event.emit).toHaveBeenCalledWith('AssetHide', { assetId: motionAssetId, userId: auth.user.id });
      expect(mocks.event.emit).toHaveBeenCalledWith('AlbumUpdate', { id: albumId, userIds, recipientIds: userIds });
    });

    it('should leave the upload pending if setting the file time fails', async () => {
      const assetId = factory.uuid();
      const checksum = Buffer.from('checksum');
      mocks.storage.utimes.mockRejectedValue(new Error('EPERM'));

      await expect(
        sut.onComplete(AuthFactory.create(), assetId, `/upload/${assetId}.jpg`, checksum, checksum, new Date()),
      ).rejects.toThrow('EPERM');

      expect(mocks.assetUpload.complete).not.toHaveBeenCalled();
    });

    describe('of a previously deleted file', () => {
      const remembered = { assetId: 'deleted-asset-id', originalFileName: 'test.jpg', deletedAt: new Date() };

      beforeEach(() => {
        mocks.storage.utimes.mockResolvedValue();
        mocks.event.emit.mockResolvedValue();
        mocks.job.queue.mockResolvedValue();
        mocks.assetDeletedChecksum.get.mockResolvedValue(remembered);
      });

      it('should not keep the file and answer with a duplicate in skip mode', async () => {
        const assetId = factory.uuid();
        const checksum = Buffer.from('checksum');
        const auth = AuthFactory.create();
        const path = `/upload/${assetId}.jpg`;
        mocks.user.getMetadata.mockResolvedValue(deletedReimportPreferences(DeletedReimportMode.Skip));
        mocks.assetUpload.getSidecarPath.mockResolvedValue(undefined);
        mocks.assetUpload.delete.mockResolvedValue();

        await expect(sut.onComplete(auth, assetId, path, checksum, checksum, new Date())).resolves.toEqual({
          id: remembered.assetId,
          status: AssetMediaStatus.DUPLICATE,
        });

        expect(mocks.assetUpload.complete).not.toHaveBeenCalled();
        expect(mocks.storage.unlink).toHaveBeenCalledWith(path);
        expect(mocks.assetUpload.delete).toHaveBeenCalledWith(assetId);
        expect(mocks.assetDeletedChecksum.markReimported).toHaveBeenCalledWith(
          auth.user.id,
          checksum,
          DeletedReimportMode.Skip,
        );
        expect(mocks.event.emit).toHaveBeenCalledWith('AssetDeletedReimport', { userId: auth.user.id });
      });

      it('should keep the file and move it to the trash in trash mode', async () => {
        const assetId = factory.uuid();
        const checksum = Buffer.from('checksum');
        const auth = AuthFactory.create();
        mocks.user.getMetadata.mockResolvedValue(deletedReimportPreferences(DeletedReimportMode.Trash));
        mocks.assetUpload.complete.mockResolvedValue({ duplicateId: null, motionId: null });

        await expect(
          sut.onComplete(auth, assetId, `/upload/${assetId}.jpg`, checksum, checksum, new Date()),
        ).resolves.toEqual({ id: assetId, status: AssetMediaStatus.CREATED });

        expect(mocks.asset.updateAll).toHaveBeenCalledWith([assetId], {
          deletedAt: expect.any(Date),
          status: AssetStatus.Trashed,
        });
        expect(mocks.event.emit).toHaveBeenCalledWith('AssetTrashAll', { assetIds: [assetId], userId: auth.user.id });
        expect(mocks.assetDeletedChecksum.markReimported).toHaveBeenCalledWith(
          auth.user.id,
          checksum,
          DeletedReimportMode.Trash,
        );
        expectResourceEvents(mocks, {
          userIds: [auth.user.id],
          changed: [Resource.assets(), ...ASSET_VISIBILITY_DEPENDENT_PATHS],
        });
      });

      it('should never check the motion part of a live photo', async () => {
        const assetId = factory.uuid();
        const checksum = Buffer.from('checksum');
        mocks.assetUpload.complete.mockResolvedValue({ duplicateId: null, motionId: null });

        await sut.onComplete(
          AuthFactory.create(),
          assetId,
          `/upload/${assetId}.jpg`,
          checksum,
          checksum,
          new Date(),
          AssetVisibility.Hidden,
        );

        expect(mocks.assetDeletedChecksum.get).not.toHaveBeenCalled();
        expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      });
    });
  });

  describe('removeStaleUploads', () => {
    beforeAll(() => {
      vi.useFakeTimers({ now: new Date('2025-01-04T00:00:00Z') });
    });

    afterAll(() => {
      vi.useRealTimers();
    });

    it('should queue a cleanup job per upload older than the max age', async () => {
      const ids = [factory.uuid(), factory.uuid()];
      mocks.assetJob.streamForAssetUploadCleanupJob.mockReturnValue(makeStream(ids.map((id) => ({ id }))));

      await sut.removeStaleUploads();

      expect(mocks.assetJob.streamForAssetUploadCleanupJob).toHaveBeenCalledWith(new Date('2025-01-01T00:00:00Z'));
      expect(mocks.job.queueAll).toHaveBeenCalledWith(
        ids.map((id) => ({ name: JobName.AssetUploadCleanup, data: { id } })),
      );
    });
  });

  describe('removeStaleUpload', () => {
    it('should cancel a stale upload', async () => {
      const assetId = factory.uuid();
      const path = `/upload/${assetId}/file.jpg`;
      mocks.assetJob.getForAssetUploadCleanupJob.mockResolvedValue({ path });
      mocks.assetUpload.getSidecarPath.mockResolvedValue({ sidecarPath: `${path}.xmp` });
      mocks.assetUpload.delete.mockResolvedValue();

      await expect(sut.removeStaleUpload({ id: assetId })).resolves.toBe(JobStatus.Success);

      expect(mocks.storage.unlink).toHaveBeenCalledWith(path);
      expect(mocks.storage.unlink).toHaveBeenCalledWith(`${path}.xmp`);
      expect(mocks.assetUpload.delete).toHaveBeenCalledWith(assetId);
    });
  });
});
