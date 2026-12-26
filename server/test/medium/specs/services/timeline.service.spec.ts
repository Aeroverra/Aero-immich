import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Kysely } from 'kysely';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { SearchFilter } from 'src/dtos/search.dto.js';
import {
  TimeBucketAssetDto,
  TimeBucketDto,
  TimelineFacet,
  TimelineFacetDto,
  TimelineFacetResponseDto,
} from 'src/dtos/time-bucket.dto.js';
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

const newAssetWithExif = async (
  ctx: ReturnType<typeof setup>['ctx'],
  dto: Parameters<typeof ctx.newAsset>[0],
  exif: Omit<Parameters<typeof ctx.newExif>[0], 'assetId'> = {},
) => {
  const { asset } = await ctx.newAsset({ localDateTime: new Date('1970-02-10'), ...dto });
  await ctx.newExif({ assetId: asset.id, fileSizeInByte: 1000, ...exif });
  return asset;
};

/** assets with a value for every facet */
const newFacetAssets = async (ctx: ReturnType<typeof setup>['ctx'], ownerId: string) => {
  const pixel = { make: 'Google', model: 'Pixel 9', lensModel: 'Wide' };
  const assets = [
    await newAssetWithExif(
      ctx,
      { ownerId, isFavorite: true },
      { ...pixel, city: 'Madrid', country: 'Spain', rating: 5 },
    ),
    await newAssetWithExif(ctx, { ownerId, type: AssetType.Video }, { ...pixel, city: 'Madrid', country: 'Spain' }),
    await newAssetWithExif(ctx, { ownerId }, { city: 'Paris', country: 'France', rating: 5 }),
    await newAssetWithExif(ctx, { ownerId }, { city: 'Paris', country: 'United States', rating: 3 }),
    await newAssetWithExif(ctx, { ownerId }, { city: '', model: '' }),
  ];

  const { person } = await ctx.newPerson({ ownerId, name: 'Alice' });
  const { person: hidden } = await ctx.newPerson({ ownerId, name: 'Hidden', isHidden: true });
  const { person: unnamed } = await ctx.newPerson({ ownerId, name: '' });
  for (const { personGroupId } of [person, person, hidden, unnamed]) {
    await ctx.newAssetFace({ assetId: assets[0].id, personGroupId });
  }
  await ctx.newAssetFace({ assetId: assets[2].id, personGroupId: person.personGroupId });

  const { tag: parent } = await ctx.newTag({ userId: ownerId, value: 'Trips' });
  const { tag: child } = await ctx.newTag({ userId: ownerId, value: 'Trips/Spain', parentId: parent.id });
  await ctx.newTagAsset({ tagIds: [parent.id, child.id], assetIds: [assets[1].id] });
  await ctx.newTagAsset({ tagIds: [parent.id], assetIds: [assets[4].id] });

  return { assets, person };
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

const expectFiltered = async (
  sut: TimelineService,
  auth: AuthDto,
  dto: Omit<TimeBucketAssetDto, 'timeBucket'>,
  expected: string[],
) => {
  const { ids } = await bucketIds(sut, auth, dto);
  expect(ids.toSorted()).toEqual(expected.toSorted());
};

const facetFilter = (facet: TimelineFacet, { id, value, parent }: TimelineFacetResponseDto): SearchFilter => {
  switch (facet) {
    case TimelineFacet.Type: {
      return { type: { eq: value as AssetType } };
    }
    case TimelineFacet.Favorite: {
      return { isFavorite: { eq: value === 'true' } };
    }
    case TimelineFacet.Rating: {
      return { rating: { eq: value === null ? null : Number(value) } };
    }
    case TimelineFacet.Person: {
      return { personIds: { any: [id!] } };
    }
    case TimelineFacet.Tag: {
      return { tagIds: { any: [id!] } };
    }
    case TimelineFacet.City: {
      return { city: { eq: value }, country: { eq: parent } };
    }
    case TimelineFacet.Camera: {
      return { model: { eq: value }, make: { eq: parent } };
    }
    case TimelineFacet.Lens: {
      return { lensModel: { eq: value } };
    }
  }
};

/** the count of every value is the number of assets the buckets hold once it is added to the filter */
const expectFacetsToMatchBuckets = async (sut: TimelineService, auth: AuthDto, dto: TimeBucketDto) => {
  const counts: Record<string, number> = {};
  const totals: Record<string, number> = {};
  for (const facet of Object.values(TimelineFacet)) {
    for (const item of await sut.getTimelineFacets(auth, { ...dto, facet })) {
      const key = [facet, item.value, item.parent].join('|');
      const { ids } = await bucketIds(sut, auth, { ...dto, filter: { ...dto.filter, ...facetFilter(facet, item) } });
      counts[key] = item.count;
      totals[key] = ids.length;
    }
  }
  expect(Object.keys(counts)).not.toEqual([]);
  expect(totals).toEqual(counts);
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

  describe('filter', () => {
    it('should filter by type and rating', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const photo = await newAssetWithExif(ctx, { ownerId: user.id }, { rating: 5 });
      const video = await newAssetWithExif(ctx, { ownerId: user.id, type: AssetType.Video }, { rating: 3 });
      const unrated = await newAssetWithExif(ctx, { ownerId: user.id });
      const auth = factory.auth({ user });

      await expectFiltered(sut, auth, { filter: { type: { eq: AssetType.Video } } }, [video.id]);
      await expectFiltered(sut, auth, { filter: { type: { ne: AssetType.Video } } }, [photo.id, unrated.id]);
      await expectFiltered(sut, auth, { filter: { rating: { gte: 4 } } }, [photo.id]);
      await expectFiltered(sut, auth, { filter: { rating: { eq: null } } }, [unrated.id]);
      await expectFiltered(sut, auth, { filter: { type: { eq: AssetType.Video }, rating: { gte: 4 } } }, []);
      await expectFiltered(sut, auth, { filter: { or: [{ rating: { eq: 5 } }, { type: { eq: AssetType.Video } }] } }, [
        photo.id,
        video.id,
      ]);
    });

    it('should filter by the local day of an asset', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const newLocal = (localDateTime: string, fileCreatedAt = localDateTime) =>
        newAssetWithExif(ctx, {
          ownerId: user.id,
          localDateTime: new Date(localDateTime),
          fileCreatedAt: new Date(fileCreatedAt),
        });
      await newLocal('1970-02-09T23:59:59.999Z');
      const first = await newLocal('1970-02-10T00:00:00.000Z');
      const last = await newLocal('1970-02-10T23:59:59.999Z');
      await newLocal('1970-02-11T00:00:00.000Z');
      // 11 PM in New York, where it is already the next day in UTC
      const evening = await newLocal('1970-02-10T23:00:00.000Z', '1970-02-11T04:00:00.000Z');
      // the other way around: 1 AM of the next day in Tokyo
      await newLocal('1970-02-11T01:00:00.000Z', '1970-02-10T16:00:00.000Z');
      const auth = factory.auth({ user });

      await expectFiltered(
        sut,
        auth,
        { filter: { localDateTime: { gte: new Date('1970-02-10'), lt: new Date('1970-02-11') } } },
        [first.id, last.id, evening.id],
      );
    });

    it('should filter by any, all and none of the people', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person: alice } = await ctx.newPerson({ ownerId: user.id, name: 'Alice' });
      const { person: bob } = await ctx.newPerson({ ownerId: user.id, name: 'Bob' });
      const both = await newAssetWithExif(ctx, { ownerId: user.id });
      const onlyAlice = await newAssetWithExif(ctx, { ownerId: user.id });
      const nobody = await newAssetWithExif(ctx, { ownerId: user.id });
      await ctx.newAssetFace({ assetId: both.id, personGroupId: alice.personGroupId });
      await ctx.newAssetFace({ assetId: both.id, personGroupId: bob.personGroupId });
      await ctx.newAssetFace({ assetId: onlyAlice.id, personGroupId: alice.personGroupId });
      // a removed and an invisible face do not count
      await ctx.newAssetFace({ assetId: nobody.id, personGroupId: bob.personGroupId, deletedAt: new Date() });
      await ctx.newAssetFace({ assetId: nobody.id, personGroupId: bob.personGroupId, isVisible: false });
      const auth = factory.auth({ user });
      const ids = [alice.personGroupId, bob.personGroupId];

      await expectFiltered(sut, auth, { filter: { personIds: { any: ids } } }, [both.id, onlyAlice.id]);
      await expectFiltered(sut, auth, { filter: { personIds: { all: ids } } }, [both.id]);
      await expectFiltered(sut, auth, { filter: { personIds: { none: ids } } }, [nobody.id]);
      await expectFiltered(sut, auth, { filter: { personIds: { any: [ids[0]], none: [ids[1]] } } }, [onlyAlice.id]);
      await expectFiltered(sut, auth, { filter: { hasPeople: { eq: false } } }, [nobody.id]);
      await expectFiltered(sut, auth, { filter: { hasPeople: { eq: true } } }, [both.id, onlyAlice.id]);
    });

    it('should filter by a tag including its children', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { tag: parent } = await ctx.newTag({ userId: user.id, value: 'Trips' });
      const { tag: child } = await ctx.newTag({ userId: user.id, value: 'Trips/Spain', parentId: parent.id });
      const inParent = await newAssetWithExif(ctx, { ownerId: user.id });
      const inChild = await newAssetWithExif(ctx, { ownerId: user.id });
      const untagged = await newAssetWithExif(ctx, { ownerId: user.id });
      await ctx.newTagAsset({ tagIds: [parent.id], assetIds: [inParent.id] });
      await ctx.newTagAsset({ tagIds: [child.id], assetIds: [inChild.id] });
      const auth = factory.auth({ user });

      await expectFiltered(sut, auth, { filter: { tagIds: { any: [parent.id] } } }, [inParent.id, inChild.id]);
      await expectFiltered(sut, auth, { filter: { tagIds: { any: [child.id] } } }, [inChild.id]);
      await expectFiltered(sut, auth, { filter: { tagIds: { all: [parent.id, child.id] } } }, [inChild.id]);
      await expectFiltered(sut, auth, { filter: { tagIds: { none: [parent.id] } } }, [untagged.id]);
    });

    it('should filter by city and camera', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const madrid = await newAssetWithExif(
        ctx,
        { ownerId: user.id },
        { city: 'Madrid', country: 'Spain', make: 'Google', model: 'Pixel 9' },
      );
      const paris = await newAssetWithExif(
        ctx,
        { ownerId: user.id },
        { city: 'Paris', country: 'France', make: 'Google', model: 'Pixel 9' },
      );
      const unknown = await newAssetWithExif(ctx, { ownerId: user.id });
      const auth = factory.auth({ user });

      await expectFiltered(sut, auth, { filter: { city: { eq: 'Madrid' } } }, [madrid.id]);
      await expectFiltered(sut, auth, { filter: { city: { in: ['Madrid', 'Paris'] } } }, [madrid.id, paris.id]);
      await expectFiltered(sut, auth, { filter: { city: { eq: null } } }, [unknown.id]);
      await expectFiltered(sut, auth, { filter: { make: { eq: 'Google' }, model: { eq: 'Pixel 9' } } }, [
        madrid.id,
        paris.id,
      ]);
    });

    it.each([
      { field: 'city', value: 'Paris', other: 'Madrid' },
      { field: 'state', value: 'Texas', other: 'Florida' },
      { field: 'country', value: 'France', other: 'Spain' },
      { field: 'make', value: 'Google', other: 'Canon' },
      { field: 'model', value: 'Pixel 9', other: 'EOS R5' },
      { field: 'lensModel', value: 'Wide', other: 'Tele' },
      { field: 'rating', value: 5, other: 3 },
    ])('should keep assets without a value when leaving out a $field', async ({ field, value, other }) => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const left = await newAssetWithExif(ctx, { ownerId: user.id }, { [field]: value });
      const kept = await newAssetWithExif(ctx, { ownerId: user.id }, { [field]: other });
      const missing = await newAssetWithExif(ctx, { ownerId: user.id });
      const { asset: withoutExif } = await ctx.newAsset({ ownerId: user.id, localDateTime: new Date('1970-02-10') });
      const none = [missing.id, withoutExif.id];
      const auth = factory.auth({ user });
      const filtered = (condition: object, expected: string[]) =>
        expectFiltered(sut, auth, { filter: { [field]: condition } }, expected);

      await filtered({ ne: value }, [kept.id, ...none]);
      await filtered({ notIn: [value] }, [kept.id, ...none]);
      await filtered({ notIn: [value, other] }, none);
      await filtered({ eq: null }, none);
      await filtered({ ne: null }, [left.id, kept.id]);
      await filtered({ ne: null, notIn: [value] }, [kept.id]);
      await filtered({ eq: value }, [left.id]);
      await filtered({ in: [value] }, [left.id]);
      await expectFiltered(sut, auth, { filter: { or: [{ [field]: { ne: value } }] } }, [kept.id, ...none]);
      await expectFacetsToMatchBuckets(sut, auth, { filter: { [field]: { ne: value } } });
    });

    it('should show a stack through the member without the value that is left out', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const primary = await newAssetWithExif(ctx, { ownerId: user.id }, { city: 'Paris' });
      const member = await newAssetWithExif(ctx, { ownerId: user.id });
      await ctx.newStack({ ownerId: user.id }, [primary.id, member.id]);
      const auth = factory.auth({ user });

      await expectFiltered(sut, auth, { withStacked: true, filter: { city: { ne: 'Paris' } } }, [member.id]);
    });

    it('should filter the timeline of an album, whoever owns the assets', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { user: other } = await ctx.newUser();
      const own = await newAssetWithExif(ctx, { ownerId: user.id, isFavorite: true }, { rating: 5 });
      const theirs = await newAssetWithExif(ctx, { ownerId: other.id, isFavorite: true }, { rating: 5 });
      const unrated = await newAssetWithExif(ctx, { ownerId: user.id });
      await newAssetWithExif(ctx, { ownerId: user.id }, { rating: 5 });
      const { album } = await ctx.newAlbum({ ownerId: user.id }, [own.id, theirs.id, unrated.id]);
      const auth = factory.auth({ user });

      await expectFiltered(sut, auth, { albumId: album.id, filter: { rating: { eq: 5 } } }, [own.id, theirs.id]);
      await expectFiltered(sut, auth, { albumId: album.id, filter: { isFavorite: { eq: true } } }, [own.id]);
      await expect(sut.getTimelineFacets(auth, { albumId: album.id, facet: TimelineFacet.Rating })).resolves.toEqual([
        { value: '5', count: 2 },
        { value: null, count: 1 },
      ]);
    });

    it('should require access to the albums of the filter', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { user: other } = await ctx.newUser();
      const { album } = await ctx.newAlbum({ ownerId: other.id });
      const auth = factory.auth({ user });

      for (const filter of [{ albumIds: { any: [album.id] } }, { or: [{ albumIds: { none: [album.id] } }] }]) {
        await expect(sut.getTimeBuckets(auth, { filter })).rejects.toThrow('Not found or no album.read access');
        await expect(sut.getTimelineFacets(auth, { filter, facet: TimelineFacet.Type })).rejects.toThrow(
          'Not found or no album.read access',
        );
      }
    });

    it("should not count a partner's favorite as a favorite", async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: user.id });
      const own = await newAssetWithExif(ctx, { ownerId: user.id, isFavorite: true });
      const plain = await newAssetWithExif(ctx, { ownerId: user.id });
      const theirs = await newAssetWithExif(ctx, { ownerId: partner.id, isFavorite: true });
      const auth = factory.auth({ user });

      await expectFiltered(sut, auth, { withPartners: true, filter: { isFavorite: { eq: true } } }, [own.id]);
      await expectFiltered(sut, auth, { withPartners: true, filter: { isFavorite: { eq: false } } }, [
        plain.id,
        theirs.id,
      ]);
      await expectFiltered(sut, auth, { userId: partner.id, filter: { isFavorite: { eq: true } } }, []);
      await expect(sut.getTimelineFacets(auth, { withPartners: true, facet: TimelineFacet.Favorite })).resolves.toEqual(
        [
          { value: 'false', count: 2 },
          { value: 'true', count: 1 },
        ],
      );
    });

    it('should show a stack through the member that matches when the primary does not', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const primary = await newAssetWithExif(ctx, { ownerId: user.id });
      const member = await newAssetWithExif(ctx, { ownerId: user.id, type: AssetType.Video }, { rating: 5 });
      const { stack } = await ctx.newStack({ ownerId: user.id }, [primary.id, member.id]);
      const auth = factory.auth({ user });

      for (const filter of [{ rating: { eq: 5 } }, { type: { eq: AssetType.Video } }]) {
        await expect(bucketIds(sut, auth, { filter, withStacked: true })).resolves.toEqual({
          ids: [member.id],
          stack: [[stack.id, '2']],
        });
      }
      await expectFiltered(sut, auth, { withStacked: true, filter: { type: { eq: AssetType.Image } } }, [primary.id]);
      await expectFiltered(sut, auth, { withStacked: true, filter: { rating: { eq: 1 } } }, []);
      await expectFiltered(
        sut,
        auth,
        { withStacked: true, filter: { type: { in: [AssetType.Image, AssetType.Video] } } },
        [primary.id],
      );
    });

    it('should show a stack through the member inside of the bounding box', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const primary = await newAssetWithExif(ctx, { ownerId: user.id }, { latitude: 50, longitude: 50, rating: 5 });
      const member = await newAssetWithExif(ctx, { ownerId: user.id }, { latitude: 10, longitude: 10, rating: 5 });
      await ctx.newStack({ ownerId: user.id }, [primary.id, member.id]);
      const auth = factory.auth({ user });
      const dto = { withStacked: true, bbox: { west: 5, south: 5, east: 15, north: 15 } };

      await expectFiltered(sut, auth, { ...dto, filter: { rating: { eq: 5 } } }, [member.id]);
      await expectFacetsToMatchBuckets(sut, auth, dto);
    });

    it('should show a trashed stack', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const primary = await newAssetWithExif(ctx, { ownerId: user.id }, { rating: 5 });
      const member = await newAssetWithExif(ctx, { ownerId: user.id }, { rating: 4 });
      await ctx.newStack({ ownerId: user.id }, [primary.id, member.id]);
      await ctx.softDeleteAsset(primary.id);
      await ctx.softDeleteAsset(member.id);
      const auth = factory.auth({ user });

      const dto = { isTrashed: true, withStacked: true };
      await expectFiltered(sut, auth, { ...dto, filter: { rating: { gte: 4 } } }, [primary.id]);
      await expectFacetsToMatchBuckets(sut, auth, dto);
    });

    it('should show a stack through its archived member', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const primary = await newAssetWithExif(ctx, { ownerId: user.id });
      const archived = await newAssetWithExif(
        ctx,
        { ownerId: user.id, visibility: AssetVisibility.Archive },
        { rating: 5 },
      );
      await ctx.newStack({ ownerId: user.id }, [primary.id, archived.id]);
      const { album } = await ctx.newAlbum({ ownerId: user.id }, [primary.id, archived.id]);
      const auth = factory.auth({ user });

      const dto = { albumId: album.id, withStacked: true };
      await expectFiltered(sut, auth, { ...dto, filter: { rating: { eq: 5 } } }, [archived.id]);
      await expectFacetsToMatchBuckets(sut, auth, dto);
      await expectFacetsToMatchBuckets(sut, auth, { withStacked: true, visibility: AssetVisibility.Archive });
      await expectFiltered(
        sut,
        auth,
        { withStacked: true, visibility: AssetVisibility.Timeline, filter: { rating: { eq: 5 } } },
        [],
      );
    });

    it('should show a stack through a member when the primary is archived', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const archived = await newAssetWithExif(
        ctx,
        { ownerId: user.id, visibility: AssetVisibility.Archive },
        { rating: 5 },
      );
      const member = await newAssetWithExif(ctx, { ownerId: user.id }, { rating: 5 });
      await ctx.newStack({ ownerId: user.id }, [archived.id, member.id]);
      const auth = factory.auth({ user });

      const dto = { withStacked: true, visibility: AssetVisibility.Timeline };
      await expectFiltered(sut, auth, { ...dto, filter: { rating: { eq: 5 } } }, [member.id]);
      await expectFacetsToMatchBuckets(sut, auth, dto);
    });

    it('should refuse a hidden tag while private mode is locked', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { tag: hidden } = await ctx.newTag({ userId: user.id, value: 'Secret', isHidden: true });
      const { tag: child } = await ctx.newTag({ userId: user.id, value: 'Secret/Child', parentId: hidden.id });
      const { tag: visible } = await ctx.newTag({ userId: user.id, value: 'Visible' });
      const asset = await newAssetWithExif(ctx, { ownerId: user.id });
      await ctx.newTagAsset({ tagIds: [child.id, visible.id], assetIds: [asset.id] });
      const locked = factory.auth({ user, session: { privateMode: false } });
      const unlocked = factory.auth({ user, session: { privateMode: true } });

      for (const id of [hidden.id, child.id]) {
        for (const filter of [{ tagIds: { any: [id] } }, { or: [{ tagIds: { none: [id] } }] }]) {
          await expect(sut.getTimeBuckets(locked, { filter })).rejects.toThrow('Not found or no tag.read access');
          await expect(sut.getTimeBucket(locked, { filter, timeBucket: '1970-02-01' })).rejects.toThrow(
            'Not found or no tag.read access',
          );
          await expect(sut.getTimelineFacets(locked, { filter, facet: TimelineFacet.Type })).rejects.toThrow(
            'Not found or no tag.read access',
          );
        }
        await expectFiltered(sut, unlocked, { filter: { tagIds: { any: [id] } } }, [asset.id]);
      }

      await expect(sut.getTimelineFacets(locked, { facet: TimelineFacet.Tag })).resolves.toEqual([
        { id: visible.id, value: 'Visible', count: 1 },
      ]);
      await expect(sut.getTimelineFacets(unlocked, { facet: TimelineFacet.Tag })).resolves.toEqual([
        { id: hidden.id, value: 'Secret', count: 1 },
        { id: child.id, value: 'Secret/Child', count: 1 },
        { id: visible.id, value: 'Visible', count: 1 },
      ]);
    });

    it('should only include private photos while private mode is unlocked', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: user.id });
      const { publicAsset, privateAsset } = await newBucketAssets(ctx, user.id);
      const { publicAsset: partnerAsset } = await newBucketAssets(ctx, partner.id);
      const locked = factory.auth({ user, session: { privateMode: false } });
      const unlocked = factory.auth({ user, session: { privateMode: true } });
      const filter = { make: { eq: 'Canon' } };

      await expectFiltered(sut, locked, { filter }, [publicAsset.id]);
      await expectFiltered(sut, unlocked, { filter }, [publicAsset.id, privateAsset.id]);
      await expectFiltered(sut, unlocked, { withPartners: true, filter }, [
        publicAsset.id,
        privateAsset.id,
        partnerAsset.id,
      ]);
      await expectFiltered(sut, unlocked, { filter: { isPrivate: { eq: true } } }, [privateAsset.id]);
      await expectFiltered(sut, unlocked, { userId: partner.id, filter: { isPrivate: { eq: true } } }, []);
      await expect(sut.getTimeBuckets(locked, { filter: { isPrivate: { eq: true } } })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      const count = async (auth: AuthDto, dto: TimeBucketDto = {}) => {
        const items = await sut.getTimelineFacets(auth, { ...dto, facet: TimelineFacet.Type });
        return items.map(({ count }) => count);
      };
      await expect(count(locked)).resolves.toEqual([1]);
      await expect(count(unlocked)).resolves.toEqual([2]);
      await expect(count(unlocked, { withPartners: true })).resolves.toEqual([3]);
    });

    it('should never return locked assets', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const asset = await newAssetWithExif(ctx, { ownerId: user.id });
      const lockedAsset = await newAssetWithExif(
        ctx,
        { ownerId: user.id, visibility: AssetVisibility.Locked },
        { rating: 5, city: 'Madrid', make: 'Google', model: 'Pixel 9', lensModel: 'Lens' },
      );
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Alice' });
      await ctx.newAssetFace({ assetId: lockedAsset.id, personGroupId: person.personGroupId });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Tag' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [lockedAsset.id] });
      const auth = factory.auth({ user, session: {} });
      const elevated = factory.auth({ user, session: { hasElevatedPermission: true } });

      for (const filter of [
        { visibility: { eq: AssetVisibility.Locked } },
        { visibility: { ne: AssetVisibility.Timeline } },
        { or: [{ visibility: { in: [AssetVisibility.Locked] } }] },
      ]) {
        await expect(sut.getTimeBuckets(auth, { filter })).rejects.toBeInstanceOf(UnauthorizedException);
        await expect(sut.getTimeBucket(auth, { filter, timeBucket: '1970-02-01' })).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        await expect(sut.getTimelineFacets(auth, { filter, facet: TimelineFacet.Type })).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        // the filter narrows the timeline down, it does not open the locked folder
        await expectFiltered(sut, elevated, { filter }, []);
      }
      await expectFiltered(sut, auth, { filter: { rating: { eq: 5 } } }, []);
      await expectFiltered(sut, auth, { filter: { type: { eq: AssetType.Image } } }, [asset.id]);

      for (const session of [auth, elevated]) {
        for (const facet of [
          TimelineFacet.Person,
          TimelineFacet.Tag,
          TimelineFacet.City,
          TimelineFacet.Camera,
          TimelineFacet.Lens,
        ]) {
          await expect(sut.getTimelineFacets(session, { facet })).resolves.toEqual([]);
        }
        await expect(sut.getTimelineFacets(session, { facet: TimelineFacet.Type })).resolves.toEqual([
          { value: AssetType.Image, count: 1 },
        ]);
      }

      const locked = { visibility: AssetVisibility.Locked };
      await expect(sut.getTimelineFacets(auth, { ...locked, facet: TimelineFacet.City })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(sut.getTimelineFacets(elevated, { ...locked, facet: TimelineFacet.City })).resolves.toEqual([
        { value: 'Madrid', parent: null, count: 1 },
      ]);
    });

    it('should refuse a filter with a shared link', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const asset = await newAssetWithExif(ctx, { ownerId: user.id });
      const { album } = await ctx.newAlbum({ ownerId: user.id }, [asset.id]);
      const { id } = await ctx.get(SharedLinkRepository).create({
        allowUpload: false,
        key: Buffer.from('filter'),
        type: SharedLinkType.Album,
        userId: user.id,
        albumId: album.id,
      });

      const filter = { type: { eq: AssetType.Image } };
      for (const showExif of [true, false]) {
        const auth = factory.auth({ sharedLink: { id, showExif } });
        await expect(sut.getTimeBuckets(auth, { albumId: album.id })).resolves.toHaveLength(1);
        await expect(sut.getTimeBuckets(auth, { albumId: album.id, filter })).rejects.toThrow(
          'Filters are not supported for shared links',
        );
        await expect(sut.getTimeBucket(auth, { albumId: album.id, filter, timeBucket: '1970-02-01' })).rejects.toThrow(
          'Filters are not supported for shared links',
        );
      }
    });
  });

  describe('getTimelineFacets', () => {
    it('should return the values of every facet', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await newFacetAssets(ctx, user.id);
      const auth = factory.auth({ user });
      const facets = (facet: TimelineFacet) => sut.getTimelineFacets(auth, { facet });

      await expect(facets(TimelineFacet.Type)).resolves.toEqual([
        { value: AssetType.Image, count: 4 },
        { value: AssetType.Video, count: 1 },
      ]);
      await expect(facets(TimelineFacet.Favorite)).resolves.toEqual([
        { value: 'false', count: 4 },
        { value: 'true', count: 1 },
      ]);
      await expect(facets(TimelineFacet.Rating)).resolves.toEqual([
        { value: '5', count: 2 },
        { value: '3', count: 1 },
        { value: null, count: 2 },
      ]);
      // hidden and unnamed people are left out
      await expect(facets(TimelineFacet.Person)).resolves.toEqual([
        { id: person.personGroupId, value: 'Alice', count: 2 },
      ]);
      await expect(facets(TimelineFacet.City)).resolves.toEqual([
        { value: 'Madrid', parent: 'Spain', count: 2 },
        { value: 'Paris', parent: 'France', count: 1 },
        { value: 'Paris', parent: 'United States', count: 1 },
      ]);
      await expect(facets(TimelineFacet.Camera)).resolves.toEqual([{ value: 'Pixel 9', parent: 'Google', count: 2 }]);
      await expect(facets(TimelineFacet.Lens)).resolves.toEqual([{ value: 'Wide', count: 2 }]);
      const tags = await facets(TimelineFacet.Tag);
      expect(tags.map(({ value, count }) => [value, count])).toEqual([
        ['Trips', 2],
        ['Trips/Spain', 1],
      ]);
    });

    it('should count a stack once', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { manualPrimary, manualChild } = await newStackedAssets(ctx, user.id);
      await ctx.database.updateTable('asset').set({ type: AssetType.Video }).where('id', '=', manualChild.id).execute();
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Tag' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [manualPrimary.id, manualChild.id] });
      const auth = factory.auth({ user });
      const counts = async (dto: TimelineFacetDto) => {
        const items = await sut.getTimelineFacets(auth, dto);
        return items.map(({ value, count }) => [value, count]);
      };

      await expect(counts({ facet: TimelineFacet.Tag })).resolves.toEqual([['Tag', 2]]);
      await expect(counts({ facet: TimelineFacet.Tag, withStacked: true })).resolves.toEqual([['Tag', 1]]);
      // a stack counts for every value one of its members has
      await expect(counts({ facet: TimelineFacet.Type, withStacked: true })).resolves.toEqual([
        [AssetType.Image, 3],
        [AssetType.Video, 1],
      ]);
      await expect(counts({ facet: TimelineFacet.Type, withStacked: true, withAutoStacked: false })).resolves.toEqual([
        [AssetType.Image, 4],
        [AssetType.Video, 1],
      ]);
    });

    it.each([
      {},
      { withStacked: true },
      { withStacked: true, withAutoStacked: false },
      { withStacked: true, withPartners: true, visibility: AssetVisibility.Timeline },
      { withStacked: true, isFavorite: true },
      { filter: { rating: { gte: 4 } } },
      { withStacked: true, filter: { city: { ne: 'Paris' } } },
      { withStacked: true, filter: { rating: { notIn: [5] } } },
      { withStacked: true, filter: { or: [{ rating: { gte: 4 } }, { hasPeople: { eq: true } }] } },
    ] as TimeBucketDto[])('should count what the buckets hold with the value as the filter: %j', async (dto) => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: user.id });
      const { assets } = await newFacetAssets(ctx, user.id);
      await newFacetAssets(ctx, partner.id);
      await ctx.newStack({ ownerId: user.id }, [assets[0].id, assets[1].id]);
      await ctx.newStack({ ownerId: user.id, source: StackSource.Auto }, [assets[2].id, assets[3].id]);

      await expectFacetsToMatchBuckets(sut, factory.auth({ user }), dto);
      await expectFacetsToMatchBuckets(sut, factory.auth({ user, session: { privateMode: true } }), dto);
    });

    it('should return no metadata values when metadata is hidden', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { assets } = await newFacetAssets(ctx, user.id);
      const { album } = await ctx.newAlbum(
        { ownerId: user.id },
        assets.map(({ id }) => id),
      );
      const { id } = await ctx.get(SharedLinkRepository).create({
        allowUpload: false,
        key: Buffer.from('facets'),
        type: SharedLinkType.Album,
        userId: user.id,
        albumId: album.id,
      });
      const auth = factory.auth({ sharedLink: { id, showExif: false } });

      for (const facet of Object.values(TimelineFacet)) {
        const response = await sut.getTimelineFacets(auth, { albumId: album.id, facet });
        const isMetadata = facet !== TimelineFacet.Type && facet !== TimelineFacet.Favorite;
        expect(response.length === 0).toBe(isMetadata);
      }
    });
  });
});
