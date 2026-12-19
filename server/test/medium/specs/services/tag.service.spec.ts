import { Kysely } from 'kysely';
import { BulkIdErrorReason } from 'src/dtos/asset-ids.response.dto.js';
import { JobName, JobStatus, ViewAccess, ViewPrivateAssets } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { CustomViewRepository } from 'src/repositories/custom-view.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { DB } from 'src/schema/index.js';
import { TagService } from 'src/services/tag.service.js';
import { upsertTags } from 'src/utils/tag.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

// eslint-disable-next-line unicorn/no-unnecessary-parameters
const setup = (db?: Kysely<DB>) => {
  return newMediumService(TagService, {
    database: db || defaultDatabase,
    real: [AssetRepository, TagRepository, AccessRepository, CustomViewRepository],
    mock: [ResourceRepository, EventRepository, JobRepository, LoggingRepository],
  });
};

/** Family, Family/Kids and Friends, one asset tagged Family/Kids */
const newTree = async () => {
  const { sut, ctx } = setup();
  ctx.getMock(JobRepository).queueAll.mockResolvedValue();
  ctx.getMock(EventRepository).emit.mockResolvedValue();
  const { user } = await ctx.newUser();
  const auth = factory.auth({ user });
  const tags = ctx.get(TagRepository);
  const [family, kids, friends] = await upsertTags(tags, {
    userId: user.id,
    tags: ['Family', 'Family/Kids', 'Friends'],
  });
  const { asset } = await ctx.newAsset({ ownerId: user.id });
  await sut.addAssets(auth, kids.id, { ids: [asset.id] });
  return { sut, ctx, auth, user, family, kids, friends, asset };
};

const ancestorsOf = async (ctx: ReturnType<typeof setup>['ctx'], tagId: string) => {
  const rows = await ctx.database
    .selectFrom('tag_closure')
    .innerJoin('tag', 'tag.id', 'tag_closure.id_ancestor')
    .select('tag.value')
    .where('tag_closure.id_descendant', '=', tagId)
    .execute();
  return rows.map(({ value }) => value).toSorted();
};

const exifTags = async (ctx: ReturnType<typeof setup>['ctx'], assetId: string) => {
  const { tags } = await ctx.database
    .selectFrom('asset_exif')
    .select('tags')
    .where('assetId', '=', assetId)
    .executeTakeFirstOrThrow();
  return tags;
};

/** A tag owned by one user, plus another user's auth to attempt access with */
const newTagOfAnotherUser = async (ctx: ReturnType<typeof setup>['ctx']) => {
  const { user } = await ctx.newUser();
  const { user: otherUser } = await ctx.newUser();
  const [tag] = await upsertTags(ctx.get(TagRepository), { userId: user.id, tags: ['tag-1'] });

  return { tag, auth: factory.auth({ user }), otherAuth: factory.auth({ user: otherUser }) };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(TagService.name, () => {
  describe('get', () => {
    it('should not return a tag of another user', async () => {
      const { sut, ctx } = setup();
      const { tag, otherAuth } = await newTagOfAnotherUser(ctx);

      await expect(sut.get(otherAuth, tag.id)).rejects.toThrow('Not found or no tag.read access');
    });
  });

  describe('update', () => {
    it('should not update a tag of another user', async () => {
      const { sut, ctx } = setup();
      const { tag, otherAuth } = await newTagOfAnotherUser(ctx);

      await expect(sut.update(otherAuth, tag.id, { color: '#000000' })).rejects.toThrow(
        'Not found or no tag.update access',
      );
    });

    it('should sync renamed tags and descendants to the exif table', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const { asset: parentAsset } = await ctx.newAsset({ ownerId: user.id });
      const { asset: childAsset } = await ctx.newAsset({ ownerId: user.id });
      const tagRepo = ctx.get(TagRepository);
      const [parentTag, childTag] = await upsertTags(tagRepo, {
        userId: user.id,
        tags: ['parent', 'parent/child'],
      });
      await ctx.newTagAsset({ tagIds: [parentTag.id], assetIds: [parentAsset.id] });
      await ctx.newTagAsset({ tagIds: [childTag.id], assetIds: [childAsset.id] });
      await ctx.newExif({ assetId: parentAsset.id, tags: ['parent'] });
      await ctx.newExif({ assetId: childAsset.id, tags: ['parent/child'] });

      await sut.update(factory.auth({ user }), parentTag.id, { name: 'renamed' });

      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select(['assetId', 'lockedProperties', 'tags'])
          .where('assetId', 'in', [parentAsset.id, childAsset.id])
          .orderBy('assetId')
          .execute(),
      ).resolves.toEqual(
        expect.arrayContaining([
          { assetId: parentAsset.id, lockedProperties: ['tags'], tags: ['renamed'] },
          { assetId: childAsset.id, lockedProperties: ['tags'], tags: ['renamed/child'] },
        ]),
      );
      expect(ctx.getMock(JobRepository).queueAll).toHaveBeenCalledWith(
        expect.arrayContaining([
          { name: JobName.SidecarWrite, data: { id: parentAsset.id } },
          { name: JobName.SidecarWrite, data: { id: childAsset.id } },
        ]),
      );
    });

    it('should move a tag with its children under another tag', async () => {
      const { sut, ctx, auth, family, kids, friends, asset } = await newTree();

      await expect(sut.update(auth, family.id, { parentId: friends.id })).resolves.toEqual(
        expect.objectContaining({ id: family.id, value: 'Friends/Family', parentId: friends.id }),
      );

      await expect(sut.get(auth, kids.id)).resolves.toEqual(expect.objectContaining({ value: 'Friends/Family/Kids' }));
      expect(await ancestorsOf(ctx, kids.id)).toEqual(['Friends', 'Friends/Family', 'Friends/Family/Kids']);
      expect(await exifTags(ctx, asset.id)).toEqual(['Friends/Family/Kids']);
      expect(ctx.getMock(JobRepository).queueAll).toHaveBeenCalledWith([
        { name: 'SidecarWrite', data: { id: asset.id } },
      ]);
    });

    it('should rename and move in one update, and move back to the top level', async () => {
      const { sut, ctx, auth, family, kids, asset } = await newTree();

      await expect(sut.update(auth, kids.id, { name: 'Children', parentId: null })).resolves.toEqual(
        expect.objectContaining({ value: 'Children' }),
      );
      expect(await ancestorsOf(ctx, kids.id)).toEqual(['Children']);
      expect(await exifTags(ctx, asset.id)).toEqual(['Children']);

      await sut.update(auth, kids.id, { parentId: family.id });
      expect(await ancestorsOf(ctx, kids.id)).toEqual(['Family', 'Family/Children']);
      expect(await exifTags(ctx, asset.id)).toEqual(['Family/Children']);
    });

    it('should not move a tag under itself or one of its children', async () => {
      const { sut, auth, family, kids } = await newTree();

      await expect(sut.update(auth, family.id, { parentId: family.id })).rejects.toThrow(
        'A tag cannot move under itself or one of its children',
      );
      await expect(sut.update(auth, family.id, { parentId: kids.id })).rejects.toThrow(
        'A tag cannot move under itself or one of its children',
      );
    });

    it('should not move or rename a tag onto an existing path', async () => {
      const { sut, ctx, auth, user, kids, friends } = await newTree();
      await upsertTags(ctx.get(TagRepository), { userId: user.id, tags: ['Friends/Kids'] });

      await expect(sut.update(auth, kids.id, { parentId: friends.id })).rejects.toThrow(
        'A tag with that name already exists',
      );
      await expect(sut.update(auth, friends.id, { name: 'Family' })).rejects.toThrow(
        'A tag with that name already exists',
      );
    });

    it('should keep the stored tag values of assets in step with a rename', async () => {
      const { sut, ctx, auth, family, asset } = await newTree();

      await sut.update(auth, family.id, { name: 'Relatives' });

      expect(await exifTags(ctx, asset.id)).toEqual(['Relatives/Kids']);
    });

    it('should keep a tag hidden by its parent hidden when it moves out from under it', async () => {
      const { sut, ctx, user } = await newTree();
      const tags = ctx.get(TagRepository);
      const [hidden, secret] = await upsertTags(tags, { userId: user.id, tags: ['Private', 'Private/Secret'] });
      await tags.update(hidden.id, { isHidden: true });
      const unlocked = factory.auth({ user, session: { privateMode: true } });

      await expect(sut.update(unlocked, secret.id, { parentId: null })).resolves.toEqual(
        expect.objectContaining({ value: 'Secret', parentId: undefined, isHidden: true }),
      );

      const locked = await sut.getAll(factory.auth({ user }));
      expect(locked.map(({ value }) => value)).not.toContain('Secret');
    });

    it('should not let a locked session move a tag under or out of a hidden tag', async () => {
      const { sut, ctx, auth, user, friends } = await newTree();
      const tags = ctx.get(TagRepository);
      const [hidden, secret] = await upsertTags(tags, { userId: user.id, tags: ['Private', 'Private/Secret'] });
      await tags.update(hidden.id, { isHidden: true });

      await expect(sut.update(auth, friends.id, { parentId: hidden.id })).rejects.toThrow(
        'Not found or no tag.read access',
      );
      await expect(sut.update(auth, secret.id, { parentId: null })).rejects.toThrow(
        'Not found or no tag.update access',
      );
    });
  });

  describe('remove', () => {
    it('should not remove a tag of another user', async () => {
      const { sut, ctx } = setup();
      const { tag, auth, otherAuth } = await newTagOfAnotherUser(ctx);

      await expect(sut.remove(otherAuth, tag.id)).rejects.toThrow('Not found or no tag.delete access');
      await expect(sut.get(auth, tag.id)).resolves.toEqual(expect.objectContaining({ id: tag.id }));
    });
  });

  describe('addAssets', () => {
    it('should not add assets to a tag of another user', async () => {
      const { sut, ctx } = setup();
      const { tag, otherAuth } = await newTagOfAnotherUser(ctx);
      const { asset } = await ctx.newAsset({ ownerId: otherAuth.user.id });

      await expect(sut.addAssets(otherAuth, tag.id, { ids: [asset.id] })).rejects.toThrow(
        'Not found or no tag.asset access',
      );
    });

    it('should lock exif column', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(EventRepository).emit.mockResolvedValue();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const [tag] = await upsertTags(ctx.get(TagRepository), { userId: user.id, tags: ['tag-1'] });
      const authDto = factory.auth({ user });

      await sut.addAssets(authDto, tag.id, { ids: [asset.id] });
      await expect(
        ctx.database
          .selectFrom('asset_exif')
          .select(['lockedProperties', 'tags'])
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({
        lockedProperties: ['tags'],
        tags: ['tag-1'],
      });
      await expect(ctx.get(TagRepository).getByValue(user.id, 'tag-1')).resolves.toEqual(
        expect.objectContaining({ id: tag.id }),
      );
      await expect(ctx.get(TagRepository).getAssetIds(tag.id, [asset.id])).resolves.toContain(asset.id);
    });

    it('should not tag a partner asset', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(EventRepository).emit.mockResolvedValue();
      const { user: owner } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: owner.id, inTimeline: true });
      const { asset } = await ctx.newAsset({ ownerId: partner.id });
      const [tag] = await upsertTags(ctx.get(TagRepository), { userId: owner.id, tags: ['tag-1'] });
      const authDto = factory.auth({ user: owner });

      await expect(sut.addAssets(authDto, tag.id, { ids: [asset.id] })).resolves.toEqual([
        { id: asset.id, success: false, error: BulkIdErrorReason.NO_PERMISSION },
      ]);
    });
  });

  describe('getAllForAssets', () => {
    it('should list for each tag which of the assets carry it', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { asset: first } = await ctx.newAsset({ ownerId: user.id });
      const { asset: second } = await ctx.newAsset({ ownerId: user.id });
      const { asset: outside } = await ctx.newAsset({ ownerId: user.id });
      const { tag: both } = await ctx.newTag({ userId: user.id, value: 'Both' });
      const { tag: one } = await ctx.newTag({ userId: user.id, value: 'One' });
      const { tag: elsewhere } = await ctx.newTag({ userId: user.id, value: 'Elsewhere' });
      await ctx.newTagAsset({ tagIds: [both.id], assetIds: [first.id, second.id] });
      await ctx.newTagAsset({ tagIds: [one.id], assetIds: [first.id] });
      await ctx.newTagAsset({ tagIds: [elsewhere.id], assetIds: [outside.id] });

      const assignments = await sut.getAllForAssets(auth, [first.id, second.id]);

      expect(assignments.map(({ tagId, assetIds }) => ({ tagId, assetIds: assetIds?.toSorted() }))).toEqual(
        expect.arrayContaining([
          { tagId: both.id, assetIds: [first.id, second.id].toSorted() },
          { tagId: one.id, assetIds: [first.id] },
        ]),
      );
      expect(assignments).toHaveLength(2);
    });

    it('should leave out hidden tags while private mode is locked', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { tag: secret } = await ctx.newTag({ userId: user.id, value: 'Secret', isHidden: true });
      await ctx.newTagAsset({ tagIds: [secret.id], assetIds: [asset.id] });

      await expect(sut.getAllForAssets(factory.auth({ user }), [asset.id])).resolves.toEqual([]);
      await expect(
        sut.getAllForAssets(factory.auth({ user, session: { privateMode: true } }), [asset.id]),
      ).resolves.toEqual([expect.objectContaining({ tagId: secret.id, assetIds: [asset.id] })]);
    });

    it('should not return tags of a partner asset', async () => {
      const { sut, ctx } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: owner.id, inTimeline: true });
      const { asset } = await ctx.newAsset({ ownerId: partner.id });
      const [tag] = await upsertTags(ctx.get(TagRepository), { userId: partner.id, tags: ['tag-1'] });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });

      await expect(sut.getAllForAssets(factory.auth({ user: owner }), [asset.id])).rejects.toThrow(
        'Not found or no asset.update access',
      );
    });

    it('should not fail for assets a tag took out of the session view', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user, session: { privateMode: false } });
      const { asset: shown } = await ctx.newAsset({ ownerId: user.id });
      const { asset: excluded } = await ctx.newAsset({ ownerId: user.id });
      // the view excludes Hide, so Hide/Child takes an asset out of it too
      const [food, hide, hideChild] = await upsertTags(ctx.get(TagRepository), {
        userId: user.id,
        tags: ['Food', 'Hide', 'Hide/Child'],
      });
      await ctx.newTagAsset({ tagIds: [food.id], assetIds: [shown.id, excluded.id] });
      await ctx.newTagAsset({ tagIds: [hideChild.id], assetIds: [excluded.id] });
      auth.session!.view = {
        id: factory.uuid(),
        ownerId: user.id,
        access: ViewAccess.Open,
        includeAll: true,
        includeUntagged: false,
        includeTagIds: [],
        excludeTagIds: [hide.id],
        privateAssets: ViewPrivateAssets.Hide,
      };

      const assignments = await sut.getAllForAssets(auth, [shown.id, excluded.id]);

      expect(assignments.map(({ tagId, assetIds }) => ({ tagId, assetIds: assetIds?.toSorted() }))).toEqual(
        expect.arrayContaining([
          { tagId: food.id, assetIds: [shown.id, excluded.id].toSorted() },
          { tagId: hideChild.id, assetIds: [excluded.id] },
        ]),
      );
      expect(assignments).toHaveLength(2);
    });
  });

  describe('bulkTagAssets', () => {
    it('should only untag the requested tags from the requested assets', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(EventRepository).emit.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { asset: assetA } = await ctx.newAsset({ ownerId: user.id });
      const { asset: assetB } = await ctx.newAsset({ ownerId: user.id });
      const [tagX, tagY] = await upsertTags(ctx.get(TagRepository), { userId: user.id, tags: ['tag-x', 'tag-y'] });
      await sut.bulkTagAssets(auth, { tagIds: [tagX.id, tagY.id], assetIds: [assetA.id, assetB.id] });

      await expect(sut.bulkUntagAssets(auth, { tagIds: [tagX.id], assetIds: [assetA.id] })).resolves.toEqual({
        count: 1,
      });

      const tagRepository = ctx.get(TagRepository);
      await expect(tagRepository.getAssetIds(tagX.id, [assetA.id, assetB.id])).resolves.toEqual(new Set([assetB.id]));
      await expect(tagRepository.getAssetIds(tagY.id, [assetA.id, assetB.id])).resolves.toEqual(
        new Set([assetA.id, assetB.id]),
      );
    });

    it('should tag and untag more pairs than fit in one query', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(EventRepository).emit.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const assetIds: string[] = [];
      for (let index = 0; index < 256; index++) {
        const { asset } = await ctx.newAsset({ ownerId: user.id });
        assetIds.push(asset.id);
      }
      const tags = await upsertTags(ctx.get(TagRepository), {
        userId: user.id,
        tags: Array.from({ length: 256 }, (_, index) => `tag-${index}`),
      });
      const tagIds = tags.map(({ id }) => id);

      await expect(sut.bulkTagAssets(auth, { tagIds, assetIds })).resolves.toEqual({ count: 256 });
      await expect(sut.bulkUntagAssets(auth, { tagIds, assetIds })).resolves.toEqual({ count: 256 });
    });
  });

  describe('removeAssets', () => {
    it('should not remove assets from a tag of another user', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(EventRepository).emit.mockResolvedValue();
      const { tag, auth, otherAuth } = await newTagOfAnotherUser(ctx);
      const { asset } = await ctx.newAsset({ ownerId: auth.user.id });
      await sut.addAssets(auth, tag.id, { ids: [asset.id] });

      await expect(sut.removeAssets(otherAuth, tag.id, { ids: [asset.id] })).rejects.toThrow(
        'Not found or no tag.asset access',
      );
      await expect(ctx.get(TagRepository).getAssetIds(tag.id, [asset.id])).resolves.toContain(asset.id);
    });
  });

  describe('deleteEmptyTags', () => {
    it('single tag exists, not connected to any assets, and is deleted', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const tagRepo = ctx.get(TagRepository);
      const [tag] = await upsertTags(tagRepo, { userId: user.id, tags: ['tag-1'] });

      await expect(tagRepo.getByValue(user.id, 'tag-1')).resolves.toEqual(expect.objectContaining({ id: tag.id }));
      await expect(sut.handleTagCleanup()).resolves.toBe(JobStatus.Success);
      await expect(tagRepo.getByValue(user.id, 'tag-1')).resolves.toBeUndefined();
    });

    it('single tag exists, connected to one asset, and is not deleted', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const tagRepo = ctx.get(TagRepository);
      const [tag] = await upsertTags(tagRepo, { userId: user.id, tags: ['tag-1'] });

      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });

      await expect(tagRepo.getByValue(user.id, 'tag-1')).resolves.toEqual(expect.objectContaining({ id: tag.id }));
      await expect(sut.handleTagCleanup()).resolves.toBe(JobStatus.Success);
      await expect(tagRepo.getByValue(user.id, 'tag-1')).resolves.toEqual(expect.objectContaining({ id: tag.id }));
    });

    it('hierarchical tag exists, and the parent is connected to an asset, and the child is deleted', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const tagRepo = ctx.get(TagRepository);
      const [parentTag, childTag] = await upsertTags(tagRepo, { userId: user.id, tags: ['parent', 'parent/child'] });

      await ctx.newTagAsset({ tagIds: [parentTag.id], assetIds: [asset.id] });

      await expect(tagRepo.getByValue(user.id, 'parent')).resolves.toEqual(
        expect.objectContaining({ id: parentTag.id }),
      );
      await expect(tagRepo.getByValue(user.id, 'parent/child')).resolves.toEqual(
        expect.objectContaining({ id: childTag.id }),
      );
      await expect(sut.handleTagCleanup()).resolves.toBe(JobStatus.Success);
      await expect(tagRepo.getByValue(user.id, 'parent')).resolves.toEqual(
        expect.objectContaining({ id: parentTag.id }),
      );
      await expect(tagRepo.getByValue(user.id, 'parent/child')).resolves.toBeUndefined();
    });

    it('hierarchical tag exists, and only the child is connected to an asset, and nothing is deleted', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const tagRepo = ctx.get(TagRepository);
      const [parentTag, childTag] = await upsertTags(tagRepo, { userId: user.id, tags: ['parent', 'parent/child'] });

      await ctx.newTagAsset({ tagIds: [childTag.id], assetIds: [asset.id] });

      await expect(tagRepo.getByValue(user.id, 'parent')).resolves.toEqual(
        expect.objectContaining({ id: parentTag.id }),
      );
      await expect(tagRepo.getByValue(user.id, 'parent/child')).resolves.toEqual(
        expect.objectContaining({ id: childTag.id }),
      );
      await expect(sut.handleTagCleanup()).resolves.toBe(JobStatus.Success);
      await expect(tagRepo.getByValue(user.id, 'parent')).resolves.toEqual(
        expect.objectContaining({ id: parentTag.id }),
      );
      await expect(tagRepo.getByValue(user.id, 'parent/child')).resolves.toEqual(
        expect.objectContaining({ id: childTag.id }),
      );
    });

    it('hierarchical tag exists, and neither parent nor child is connected to an asset, and both are deleted', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const tagRepo = ctx.get(TagRepository);
      const [parentTag, childTag] = await upsertTags(tagRepo, { userId: user.id, tags: ['parent', 'parent/child'] });

      await expect(tagRepo.getByValue(user.id, 'parent')).resolves.toEqual(
        expect.objectContaining({ id: parentTag.id }),
      );
      await expect(tagRepo.getByValue(user.id, 'parent/child')).resolves.toEqual(
        expect.objectContaining({ id: childTag.id }),
      );
      await expect(sut.handleTagCleanup()).resolves.toBe(JobStatus.Success);
      await expect(tagRepo.getByValue(user.id, 'parent/child')).resolves.toBeUndefined();
      await expect(tagRepo.getByValue(user.id, 'parent')).resolves.toBeUndefined();
    });
  });
});
