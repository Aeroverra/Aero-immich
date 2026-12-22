import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Kysely } from 'kysely';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { TimeBucketAssetDto } from 'src/dtos/time-bucket.dto.js';
import { AssetOrderBy, AssetType, AssetVisibility, SharedLinkType, StackSource } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { SharedLinkRepository } from 'src/repositories/shared-link.repository.js';
import { DB } from 'src/schema/index.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

// eslint-disable-next-line unicorn/no-unnecessary-parameters
const setup = (db?: Kysely<DB>) => {
  return newMediumService(TimelineService, {
    database: db || defaultDatabase,
    real: [AssetRepository, AccessRepository, PartnerRepository],
    mock: [LoggingRepository],
  });
};

const newBucketAssets = async (ctx: ReturnType<typeof setup>['ctx'], ownerId: string) => {
  const { asset: publicAsset } = await ctx.newAsset({ ownerId, localDateTime: new Date('1970-02-10') });
  const { asset: privateAsset } = await ctx.newAsset({
    ownerId,
    localDateTime: new Date('1970-02-11'),
    isPrivate: true,
  });
  await ctx.newExif({ assetId: publicAsset.id, make: 'Canon' });
  await ctx.newExif({ assetId: privateAsset.id, make: 'Canon' });
  return { publicAsset, privateAsset };
};

const newStackedAssets = async (ctx: ReturnType<typeof setup>['ctx'], ownerId: string) => {
  const assets = [];
  for (let day = 1; day <= 5; day++) {
    const { asset } = await ctx.newAsset({ ownerId, localDateTime: new Date(`1970-02-0${day}`) });
    await ctx.newExif({ assetId: asset.id, make: 'Canon' });
    assets.push(asset);
  }

  const [manualPrimary, manualChild, autoPrimary, autoChild, single] = assets;
  const { stack: manual } = await ctx.newStack({ ownerId }, [manualPrimary.id, manualChild.id]);
  const { stack: auto } = await ctx.newStack({ ownerId, source: StackSource.Auto }, [autoPrimary.id, autoChild.id]);

  return { manual, auto, manualPrimary, manualChild, autoPrimary, autoChild, single };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

/** a Pixel Video Boost style stack: the original video as primary and the enhanced copy as the second member */
const newVideoStack = async (
  ctx: ReturnType<typeof setup>['ctx'],
  ownerId: string,
  options: { primaryFavorite?: boolean; visibility?: AssetVisibility } = {},
) => {
  const { primaryFavorite = true, visibility = AssetVisibility.Timeline } = options;
  const { asset: primary } = await ctx.newAsset({
    ownerId,
    type: AssetType.Video,
    isFavorite: primaryFavorite,
    visibility,
    localDateTime: new Date('1970-02-01'),
    fileCreatedAt: new Date('1970-02-01'),
  });
  const { asset: enhanced } = await ctx.newAsset({
    ownerId,
    type: AssetType.Video,
    isFavorite: true,
    visibility,
    localDateTime: new Date('1970-02-02'),
    fileCreatedAt: new Date('1970-02-02'),
  });
  for (const asset of [primary, enhanced]) {
    await ctx.newExif({ assetId: asset.id, make: 'Canon' });
  }
  const { stack } = await ctx.newStack({ ownerId }, [primary.id, enhanced.id]);
  return { stack, primary, enhanced };
};

const bucketIds = async (sut: TimelineService, auth: AuthDto, dto: Omit<TimeBucketAssetDto, 'timeBucket'>) => {
  const buckets = await sut.getTimeBuckets(auth, dto);
  const count = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  const response = JSON.parse(await sut.getTimeBucket(auth, { ...dto, timeBucket: '1970-02-01' }));
  expect(response.id).toHaveLength(count);
  return { ids: response.id as string[], stack: response.stack as Array<[string, string] | null> };
};

describe(TimelineService.name, () => {
  describe('getTimeBuckets', () => {
    it('should get time buckets by month', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const dates = [new Date('1970-01-01'), new Date('1970-02-10'), new Date('1970-02-11'), new Date('1970-02-11')];
      for (const localDateTime of dates) {
        const { asset } = await ctx.newAsset({ ownerId: user.id, localDateTime });
        await ctx.newExif({ assetId: asset.id, make: 'Canon' });
      }

      const response = sut.getTimeBuckets(auth, {});
      await expect(response).resolves.toEqual([
        { count: 3, timeBucket: '1970-02-01' },
        { count: 1, timeBucket: '1970-01-01' },
      ]);
    });

    it.each([
      { hasCoordinates: true, count: 1 },
      { hasCoordinates: false, count: 2 },
    ])('should filter time buckets by hasCoordinates=$hasCoordinates', async ({ hasCoordinates, count }) => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      for (const coordinates of [{ latitude: 10, longitude: 20 }, { latitude: 10 }, {}]) {
        const { asset } = await ctx.newAsset({ ownerId: user.id, localDateTime: new Date('1970-01-01') });
        await ctx.newExif({ assetId: asset.id, make: 'Canon', ...coordinates });
      }

      const response = sut.getTimeBuckets(auth, { hasCoordinates });
      await expect(response).resolves.toEqual([{ count, timeBucket: '1970-01-01' }]);
    });

    it('should return error if time bucket is requested with partners asset and archived', async () => {
      const { sut } = setup();
      const auth = factory.auth();
      const response1 = sut.getTimeBuckets(auth, { withPartners: true, visibility: AssetVisibility.Archive });
      await expect(response1).rejects.toBeInstanceOf(BadRequestException);
      await expect(response1).rejects.toThrow(
        'Only non-archived, non-trashed, non-favorited, non-locked assets can be requested for other users',
      );

      const response2 = sut.getTimeBuckets(auth, { withPartners: true, visibility: AssetVisibility.Hidden });
      await expect(response2).rejects.toBeInstanceOf(BadRequestException);
      await expect(response2).rejects.toThrow(
        'Only non-archived, non-trashed, non-favorited, non-locked assets can be requested for other users',
      );
    });

    it('should default to timeline visibility if time bucket is requested with partners assets', async () => {
      const { sut } = setup();
      const auth = factory.auth();
      await expect(sut.getTimeBuckets(auth, { withPartners: true })).resolves.toEqual([]);
    });

    it('should return error if time bucket is requested with partners asset and favorite', async () => {
      const { sut } = setup();
      const auth = factory.auth();
      const response1 = sut.getTimeBuckets(auth, { withPartners: true, isFavorite: false });
      await expect(response1).rejects.toBeInstanceOf(BadRequestException);
      await expect(response1).rejects.toThrow(
        'Only non-archived, non-trashed, non-favorited, non-locked assets can be requested for other users',
      );

      const response2 = sut.getTimeBuckets(auth, { withPartners: true, isFavorite: true });
      await expect(response2).rejects.toBeInstanceOf(BadRequestException);
      await expect(response2).rejects.toThrow(
        'Only non-archived, non-trashed, non-favorited, non-locked assets can be requested for other users',
      );
    });

    it('should return error if time bucket is requested with partners asset and trash', async () => {
      const { sut } = setup();
      const auth = factory.auth();
      const response = sut.getTimeBuckets(auth, { withPartners: true, isTrashed: true });
      await expect(response).rejects.toBeInstanceOf(BadRequestException);
      await expect(response).rejects.toThrow(
        'Only non-archived, non-trashed, non-favorited, non-locked assets can be requested for other users',
      );
    });

    it('should return error if time bucket is requested with locked visibility for partner', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: user.id });

      const auth = factory.auth({ user, session: { hasElevatedPermission: true } });

      const response = sut.getTimeBuckets(auth, { userId: partner.id, visibility: AssetVisibility.Locked });
      await expect(response).rejects.toThrow(
        'Only non-archived, non-trashed, non-favorited, non-locked assets can be requested for other users',
      );
    });

    it('should not allow access for unrelated shared links', async () => {
      const { sut } = setup();
      const auth = factory.auth({ sharedLink: {} });
      const response = sut.getTimeBuckets(auth, {});
      await expect(response).rejects.toBeInstanceOf(BadRequestException);
      await expect(response).rejects.toThrow('Not found or no timeline.read access');
    });
  });

  describe('getTimeBucket', () => {
    it.each([
      { hasCoordinates: true, expected: ['both'] },
      { hasCoordinates: false, expected: ['latitude', 'none'] },
    ])('should filter time bucket by hasCoordinates=$hasCoordinates', async ({ hasCoordinates, expected }) => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const assets = {
        both: { latitude: 10, longitude: 20 },
        latitude: { latitude: 10 },
        none: {},
      };
      const ids: Record<string, string> = {};
      for (const [name, coordinates] of Object.entries(assets)) {
        const { asset } = await ctx.newAsset({ ownerId: user.id, localDateTime: new Date('1970-01-01') });
        await ctx.newExif({ assetId: asset.id, make: 'Canon', ...coordinates });
        ids[name] = asset.id;
      }

      const response = JSON.parse(await sut.getTimeBucket(auth, { timeBucket: '1970-01-01', hasCoordinates }));
      expect(response.id.toSorted()).toEqual(expected.map((name) => ids[name]).toSorted());
    });

    it('should return time bucket', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({
        ownerId: user.id,
        localDateTime: new Date('1970-02-12'),
        deletedAt: new Date(),
      });
      await ctx.newExif({ assetId: asset.id, make: 'Canon' });
      const auth = factory.auth({ user: { id: user.id } });
      const rawResponse = await sut.getTimeBucket(auth, { timeBucket: '1970-02-01', isTrashed: true });
      const response = JSON.parse(rawResponse);
      expect(response).toEqual(expect.objectContaining({ isTrashed: [true] }));
    });

    it('should handle a bucket without any assets', async () => {
      const { sut } = setup();
      const rawResponse = await sut.getTimeBucket(factory.auth(), { timeBucket: '1970-02-01' });
      const response = JSON.parse(rawResponse);
      expect(response).toEqual({
        city: [],
        country: [],
        createdAt: [],
        duration: [],
        id: [],
        visibility: [],
        isFavorite: [],
        isPrivate: [],
        isImage: [],
        isTrashed: [],
        livePhotoVideoId: [],
        fileCreatedAt: [],
        localOffsetHours: [],
        ownerId: [],
        projectionType: [],
        ratio: [],
        status: [],
        thumbhash: [],
      });
    });

    it('should handle 5 digit years', async () => {
      const { sut } = setup();
      const rawResponse = await sut.getTimeBucket(factory.auth(), { timeBucket: '012345-01-01' });
      const response = JSON.parse(rawResponse);
      expect(response).toEqual(expect.objectContaining({ id: [] }));

      const createdAtResponse = await sut.getTimeBucket(factory.auth(), {
        timeBucket: '012345-01-01',
        orderBy: AssetOrderBy.CreatedAt,
      });
      expect(JSON.parse(createdAtResponse)).toEqual(expect.objectContaining({ id: [] }));
    });

    it('should bucket by upload month when ordering by createdAt', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user: { id: user.id } });
      const dates = [
        '1970-01-31T23:59:59.999Z',
        '1970-02-01T00:00:00.000Z',
        '1970-02-28T23:59:59.999Z',
        '1970-03-01T00:00:00.000Z',
      ];
      const ids: string[] = [];
      for (const createdAt of dates) {
        const { asset } = await ctx.newAsset({ ownerId: user.id, createdAt, localDateTime: new Date('2000-01-01') });
        await ctx.newExif({ assetId: asset.id, make: 'Canon' });
        ids.push(asset.id);
      }

      const rawResponse = await sut.getTimeBucket(auth, { timeBucket: '1970-02-01', orderBy: AssetOrderBy.CreatedAt });
      const response = JSON.parse(rawResponse);
      expect(response.id).toEqual([ids[2], ids[1]]);
    });

    it('should return time bucket in trash', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({
        ownerId: user.id,
        localDateTime: new Date('1970-02-12'),
        deletedAt: new Date(),
      });
      await ctx.newExif({ assetId: asset.id, make: 'Canon' });
      const auth = factory.auth({ user: { id: user.id } });
      const rawResponse = await sut.getTimeBucket(auth, { timeBucket: '1970-02-01', isTrashed: true });
      const response = JSON.parse(rawResponse);
      expect(response).toEqual(expect.objectContaining({ isTrashed: [true] }));
    });

    it('should return false for favorite status unless asset owner', async () => {
      const { sut, ctx } = setup();
      const [{ asset: asset1 }, { asset: asset2 }] = await Promise.all([
        ctx.newUser().then(async ({ user }) => {
          const result = await ctx.newAsset({
            ownerId: user.id,
            fileCreatedAt: new Date('1970-02-12'),
            localDateTime: new Date('1970-02-12'),
            isFavorite: true,
          });
          await ctx.newExif({ assetId: result.asset.id, make: 'Canon' });
          return result;
        }),

        ctx.newUser().then(async ({ user }) => {
          const result = await ctx.newAsset({
            ownerId: user.id,
            fileCreatedAt: new Date('1970-02-13'),
            localDateTime: new Date('1970-02-13'),
            isFavorite: true,
          });
          await ctx.newExif({ assetId: result.asset.id, make: 'Canon' });
          return result;
        }),
      ]);

      await Promise.all([
        ctx.newPartner({ sharedById: asset1.ownerId, sharedWithId: asset2.ownerId }),
        ctx.newPartner({ sharedById: asset2.ownerId, sharedWithId: asset1.ownerId }),
      ]);

      const auth1 = factory.auth({ user: { id: asset1.ownerId } });
      const rawResponse1 = await sut.getTimeBucket(auth1, {
        timeBucket: '1970-02-01',
        withPartners: true,
        visibility: AssetVisibility.Timeline,
      });
      const response1 = JSON.parse(rawResponse1);
      expect(response1).toEqual(expect.objectContaining({ id: [asset2.id, asset1.id], isFavorite: [false, true] }));

      const auth2 = factory.auth({ user: { id: asset2.ownerId } });
      const rawResponse2 = await sut.getTimeBucket(auth2, {
        timeBucket: '1970-02-01',
        withPartners: true,
        visibility: AssetVisibility.Timeline,
      });
      const response2 = JSON.parse(rawResponse2);
      expect(response2).toEqual(expect.objectContaining({ id: [asset2.id, asset1.id], isFavorite: [true, false] }));
    });
  });

  it('should strip geodata metadata if shared link without exif', async () => {
    const { sut, ctx } = setup();
    const sharedLinkRepo = ctx.get(SharedLinkRepository);

    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({
      ownerId: user.id,
      localDateTime: new Date('1970-02-12'),
      deletedAt: new Date(),
    });
    const { album } = await ctx.newAlbum({ ownerId: user.id });
    await ctx.newAlbumAsset({ albumId: album.id, assetId: asset.id });

    const { id: sharedLinkId } = await sharedLinkRepo.create({
      allowUpload: false,
      key: Buffer.from('123'),
      type: SharedLinkType.Album,
      userId: user.id,
      albumId: album.id,
    });

    await ctx.newExif({ assetId: asset.id, city: 'Austin', country: 'USA' });
    const auth = factory.auth({ sharedLink: { id: sharedLinkId, showExif: false } });
    const rawResponse = await sut.getTimeBucket(auth, { albumId: album.id, timeBucket: '1970-02-01', isTrashed: true });
    const response = JSON.parse(rawResponse);
    expect(response).not.toEqual(expect.objectContaining({ city: expect.any(Array), country: expect.any(Array) }));
  });

  it('should ignore hasCoordinates if shared link without exif', async () => {
    const { sut, ctx } = setup();
    const sharedLinkRepo = ctx.get(SharedLinkRepository);
    const { user } = await ctx.newUser();
    const { album } = await ctx.newAlbum({ ownerId: user.id });
    for (const coordinates of [{ latitude: 10, longitude: 20 }, {}]) {
      const { asset } = await ctx.newAsset({ ownerId: user.id, localDateTime: new Date('1970-01-01') });
      await ctx.newExif({ assetId: asset.id, make: 'Canon', ...coordinates });
      await ctx.newAlbumAsset({ albumId: album.id, assetId: asset.id });
    }
    const { id: sharedLinkId } = await sharedLinkRepo.create({
      allowUpload: false,
      key: Buffer.from('456'),
      type: SharedLinkType.Album,
      userId: user.id,
      albumId: album.id,
    });
    const auth = factory.auth({ sharedLink: { id: sharedLinkId, showExif: false } });

    const response = sut.getTimeBuckets(auth, { albumId: album.id, hasCoordinates: true });
    await expect(response).resolves.toEqual([{ count: 2, timeBucket: '1970-01-01' }]);
  });

  describe('private mode', () => {
    it('should exclude private assets from the buckets outside private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      await newBucketAssets(ctx, user.id);
      const auth = factory.auth({ user, session: { privateMode: false } });

      await expect(sut.getTimeBuckets(auth, {})).resolves.toEqual([{ count: 1, timeBucket: '1970-02-01' }]);
    });

    it('should include private assets in the buckets in private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      await newBucketAssets(ctx, user.id);
      const auth = factory.auth({ user, session: { privateMode: true } });

      await expect(sut.getTimeBuckets(auth, {})).resolves.toEqual([{ count: 2, timeBucket: '1970-02-01' }]);
    });

    it('should exclude private assets from a bucket outside private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { publicAsset } = await newBucketAssets(ctx, user.id);
      const auth = factory.auth({ user, session: { privateMode: false } });

      const response = JSON.parse(await sut.getTimeBucket(auth, { timeBucket: '1970-02-01' }));
      expect(response).toEqual(expect.objectContaining({ id: [publicAsset.id], isPrivate: [false] }));
    });

    it('should include private assets in a bucket in private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { publicAsset, privateAsset } = await newBucketAssets(ctx, user.id);
      const auth = factory.auth({ user, session: { privateMode: true } });

      const response = JSON.parse(await sut.getTimeBucket(auth, { timeBucket: '1970-02-01' }));
      expect(response).toEqual(
        expect.objectContaining({ id: [privateAsset.id, publicAsset.id], isPrivate: [true, false] }),
      );
    });

    it('should return only private assets when isPrivate is requested', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { privateAsset } = await newBucketAssets(ctx, user.id);
      const auth = factory.auth({ user, session: { privateMode: true } });

      await expect(sut.getTimeBuckets(auth, { isPrivate: true })).resolves.toEqual([
        { count: 1, timeBucket: '1970-02-01' },
      ]);
      const response = JSON.parse(await sut.getTimeBucket(auth, { timeBucket: '1970-02-01', isPrivate: true }));
      expect(response).toEqual(expect.objectContaining({ id: [privateAsset.id], isPrivate: [true] }));
    });

    it('should require private mode for private buckets', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      await newBucketAssets(ctx, user.id);
      const auth = factory.auth({ user, session: { privateMode: false } });

      await expect(sut.getTimeBuckets(auth, { isPrivate: true })).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(sut.getTimeBucket(auth, { timeBucket: '1970-02-01', isPrivate: true })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('should reject private buckets with partners', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user, session: { privateMode: true } });

      const response = sut.getTimeBuckets(auth, {
        isPrivate: true,
        withPartners: true,
        visibility: AssetVisibility.Timeline,
      });
      await expect(response).rejects.toBeInstanceOf(BadRequestException);
      await expect(response).rejects.toThrow('withPartners is not supported for private assets');
    });

    it("should never return a partner's private asset", async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: user.id });
      const { publicAsset } = await newBucketAssets(ctx, partner.id);

      for (const privateMode of [false, true]) {
        const auth = factory.auth({ user, session: { privateMode } });
        const options = { withPartners: true, visibility: AssetVisibility.Timeline };

        await expect(sut.getTimeBuckets(auth, options)).resolves.toEqual([{ count: 1, timeBucket: '1970-02-01' }]);
        const response = JSON.parse(await sut.getTimeBucket(auth, { ...options, timeBucket: '1970-02-01' }));
        expect(response).toEqual(expect.objectContaining({ id: [publicAsset.id] }));

        await expect(sut.getTimeBuckets(auth, { userId: partner.id })).resolves.toEqual([
          { count: 1, timeBucket: '1970-02-01' },
        ]);
      }
    });

    it('should hide private assets from the trash outside private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({
        ownerId: user.id,
        localDateTime: new Date('1970-02-12'),
        deletedAt: new Date(),
        isPrivate: true,
      });
      await ctx.newExif({ assetId: asset.id, make: 'Canon' });

      const auth = factory.auth({ user, session: { privateMode: false } });
      await expect(sut.getTimeBuckets(auth, { isTrashed: true })).resolves.toEqual([]);
      const response = JSON.parse(await sut.getTimeBucket(auth, { timeBucket: '1970-02-01', isTrashed: true }));
      expect(response).toEqual(expect.objectContaining({ id: [] }));

      const privateAuth = factory.auth({ user, session: { privateMode: true } });
      await expect(sut.getTimeBuckets(privateAuth, { isTrashed: true })).resolves.toEqual([
        { count: 1, timeBucket: '1970-02-01' },
      ]);
      const privateResponse = JSON.parse(
        await sut.getTimeBucket(privateAuth, { timeBucket: '1970-02-01', isTrashed: true }),
      );
      expect(privateResponse).toEqual(expect.objectContaining({ id: [asset.id], isTrashed: [true] }));
    });

    it('should hide the buckets of a private album outside private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { publicAsset, privateAsset } = await newBucketAssets(ctx, user.id);
      const { album } = await ctx.newAlbum({ ownerId: user.id }, [publicAsset.id, privateAsset.id]);
      const { album: plainAlbum } = await ctx.newAlbum({ ownerId: user.id }, [publicAsset.id]);

      const auth = factory.auth({ user, session: { privateMode: false } });
      await expect(sut.getTimeBuckets(auth, { albumId: album.id })).rejects.toThrow(
        'Not found or no album.read access',
      );
      await expect(sut.getTimeBucket(auth, { albumId: album.id, timeBucket: '1970-02-01' })).rejects.toThrow(
        'Not found or no album.read access',
      );
      // an album without private assets is unaffected
      await expect(sut.getTimeBuckets(auth, { albumId: plainAlbum.id })).resolves.toEqual([
        { count: 1, timeBucket: '1970-02-01' },
      ]);

      const privateAuth = factory.auth({ user, session: { privateMode: true } });
      await expect(sut.getTimeBuckets(privateAuth, { albumId: album.id })).resolves.toEqual([
        { count: 2, timeBucket: '1970-02-01' },
      ]);
      const response = JSON.parse(
        await sut.getTimeBucket(privateAuth, { albumId: album.id, timeBucket: '1970-02-01' }),
      );
      expect(response.id.sort()).toEqual([publicAsset.id, privateAsset.id].sort());
    });

    it('should hide the buckets of a private album from a co-viewer outside private mode', async () => {
      const { sut, ctx } = setup();
      const { album, owner, sharedWith, asset } = await ctx.newSharedAlbum();
      await ctx.newExif({ assetId: asset.id, make: 'Canon' });
      const { privateAsset } = await newBucketAssets(ctx, owner.id);
      await ctx.newAlbumAsset({ albumId: album.id, assetId: privateAsset.id });

      await expect(sut.getTimeBuckets(factory.auth({ user: sharedWith }), { albumId: album.id })).rejects.toThrow(
        'Not found or no album.read access',
      );
      const buckets = await sut.getTimeBuckets(factory.auth({ user: sharedWith, session: { privateMode: true } }), {
        albumId: album.id,
      });
      expect(buckets.reduce((sum, { count }) => sum + count, 0)).toBe(2);
    });
  });

  describe('automatic stacks', () => {
    it('should collapse manual and automatic stacks by default', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { manual, auto, manualPrimary, autoPrimary, single } = await newStackedAssets(ctx, user.id);
      const auth = factory.auth({ user });

      await expect(sut.getTimeBuckets(auth, { withStacked: true })).resolves.toEqual([
        { count: 3, timeBucket: '1970-02-01' },
      ]);

      const response = JSON.parse(await sut.getTimeBucket(auth, { timeBucket: '1970-02-01', withStacked: true }));
      expect(response.id).toEqual([single.id, autoPrimary.id, manualPrimary.id]);
      expect(response.stack).toEqual([null, [auto.id, '2'], [manual.id, '2']]);
    });

    it('should list the assets of automatic stacks individually when withAutoStacked is false', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { manual, manualPrimary, autoPrimary, autoChild, single } = await newStackedAssets(ctx, user.id);
      const auth = factory.auth({ user });

      await expect(sut.getTimeBuckets(auth, { withStacked: true, withAutoStacked: false })).resolves.toEqual([
        { count: 4, timeBucket: '1970-02-01' },
      ]);

      const response = JSON.parse(
        await sut.getTimeBucket(auth, { timeBucket: '1970-02-01', withStacked: true, withAutoStacked: false }),
      );
      expect(response.id).toEqual([single.id, autoChild.id, autoPrimary.id, manualPrimary.id]);
      expect(response.stack).toEqual([null, null, null, [manual.id, '2']]);
    });

    describe('in filtered views', () => {
      it('should show a stack once in favorites and videos', async () => {
        const { sut, ctx } = setup();
        const { user } = await ctx.newUser();
        const { stack, primary } = await newVideoStack(ctx, user.id);
        const auth = factory.auth({ user });

        for (const dto of [{ isFavorite: true }, { assetType: AssetType.Video }]) {
          await expect(bucketIds(sut, auth, { ...dto, withStacked: true })).resolves.toEqual({
            ids: [primary.id],
            stack: [[stack.id, '2']],
          });
        }
      });

      it('should show the stack through a favorited member when the primary is not a favorite', async () => {
        const { sut, ctx } = setup();
        const { user } = await ctx.newUser();
        const { enhanced } = await newVideoStack(ctx, user.id, { primaryFavorite: false });
        const auth = factory.auth({ user });

        const { ids } = await bucketIds(sut, auth, { isFavorite: true, withStacked: true });
        expect(ids).toEqual([enhanced.id]);
      });

      it('should show an archived stack once with its full size', async () => {
        const { sut, ctx } = setup();
        const { user } = await ctx.newUser();
        const { stack, primary } = await newVideoStack(ctx, user.id, { visibility: AssetVisibility.Archive });
        const auth = factory.auth({ user });

        await expect(bucketIds(sut, auth, { visibility: AssetVisibility.Archive, withStacked: true })).resolves.toEqual(
          { ids: [primary.id], stack: [[stack.id, '2']] },
        );
      });

      it('should show the stack through the member a tag, a person or an album keeps', async () => {
        const { sut, ctx } = setup();
        const { user } = await ctx.newUser();
        const { enhanced } = await newVideoStack(ctx, user.id);
        const auth = factory.auth({ user });

        const { tag } = await ctx.newTag({ userId: user.id, value: 'Boost' });
        await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [enhanced.id] });
        const { person } = await ctx.newPerson({ ownerId: user.id });
        await ctx.newAssetFace({ assetId: enhanced.id, personGroupId: person.personGroupId });
        const { album } = await ctx.newAlbum({ ownerId: user.id }, [enhanced.id]);

        for (const dto of [{ tagId: tag.id }, { personId: person.personGroupId }, { albumId: album.id }]) {
          const { ids } = await bucketIds(sut, auth, { ...dto, withStacked: true });
          expect(ids).toEqual([enhanced.id]);
        }
      });

      it('should show the stack through the member without coordinates when only those are listed', async () => {
        const { sut, ctx } = setup();
        const { user } = await ctx.newUser();
        const { primary, enhanced } = await newVideoStack(ctx, user.id);
        await ctx.database
          .updateTable('asset_exif')
          .set({ latitude: 10, longitude: 20 })
          .where('assetId', '=', primary.id)
          .execute();
        const auth = factory.auth({ user });

        const { ids } = await bucketIds(sut, auth, { hasCoordinates: false, withStacked: true });
        expect(ids).toEqual([enhanced.id]);
      });
    });

    it('should ignore withAutoStacked without withStacked', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      await newStackedAssets(ctx, user.id);
      const auth = factory.auth({ user });

      await expect(sut.getTimeBuckets(auth, { withAutoStacked: false })).resolves.toEqual([
        { count: 5, timeBucket: '1970-02-01' },
      ]);
      const response = JSON.parse(await sut.getTimeBucket(auth, { timeBucket: '1970-02-01', withAutoStacked: false }));
      expect(response.id).toHaveLength(5);
      expect(response).not.toHaveProperty('stack');
    });
  });
});
