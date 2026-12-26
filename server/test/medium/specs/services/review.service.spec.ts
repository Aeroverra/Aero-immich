import { BadRequestException } from '@nestjs/common';
import { Kysely } from 'kysely';
import type { ViewFilter } from 'src/database.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  AssetType,
  AssetVisibility,
  ReviewReason,
  ReviewSensitivity,
  ViewAccess,
  ViewPrivateAssets,
} from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { DuplicateRepository } from 'src/repositories/duplicate.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { ReviewRepository } from 'src/repositories/review.repository.js';
import { StackRepository } from 'src/repositories/stack.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { DB } from 'src/schema/index.js';
import { ReviewService } from 'src/services/review.service.js';
import { toPrivateScope } from 'src/utils/access.js';
import { MediumTestContext, newMediumService } from 'test/medium.factory.js';
import { factory, newUuid } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const month = '2024-05-01';
const medium = { sensitivity: ReviewSensitivity.Medium, size: 500 };

const setup = () =>
  newMediumService(ReviewService, {
    database: defaultDatabase,
    real: [AccessRepository, AssetRepository, DuplicateRepository, ReviewRepository, StackRepository, TagRepository],
    mock: [LoggingRepository],
  });

const newOwner = async (ctx: MediumTestContext) => {
  const { user } = await ctx.newUser();
  return { user, auth: factory.auth({ user }), unlocked: factory.auth({ user, session: { privateMode: true } }) };
};

type AssetOptions = NonNullable<Parameters<MediumTestContext['newAsset']>[0]>;

const newAsset = async (
  ctx: MediumTestContext,
  { day = '2024-05-10T12:00:00.000Z', ...dto }: AssetOptions & { ownerId: string; day?: string },
  quality?: { sharpness?: number; brightness?: number },
) => {
  const date = new Date(day);
  const { asset } = await ctx.newAsset({ localDateTime: date, fileCreatedAt: date, ...dto });
  await ctx.newExif({ assetId: asset.id, make: 'Canon', fileSizeInByte: 5000, city: 'Valencia', country: 'Spain' });
  if (quality) {
    await ctx.database
      .insertInto('asset_quality')
      .values({ assetId: asset.id, sharpness: 500, brightness: 0.5, exposureClipped: 0, modelName: 'test', ...quality })
      .execute();
  }
  return asset;
};

const monthIds = async (sut: ReviewService, auth: AuthDto, value = month) => {
  const { assets, total } = await sut.getMonth(auth, value);
  expect(total).toBe(assets.length);
  return assets.map(({ id }) => id);
};

const lowQualityIds = async (sut: ReviewService, auth: AuthDto, sensitivity = ReviewSensitivity.Medium) => {
  const { assets, total } = await sut.getLowQuality(auth, { sensitivity, size: 500 });
  expect(total).toBe(assets.length);
  return assets.map(({ id }) => id);
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(ReviewService.name, () => {
  describe('getMonths', () => {
    it('should count the timeline by month, newest first', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const reviewed = await newAsset(ctx, { ownerId: user.id });
      await newAsset(ctx, { ownerId: user.id });
      await newAsset(ctx, { ownerId: user.id, day: '2023-01-02T00:00:00.000Z' });
      await sut.update(auth, { ids: [reviewed.id], isReviewed: true });

      await expect(sut.getMonths(auth)).resolves.toEqual([
        { month, total: 2, reviewed: 1 },
        { month: '2023-01-01', total: 1, reviewed: 0 },
      ]);
      await expect(sut.getStatistics(auth, medium)).resolves.toEqual({
        total: 3,
        reviewed: 1,
        lowQuality: 0,
        duplicates: 0,
      });
    });

    it('should leave out what is not in the own timeline', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const { user: other } = await ctx.newUser();
      const asset = await newAsset(ctx, { ownerId: user.id }, { sharpness: 1 });
      await newAsset(ctx, { ownerId: other.id }, { sharpness: 1 });
      await newAsset(ctx, { ownerId: user.id, deletedAt: new Date() }, { sharpness: 1 });
      for (const visibility of [AssetVisibility.Archive, AssetVisibility.Hidden, AssetVisibility.Locked]) {
        await newAsset(ctx, { ownerId: user.id, visibility }, { sharpness: 1 });
      }

      await expect(sut.getMonths(auth)).resolves.toEqual([{ month, total: 1, reviewed: 0 }]);
      await expect(monthIds(sut, auth)).resolves.toEqual([asset.id]);
      await expect(lowQualityIds(sut, auth)).resolves.toEqual([asset.id]);
    });
  });

  describe('getMonth', () => {
    it('should list a month by when it was taken, from its first to its last moment', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const last = await newAsset(ctx, { ownerId: user.id, day: '2024-05-31T23:59:59.999Z' });
      const first = await newAsset(ctx, { ownerId: user.id, day: '2024-05-01T00:00:00.000Z' });
      const before = await newAsset(ctx, { ownerId: user.id, day: '2024-04-30T23:59:59.999Z' });
      const after = await newAsset(ctx, { ownerId: user.id, day: '2024-06-01T00:00:00.000Z' });

      await expect(monthIds(sut, auth)).resolves.toEqual([first.id, last.id]);
      await expect(monthIds(sut, auth, '2024-04-01')).resolves.toEqual([before.id]);
      await expect(monthIds(sut, auth, '2024-06-01')).resolves.toEqual([after.id]);
    });

    it('should leave out what was reviewed', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const reviewed = await newAsset(ctx, { ownerId: user.id });
      const asset = await newAsset(ctx, { ownerId: user.id });
      await sut.update(auth, { ids: [reviewed.id], isReviewed: true });

      await expect(monthIds(sut, auth)).resolves.toEqual([asset.id]);
    });

    it('should return what the page shows', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const asset = await newAsset(ctx, {
        ownerId: user.id,
        originalFileName: 'IMG_0001.jpg',
        width: 40,
        height: 30,
        isFavorite: true,
        thumbhash: Buffer.from('hash'),
      });

      const { assets } = await sut.getMonth(auth, month);
      expect(assets).toEqual([
        {
          id: asset.id,
          type: AssetType.Image,
          originalFileName: 'IMG_0001.jpg',
          localDateTime: '2024-05-10T12:00:00.000Z',
          thumbhash: Buffer.from('hash').toString('base64'),
          width: 40,
          height: 30,
          isFavorite: true,
          city: 'Valencia',
          country: 'Spain',
          fileSizeInByte: 5000,
          stackCount: 0,
          reasons: [],
        },
      ]);
    });

    it('should list an upload that has no metadata yet, like the month counts it', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const { asset } = await ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2024-05-10') });

      await expect(sut.getMonths(auth)).resolves.toEqual([{ month, total: 1, reviewed: 0 }]);
      await expect(monthIds(sut, auth)).resolves.toEqual([asset.id]);
    });

    it('should show a stack once, and its next photo after the shown one is trashed', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const primary = await newAsset(ctx, { ownerId: user.id });
      const second = await newAsset(ctx, { ownerId: user.id });
      await ctx.newStack({ ownerId: user.id }, [primary.id, second.id]);

      await expect(sut.getMonths(auth)).resolves.toEqual([{ month, total: 1, reviewed: 0 }]);
      const { assets } = await sut.getMonth(auth, month);
      expect(assets).toEqual([expect.objectContaining({ id: primary.id, stackCount: 2 })]);

      await ctx.softDeleteAsset(primary.id);

      await expect(sut.getMonths(auth)).resolves.toEqual([{ month, total: 1, reviewed: 0 }]);
      await expect(monthIds(sut, auth)).resolves.toEqual([second.id]);
    });
  });

  describe('private assets and views', () => {
    it('should only show private assets in private mode', async () => {
      const { sut, ctx } = setup();
      const { user, auth, unlocked } = await newOwner(ctx);
      const duplicateId = newUuid();
      const asset = await newAsset(ctx, { ownerId: user.id }, { sharpness: 2 });
      const secret = await newAsset(ctx, { ownerId: user.id, isPrivate: true, duplicateId }, { sharpness: 1 });
      const secret2 = await newAsset(ctx, { ownerId: user.id, isPrivate: true, duplicateId }, { sharpness: 3 });

      await expect(monthIds(sut, auth)).resolves.toEqual([asset.id]);
      await expect(lowQualityIds(sut, auth)).resolves.toEqual([asset.id]);
      await expect(sut.getStatistics(auth, medium)).resolves.toEqual({
        total: 1,
        reviewed: 0,
        lowQuality: 1,
        duplicates: 0,
      });

      await expect(lowQualityIds(sut, unlocked)).resolves.toEqual([secret.id, asset.id, secret2.id]);
      await expect(sut.getStatistics(unlocked, medium)).resolves.toEqual({
        total: 3,
        reviewed: 0,
        lowQuality: 3,
        duplicates: 1,
      });
    });

    it('should not mark a private asset with its month while it is hidden', async () => {
      const { sut, ctx } = setup();
      const { user, auth, unlocked } = await newOwner(ctx);
      const asset = await newAsset(ctx, { ownerId: user.id });
      const secret = await newAsset(ctx, { ownerId: user.id, isPrivate: true });

      await expect(sut.update(auth, { month, isReviewed: true })).resolves.toEqual({ ids: [asset.id] });
      await expect(monthIds(sut, unlocked)).resolves.toEqual([secret.id]);
      await expect(sut.update(auth, { ids: [secret.id], isReviewed: true })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('should respect the active view', async () => {
      const { sut, ctx } = setup();
      const { user } = await newOwner(ctx);
      const tag = await ctx.get(TagRepository).create({ userId: user.id, value: 'Family' });
      const tagged = await newAsset(ctx, { ownerId: user.id }, { sharpness: 1 });
      const untagged = await newAsset(ctx, { ownerId: user.id }, { sharpness: 1 });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [tagged.id] });
      const view: ViewFilter = {
        id: newUuid(),
        ownerId: user.id,
        access: ViewAccess.Open,
        includeAll: false,
        includeUntagged: false,
        includeTagIds: [tag.id],
        excludeTagIds: [],
        privateAssets: ViewPrivateAssets.Hide,
      };
      const auth = factory.auth({ user, session: {} });
      auth.session!.view = view;

      await expect(sut.getMonths(auth)).resolves.toEqual([{ month, total: 1, reviewed: 0 }]);
      await expect(monthIds(sut, auth)).resolves.toEqual([tagged.id]);
      await expect(lowQualityIds(sut, auth)).resolves.toEqual([tagged.id]);
      await expect(sut.update(auth, { month, isReviewed: true })).resolves.toEqual({ ids: [tagged.id] });
      await expect(monthIds(sut, factory.auth({ user }))).resolves.toEqual([untagged.id]);
    });
  });

  describe('getLowQuality', () => {
    it('should list blurry and dark photos with the reasons, the worst first', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const blurry = await newAsset(ctx, { ownerId: user.id }, { sharpness: 30 });
      const dark = await newAsset(ctx, { ownerId: user.id }, { brightness: 0.01 });
      const both = await newAsset(ctx, { ownerId: user.id }, { sharpness: 1, brightness: 0.05 });
      await newAsset(ctx, { ownerId: user.id }, { sharpness: 500, brightness: 0.5 });
      await newAsset(ctx, { ownerId: user.id });

      const { assets, total } = await sut.getLowQuality(auth, medium);
      expect(total).toBe(3);
      expect(assets.map(({ id, reasons }) => ({ id, reasons }))).toEqual([
        { id: both.id, reasons: [ReviewReason.Blurry, ReviewReason.Dark] },
        { id: dark.id, reasons: [ReviewReason.Dark] },
        { id: blurry.id, reasons: [ReviewReason.Blurry] },
      ]);

      const first = await sut.getLowQuality(auth, { ...medium, size: 1 });
      expect(first.total).toBe(3);
      expect(first.assets.map(({ id }) => id)).toEqual([both.id]);
    });

    it('should find more with a higher sensitivity', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const worst = await newAsset(ctx, { ownerId: user.id }, { sharpness: 10 });
      const bad = await newAsset(ctx, { ownerId: user.id }, { sharpness: 40 });
      const soft = await newAsset(ctx, { ownerId: user.id }, { sharpness: 100 });

      await expect(lowQualityIds(sut, auth, ReviewSensitivity.Low)).resolves.toEqual([worst.id]);
      await expect(lowQualityIds(sut, auth, ReviewSensitivity.Medium)).resolves.toEqual([worst.id, bad.id]);
      await expect(lowQualityIds(sut, auth, ReviewSensitivity.High)).resolves.toEqual([worst.id, bad.id, soft.id]);
    });

    it('should leave out favorites, videos, screenshots and what was reviewed', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const asset = await newAsset(ctx, { ownerId: user.id }, { sharpness: 1 });
      await newAsset(ctx, { ownerId: user.id, isFavorite: true }, { sharpness: 1 });
      await newAsset(ctx, { ownerId: user.id, type: AssetType.Video }, { sharpness: 1 });
      await newAsset(ctx, { ownerId: user.id, originalFileName: 'Screenshot_1.png' }, { sharpness: 1 });
      const reviewed = await newAsset(ctx, { ownerId: user.id }, { sharpness: 1 });
      await sut.update(auth, { ids: [reviewed.id], isReviewed: true });

      await expect(lowQualityIds(sut, auth)).resolves.toEqual([asset.id]);
    });

    it('should list the photos of a stack one by one', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const primary = await newAsset(ctx, { ownerId: user.id }, { sharpness: 500 });
      const second = await newAsset(ctx, { ownerId: user.id }, { sharpness: 1 });
      const third = await newAsset(ctx, { ownerId: user.id }, { sharpness: 2 });
      await ctx.newStack({ ownerId: user.id }, [primary.id, second.id, third.id]);

      await expect(lowQualityIds(sut, auth)).resolves.toEqual([second.id, third.id]);
    });
  });

  describe('duplicates', () => {
    it('should count the groups the duplicates page shows', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const { user: other } = await ctx.newUser();
      const [pair, archived, single, stacked, trashed, foreign] = Array.from({ length: 6 }, () => newUuid());
      const add = (duplicateId: string, dto: AssetOptions = {}) =>
        newAsset(ctx, { ownerId: user.id, duplicateId, ...dto });

      await add(pair);
      await add(pair);
      await add(archived);
      await add(archived, { visibility: AssetVisibility.Archive });
      await add(single);
      const inStack = [await add(stacked), await add(stacked)];
      await ctx.newStack(
        { ownerId: user.id },
        inStack.map(({ id }) => id),
      );
      await add(trashed);
      await add(trashed, { deletedAt: new Date() });
      await add(foreign, { ownerId: other.id });
      await add(foreign, { ownerId: other.id });

      const groups = await ctx.get(DuplicateRepository).getAll(user.id, toPrivateScope(auth));
      expect(groups.map(({ duplicateId }) => duplicateId).toSorted()).toEqual([pair, archived].toSorted());
      await expect(sut.getStatistics(auth, medium)).resolves.toMatchObject({ duplicates: groups.length });
    });
  });

  describe('update', () => {
    it('should mark and unmark assets and return the ones that changed', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const first = await newAsset(ctx, { ownerId: user.id });
      const second = await newAsset(ctx, { ownerId: user.id });
      const ids = [first.id, second.id];

      await expect(sut.update(auth, { ids: [first.id], isReviewed: true })).resolves.toEqual({ ids: [first.id] });
      await expect(sut.update(auth, { ids, isReviewed: true })).resolves.toEqual({ ids: [second.id] });
      await expect(sut.update(auth, { ids, isReviewed: true })).resolves.toEqual({ ids: [] });
      await expect(monthIds(sut, auth)).resolves.toEqual([]);

      await expect(sut.update(auth, { ids: [first.id], isReviewed: false })).resolves.toEqual({ ids: [first.id] });
      await expect(sut.update(auth, { ids: [first.id], isReviewed: false })).resolves.toEqual({ ids: [] });
      await expect(monthIds(sut, auth)).resolves.toEqual([first.id]);
    });

    it('should mark and unmark a month and leave the others alone', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const reviewed = await newAsset(ctx, { ownerId: user.id });
      const left = await newAsset(ctx, { ownerId: user.id });
      const otherMonth = await newAsset(ctx, { ownerId: user.id, day: '2024-06-01T00:00:00.000Z' });
      await sut.update(auth, { ids: [reviewed.id], isReviewed: true });

      await expect(sut.update(auth, { month, isReviewed: true })).resolves.toEqual({ ids: [left.id] });
      await expect(sut.getMonths(auth)).resolves.toEqual([
        { month: '2024-06-01', total: 1, reviewed: 0 },
        { month, total: 2, reviewed: 2 },
      ]);

      const { ids } = await sut.update(auth, { month, isReviewed: false });
      expect(ids.toSorted()).toEqual([reviewed.id, left.id].toSorted());
      await expect(monthIds(sut, auth, '2024-06-01')).resolves.toEqual([otherMonth.id]);
    });

    it('should not touch assets of someone else', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const { user: other, auth: otherAuth } = await newOwner(ctx);
      const own = await newAsset(ctx, { ownerId: user.id });
      const foreign = await newAsset(ctx, { ownerId: other.id });

      await expect(sut.update(auth, { ids: [own.id, foreign.id], isReviewed: true })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await sut.update(auth, { month, isReviewed: true });

      await expect(monthIds(sut, auth)).resolves.toEqual([]);
      await expect(monthIds(sut, otherAuth)).resolves.toEqual([foreign.id]);
    });

    it('should forget a deleted asset', async () => {
      const { sut, ctx } = setup();
      const { user, auth } = await newOwner(ctx);
      const asset = await newAsset(ctx, { ownerId: user.id });
      await sut.update(auth, { ids: [asset.id], isReviewed: true });
      await ctx.database.deleteFrom('asset').where('id', '=', asset.id).execute();

      await expect(
        ctx.database.selectFrom('asset_review').selectAll().where('assetId', '=', asset.id).execute(),
      ).resolves.toEqual([]);
    });
  });
});
