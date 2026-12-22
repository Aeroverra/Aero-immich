import { Kysely } from 'kysely';
import { AssetFileType, AssetType, SourceType } from 'src/enum.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

const consume = async <T>(generator: AsyncIterableIterator<T>) => {
  const values: T[] = await Array.fromAsync(generator);

  return values;
};

let defaultDatabase: Kysely<DB>;

// eslint-disable-next-line unicorn/no-unnecessary-parameters
const setup = (db?: Kysely<DB>) => {
  const { ctx } = newMediumService(BaseService, {
    database: db || defaultDatabase,
    real: [],
    mock: [LoggingRepository],
  });
  return { ctx, sut: ctx.get(AssetJobRepository) };
};

// an asset with a preview that had its faces detected
const newDetectedAsset = async (ctx: ReturnType<typeof setup>['ctx'], rotationChecked = false) => {
  const { user } = await ctx.newUser();
  const { asset } = await ctx.newAsset({ ownerId: user.id });
  await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, path: 'preview.jpg' });
  await ctx.newJobStatus({ assetId: asset.id });
  await ctx.database
    .updateTable('asset_job_status')
    .set({ facesRecognizedAt: new Date(), facesRotationCheckedAt: rotationChecked ? new Date() : null })
    .where('assetId', '=', asset.id)
    .execute();
  return asset;
};

const ids = async (stream: AsyncIterableIterator<{ id: string }>) => {
  const rows = await consume(stream);
  return rows.map(({ id }) => id);
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(AssetJobRepository.name, () => {
  describe('streamForThumbnailJob', () => {
    it('should work', async () => {
      const { sut } = setup();
      const stream = sut.streamForThumbnailJob({ force: false, fullsizeEnabled: false });
      await expect(stream.next()).resolves.toEqual({ done: true, value: undefined });
    });

    it('should queue an asset with missing thumbnails', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newJobStatus({ assetId: asset.id, metadataExtractedAt: new Date() });

      const stream = sut.streamForThumbnailJob({ force: false, fullsizeEnabled: false });
      await expect(consume(stream)).resolves.toEqual([expect.objectContaining({ id: asset.id })]);
    });

    it('should skip assets without missing thumbnails', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, thumbhash: Buffer.from('fake-thumbhash-buffer') });
      await ctx.newJobStatus({ assetId: asset.id, metadataExtractedAt: new Date() });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Thumbnail, path: 'thumbnail.jpg' });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, path: 'preview.jpg' });

      const stream = sut.streamForThumbnailJob({ force: false, fullsizeEnabled: false });
      await expect(consume(stream)).resolves.not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: asset.id })]),
      );
    });

    it('should queue assets with a missing full size', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({
        ownerId: user.id,
        thumbhash: Buffer.from('fake-thumbhash-buffer'),
        originalFileName: 'photo.cr2',
      });
      await ctx.newJobStatus({ assetId: asset.id, metadataExtractedAt: new Date() });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Thumbnail, path: 'thumbnail.jpg' });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, path: 'preview.jpg' });

      const stream = sut.streamForThumbnailJob({ force: false, fullsizeEnabled: true });
      await expect(consume(stream)).resolves.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: asset.id })]),
      );
    });

    it('should skip assets with after they have full size previews', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, thumbhash: Buffer.from('fake-thumbhash-buffer') });
      await ctx.newJobStatus({ assetId: asset.id, metadataExtractedAt: new Date() });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Thumbnail, path: 'thumbnail.jpg' });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, path: 'preview.jpg' });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.FullSize, path: 'fullsize.jpg' });

      const stream = sut.streamForThumbnailJob({ force: false, fullsizeEnabled: true });
      await expect(consume(stream)).resolves.not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: asset.id })]),
      );
    });

    it('should skip assets with web-compatible originals', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({
        ownerId: user.id,
        thumbhash: Buffer.from('fake-thumbhash-buffer'),
        originalFileName: 'photo.jpg',
      });
      await ctx.newJobStatus({ assetId: asset.id, metadataExtractedAt: new Date() });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Thumbnail, path: 'thumbnail.jpg' });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, path: 'preview.jpg' });

      const stream = sut.streamForThumbnailJob({ force: false, fullsizeEnabled: true });
      await expect(consume(stream)).resolves.not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: asset.id })]),
      );
    });
  });

  describe('streamForDetectFacesJob', () => {
    it('should leave out an asset that had its faces detected', async () => {
      const { ctx, sut } = setup();
      const asset = await newDetectedAsset(ctx);

      await expect(ids(sut.streamForDetectFacesJob(false))).resolves.not.toContain(asset.id);
      await expect(ids(sut.streamForDetectFacesJob(false, false))).resolves.not.toContain(asset.id);
    });

    it('should queue an asset that never had its faces detected', async () => {
      const { ctx, sut } = setup();
      const asset = await newDetectedAsset(ctx);
      await ctx.database
        .updateTable('asset_job_status')
        .set({ facesRecognizedAt: null })
        .where('assetId', '=', asset.id)
        .execute();

      await expect(ids(sut.streamForDetectFacesJob(false))).resolves.toContain(asset.id);
      await expect(ids(sut.streamForDetectFacesJob(false, true))).resolves.toContain(asset.id);
    });

    it('should queue an asset without a face that was never checked for turned faces', async () => {
      const { ctx, sut } = setup();
      const asset = await newDetectedAsset(ctx);

      await expect(ids(sut.streamForDetectFacesJob(false, true))).resolves.toContain(asset.id);
    });

    it('should leave out an asset that was checked for turned faces', async () => {
      const { ctx, sut } = setup();
      const asset = await newDetectedAsset(ctx, true);

      await expect(ids(sut.streamForDetectFacesJob(false, true))).resolves.not.toContain(asset.id);
    });

    it('should leave out an asset that has a detected face', async () => {
      const { ctx, sut } = setup();
      const asset = await newDetectedAsset(ctx);
      await ctx.newAssetFace({ assetId: asset.id, sourceType: SourceType.MachineLearning });

      await expect(ids(sut.streamForDetectFacesJob(false, true))).resolves.not.toContain(asset.id);
    });

    it('should queue an asset whose only faces come from its metadata or from a video frame', async () => {
      const { ctx, sut } = setup();
      const asset = await newDetectedAsset(ctx);
      await ctx.newAssetFace({ assetId: asset.id, sourceType: SourceType.Exif });
      await ctx.newAssetFace({ assetId: asset.id, sourceType: SourceType.MachineLearning, frameTimestamp: 5000 });

      await expect(ids(sut.streamForDetectFacesJob(false, true))).resolves.toContain(asset.id);
    });

    it('should queue every asset when forced', async () => {
      const { ctx, sut } = setup();
      const asset = await newDetectedAsset(ctx, true);

      await expect(ids(sut.streamForDetectFacesJob(true, true))).resolves.toContain(asset.id);
    });
  });

  describe('streamForVideoFrameAnalysis', () => {
    const newVideo = async (
      ctx: ReturnType<typeof setup>['ctx'],
      status: { videoFramesAnalyzedAt?: Date; videoFrameFacesDetectedAt?: Date } = {},
      type = AssetType.Video,
    ) => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, type });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, path: 'preview.jpg' });
      await ctx.newJobStatus({ assetId: asset.id });
      await ctx.database
        .updateTable('asset_job_status')
        .set({
          videoFramesAnalyzedAt: status.videoFramesAnalyzedAt ?? null,
          videoFrameFacesDetectedAt: status.videoFrameFacesDetectedAt ?? null,
        })
        .where('assetId', '=', asset.id)
        .execute();
      return asset;
    };
    const analyzedAt = new Date('2026-01-01T00:00:00.000Z');

    it('should queue a video that was never analyzed, and no photo', async () => {
      const { ctx, sut } = setup();
      const video = await newVideo(ctx);
      const photo = await newVideo(ctx, {}, AssetType.Image);

      const queued = await consume(sut.streamForVideoFrameAnalysis(false, true));

      expect(queued).toContainEqual({ id: video.id, videoFramesAnalyzedAt: null });
      expect(queued.map(({ id }) => id)).not.toContain(photo.id);
      await expect(ids(sut.streamForVideoFrameAnalysis(false))).resolves.toContain(video.id);
    });

    it('should queue a video whose frames were stored before faces were looked for in them', async () => {
      const { ctx, sut } = setup();
      const video = await newVideo(ctx, { videoFramesAnalyzedAt: analyzedAt });

      await expect(consume(sut.streamForVideoFrameAnalysis(false, true))).resolves.toContainEqual({
        id: video.id,
        videoFramesAnalyzedAt: analyzedAt,
      });
      await expect(ids(sut.streamForVideoFrameAnalysis(false, false))).resolves.not.toContain(video.id);
      await expect(ids(sut.streamForVideoFrameAnalysis(false))).resolves.not.toContain(video.id);
    });

    it('should leave out a video that had its frames stored and its faces looked for', async () => {
      const { ctx, sut } = setup();
      const video = await newVideo(ctx, { videoFramesAnalyzedAt: analyzedAt, videoFrameFacesDetectedAt: analyzedAt });

      await expect(ids(sut.streamForVideoFrameAnalysis(false, true))).resolves.not.toContain(video.id);
    });

    it('should queue every video when forced', async () => {
      const { ctx, sut } = setup();
      const video = await newVideo(ctx, { videoFramesAnalyzedAt: analyzedAt, videoFrameFacesDetectedAt: analyzedAt });

      await expect(ids(sut.streamForVideoFrameAnalysis(true, true))).resolves.toContain(video.id);
    });
  });

  describe('getForVideoFrameAnalysis', () => {
    it('should return the faces that were removed from the video too, with the group that clusters its owner', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      await ctx.newExif({ assetId: asset.id, make: 'Canon' });
      const { assetFace: kept } = await ctx.newAssetFace({ assetId: asset.id });
      const { assetFace: removed } = await ctx.newAssetFace({ assetId: asset.id });
      const embedding = `[${[1, ...Array.from({ length: 511 }, () => 0)]}]`;
      await ctx.database.insertInto('face_search').values({ faceId: removed.id, embedding }).execute();
      await ctx.database
        .updateTable('asset_face')
        .set({ deletedAt: new Date('2026-01-01T00:00:00.000Z') })
        .where('id', '=', removed.id)
        .execute();

      const found = await sut.getForVideoFrameAnalysis(asset.id);

      expect(found).toEqual(
        expect.objectContaining({ id: asset.id, isOffline: false, clusterGroupId: user.clusterGroupId }),
      );
      expect(found!.fileCreatedAt).toBeInstanceOf(Date);
      expect(found!.faces).toHaveLength(2);
      expect(found!.faces).toContainEqual({ id: kept.id, personGroupId: null, deletedAt: null, embedding: null });
      expect(found!.faces).toContainEqual({
        id: removed.id,
        personGroupId: null,
        deletedAt: expect.any(String),
        embedding: expect.stringMatching(/^\[1,0,/),
      });
    });
  });

  describe('getForOcr', () => {
    it('should not return the edited preview file', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });

      await ctx.newAssetFile({
        assetId: asset.id,
        type: AssetFileType.Preview,
        path: 'preview_edited.jpg',
        isEdited: true,
      });
      await ctx.newAssetFile({
        assetId: asset.id,
        type: AssetFileType.Preview,
        path: 'preview_unedited.jpg',
        isEdited: false,
      });

      const result = await sut.getForOcr(asset.id);

      expect(result).toEqual(
        expect.objectContaining({
          previewFile: 'preview_unedited.jpg',
        }),
      );
    });
  });

  describe('streamForAssetUploadCleanupJob', () => {
    it('should only stream uploads created before the cutoff', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { upload } = await ctx.newUpload({ ownerId: user.id, createdAt: new Date('2020-01-01') });
      await ctx.newUpload({ ownerId: user.id });

      await expect(consume(sut.streamForAssetUploadCleanupJob(new Date('2021-01-01')))).resolves.toEqual([
        { id: upload.id },
      ]);
    });
  });
});
