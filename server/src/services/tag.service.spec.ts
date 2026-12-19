import { BadRequestException } from '@nestjs/common';
import { BulkIdErrorReason } from 'src/dtos/asset-ids.response.dto.js';
import { JobName, JobStatus } from 'src/enum.js';
import { Resource } from 'src/resource-paths.js';
import { TagService } from 'src/services/tag.service.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { tagResponseStub, tagStub } from 'test/fixtures/tag.stub.js';
import { newUuidV7 } from 'test/small.factory.js';
import { ServiceMocks, expectResourceEvents, newTestService } from 'test/utils.js';

describe(TagService.name, () => {
  let sut: TagService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(TagService));

    mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-1']));
  });

  it('should work', () => {
    expect(sut).toBeDefined();
  });

  describe('getAll', () => {
    it('should return all tags for a user', async () => {
      mocks.tag.getAll.mockResolvedValue([tagStub.tag]);
      await expect(sut.getAll(authStub.admin)).resolves.toEqual([tagResponseStub.tag1]);
      expect(mocks.tag.getAll).toHaveBeenCalledWith(authStub.admin.user.id, { withHidden: false });
    });
  });

  describe('get', () => {
    it('should throw an error for an invalid id', async () => {
      await expect(sut.get(authStub.admin, 'tag-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.tag.get).toHaveBeenCalledWith('tag-1');
    });

    it('should return a tag for a user', async () => {
      mocks.tag.get.mockResolvedValue(tagStub.tag);
      await expect(sut.get(authStub.admin, 'tag-1')).resolves.toEqual(tagResponseStub.tag1);
      expect(mocks.tag.get).toHaveBeenCalledWith('tag-1');
    });
  });

  describe('create', () => {
    it('should throw an error for no parent tag access', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set());
      await expect(sut.create(authStub.admin, { name: 'tag', parentId: 'tag-parent' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.tag.create).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should create a tag with a parent', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-parent']));
      mocks.tag.create.mockResolvedValue(tagStub.tagCreate);
      mocks.tag.get.mockResolvedValueOnce(tagStub.parentUpsert);
      mocks.tag.get.mockResolvedValueOnce(tagStub.childUpsert);
      await expect(sut.create(authStub.admin, { name: 'tagA', parentId: 'tag-parent' })).resolves.toBeDefined();
      expect(mocks.tag.create).toHaveBeenCalledWith(expect.objectContaining({ value: 'Parent/tagA' }));
    });

    it('should handle invalid parent ids', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-parent']));
      await expect(sut.create(authStub.admin, { name: 'tagA', parentId: 'tag-parent' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.tag.create).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('should throw an error for a duplicate tag', async () => {
      mocks.tag.getByValue.mockResolvedValue(tagStub.tag);
      await expect(sut.create(authStub.admin, { name: 'tag-1' })).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.tag.getByValue).toHaveBeenCalledWith(authStub.admin.user.id, 'tag-1');
      expect(mocks.tag.create).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should create a new tag', async () => {
      mocks.tag.create.mockResolvedValue(tagStub.tagCreate);
      await expect(sut.create(authStub.admin, { name: 'tag-1' })).resolves.toEqual(tagResponseStub.tag1);
      expect(mocks.tag.create).toHaveBeenCalledWith({
        userId: authStub.admin.user.id,
        value: 'tag-1',
      });
    });

    it('should create a new tag with optional color', async () => {
      mocks.tag.create.mockResolvedValue(tagStub.colorCreate);
      mocks.tag.getByValue.mockResolvedValue(void 0);

      await expect(sut.create(authStub.admin, { name: 'tag-1', color: '#000000' })).resolves.toEqual(
        tagResponseStub.color1,
      );

      expect(mocks.tag.create).toHaveBeenCalledWith({
        userId: authStub.admin.user.id,
        value: 'tag-1',
        color: '#000000',
      });
    });

    it('should tell the owner about the new tag', async () => {
      const auth = AuthFactory.create();
      mocks.tag.create.mockResolvedValue(tagStub.tagCreate);

      await sut.create(auth, { name: 'tag-1' });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.tags()] });
    });
  });

  describe('update', () => {
    it('should throw an error for no update permission', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set());
      await expect(sut.update(authStub.admin, 'tag-1', { name: 'tag', color: '#000000' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.tag.update).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should throw an error if updated tag name has a slash', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-parent']));
      await expect(sut.update(authStub.admin, 'tag-1', { name: 'tag/test2', color: '#000000' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.tag.update).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should update a tag', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-1']));
      mocks.tag.update.mockResolvedValue(tagStub.colorCreate);
      mocks.tag.get.mockResolvedValue(tagStub.tag);
      mocks.tag.getAssetIdsByTagId.mockResolvedValue(['asset-1']);
      await expect(sut.update(authStub.admin, 'tag-1', { name: 'tag', color: '#000000' })).resolves.toEqual(
        tagResponseStub.color1,
      );
      expect(mocks.tag.getAssetIdsByTagId).toHaveBeenCalledWith('tag-1');
      expect(mocks.tag.update).toHaveBeenCalledWith('tag-1', { value: 'tag', color: '#000000' }, ['asset-1']);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.SidecarWrite, data: { id: 'asset-1' } }]);
    });

    it('should not sync assets when only the tag color changes', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-1']));
      mocks.tag.update.mockResolvedValue(tagStub.colorCreate);
      mocks.tag.get.mockResolvedValue(tagStub.tag);

      await sut.update(authStub.admin, 'tag-1', { color: '#000000' });

      expect(mocks.tag.getAssetIdsByTagId).not.toHaveBeenCalled();
      expect(mocks.tag.update).toHaveBeenCalledWith('tag-1', { value: 'Tag1', color: '#000000' }, []);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    it('should tell the owner about the updated tag', async () => {
      const auth = AuthFactory.create();
      mocks.tag.update.mockResolvedValue(tagStub.colorCreate);
      mocks.tag.get.mockResolvedValue(tagStub.tag);

      await sut.update(auth, 'tag-1', { color: '#000000' });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.tag({ id: 'tag-1' })] });
    });

    it('should move a tag under another tag and refresh its assets', async () => {
      mocks.access.tag.checkOwnerAccess.mockImplementation((_, ids) => Promise.resolve(new Set(ids)));
      mocks.tag.get.mockImplementation((id) =>
        Promise.resolve(id === 'parent-1' ? { ...tagStub.tag, id: 'parent-1', value: 'Parent' } : tagStub.tag),
      );
      mocks.tag.isInSubtree.mockResolvedValue(false);
      mocks.tag.isHidden.mockResolvedValue(false);
      mocks.tag.update.mockResolvedValue({ ...tagStub.tagCreate, value: 'Parent/Tag1', parentId: 'parent-1' });
      mocks.tag.getAssetIdsByTagId.mockResolvedValue(['asset-1']);
      mocks.job.queueAll.mockResolvedValue();
      mocks.customView.touchAssets.mockResolvedValue();

      await sut.update(authStub.admin, 'tag-1', { parentId: 'parent-1' });

      expect(mocks.tag.update).toHaveBeenCalledWith(
        'tag-1',
        expect.objectContaining({ value: 'Parent/Tag1', parentId: 'parent-1', isHidden: undefined }),
        ['asset-1'],
      );
      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.SidecarWrite, data: { id: 'asset-1' } }]);
      expect(mocks.customView.touchAssets).toHaveBeenCalledWith(['asset-1']);
      expectResourceEvents(mocks, { userIds: [authStub.admin.user.id], changed: [Resource.tags()] });
    });

    it('should keep a tag hidden by its parent hidden when it moves to the top level', async () => {
      mocks.access.tag.checkOwnerAccess.mockImplementation((_, ids) => Promise.resolve(new Set(ids)));
      mocks.tag.get.mockResolvedValue({ ...tagStub.childUpsert, value: 'Private/Child', parentId: 'private' });
      mocks.tag.isHidden.mockResolvedValue(true);
      mocks.tag.update.mockResolvedValue({ ...tagStub.childUpsert, value: 'Child', parentId: null, isHidden: true });
      mocks.tag.getAssetIdsByTagId.mockResolvedValue([]);

      await sut.update(authStub.admin, 'tag-child', { parentId: null });

      expect(mocks.tag.isHidden).toHaveBeenCalledWith('tag-child');
      expect(mocks.tag.update).toHaveBeenCalledWith(
        'tag-child',
        { value: 'Child', color: undefined, isHidden: true, parentId: null },
        [],
      );
    });

    it('should move a tag out from under a hidden parent unhidden only when asked', async () => {
      mocks.access.tag.checkOwnerAccess.mockImplementation((_, ids) => Promise.resolve(new Set(ids)));
      mocks.tag.get.mockResolvedValue({ ...tagStub.childUpsert, value: 'Private/Child', parentId: 'private' });
      mocks.tag.update.mockResolvedValue({ ...tagStub.childUpsert, value: 'Child', parentId: null });
      mocks.tag.getAssetIdsByTagId.mockResolvedValue([]);

      await sut.update(authStub.admin, 'tag-child', { parentId: null, isHidden: false });

      expect(mocks.tag.isHidden).not.toHaveBeenCalled();
      expect(mocks.tag.update).toHaveBeenCalledWith('tag-child', expect.objectContaining({ isHidden: false }), []);
    });

    it('should not unhide a tag moved under another hidden tag', async () => {
      mocks.access.tag.checkOwnerAccess.mockImplementation((_, ids) => Promise.resolve(new Set(ids)));
      mocks.tag.get.mockImplementation((id) =>
        Promise.resolve(
          id === 'other'
            ? { ...tagStub.parentUpsert, id: 'other', value: 'Other', isHidden: true }
            : { ...tagStub.childUpsert, value: 'Private/Child', parentId: 'private' },
        ),
      );
      mocks.tag.isInSubtree.mockResolvedValue(false);
      mocks.tag.isHidden.mockResolvedValue(true);
      mocks.tag.update.mockResolvedValue({ ...tagStub.childUpsert, value: 'Other/Child', parentId: 'other' });
      mocks.tag.getAssetIdsByTagId.mockResolvedValue([]);

      await sut.update(authStub.admin, 'tag-child', { parentId: 'other' });

      expect(mocks.tag.update).toHaveBeenCalledWith('tag-child', expect.objectContaining({ isHidden: undefined }), []);
    });

    it('should not move a tag under one of its children', async () => {
      mocks.access.tag.checkOwnerAccess.mockImplementation((_, ids) => Promise.resolve(new Set(ids)));
      mocks.tag.get.mockResolvedValue(tagStub.tag);
      mocks.tag.isInSubtree.mockResolvedValue(true);

      await expect(sut.update(authStub.admin, 'tag-1', { parentId: 'child-1' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.tag.update).not.toHaveBeenCalled();
    });
  });

  describe('upsert', () => {
    it('should upsert a new tag', async () => {
      mocks.tag.upsertValue.mockResolvedValue(tagStub.parentUpsert);
      await expect(sut.upsert(authStub.admin, { tags: ['Parent'] })).resolves.toBeDefined();
      expect(mocks.tag.upsertValue).toHaveBeenCalledWith({
        value: 'Parent',
        userId: 'admin_id',
        parentId: undefined,
      });
    });

    it('should upsert a nested tag', async () => {
      mocks.tag.upsertValue.mockResolvedValueOnce(tagStub.parentUpsert);
      mocks.tag.upsertValue.mockResolvedValueOnce(tagStub.childUpsert);
      await expect(sut.upsert(authStub.admin, { tags: ['Parent/Child'] })).resolves.toBeDefined();
      expect(mocks.tag.upsertValue).toHaveBeenNthCalledWith(1, {
        value: 'Parent',
        userId: 'admin_id',
        parentId: undefined,
      });
      expect(mocks.tag.upsertValue).toHaveBeenNthCalledWith(2, {
        value: 'Parent/Child',
        userId: 'admin_id',
        parentId: 'tag-parent',
      });
    });

    it('should upsert a tag and ignore leading and trailing slashes', async () => {
      mocks.tag.upsertValue.mockResolvedValueOnce(tagStub.parentUpsert);
      mocks.tag.upsertValue.mockResolvedValueOnce(tagStub.childUpsert);
      await expect(sut.upsert(authStub.admin, { tags: ['/Parent/Child/'] })).resolves.toBeDefined();
      expect(mocks.tag.upsertValue).toHaveBeenNthCalledWith(1, {
        value: 'Parent',
        userId: 'admin_id',
        parentId: undefined,
      });
      expect(mocks.tag.upsertValue).toHaveBeenNthCalledWith(2, {
        value: 'Parent/Child',
        userId: 'admin_id',
        parentId: 'tag-parent',
      });
    });

    it('should tell the owner about the upserted tags', async () => {
      const auth = AuthFactory.create();
      mocks.tag.upsertValue.mockResolvedValue(tagStub.parentUpsert);

      await sut.upsert(auth, { tags: ['Parent'] });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.tags()] });
    });

    it('should not tell anyone when no tags are upserted', async () => {
      await sut.upsert(AuthFactory.create(), { tags: [] });

      expect(mocks.resource.send).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('should throw an error for an invalid id', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set());
      await expect(sut.remove(authStub.admin, 'tag-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.tag.delete).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should remove a tag', async () => {
      mocks.tag.get.mockResolvedValue(tagStub.tag);
      mocks.tag.delete.mockResolvedValue();
      mocks.tag.getAssetIdsByTagId.mockResolvedValue(['asset-1']);

      await sut.remove(authStub.admin, 'tag-1');
      expect(mocks.tag.getAssetIdsByTagId).toHaveBeenCalledWith('tag-1');
      expect(mocks.tag.delete).toHaveBeenCalledWith('tag-1', ['asset-1']);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.SidecarWrite, data: { id: 'asset-1' } }]);
    });

    it('should tell the owner about the removed tag and its children', async () => {
      const auth = AuthFactory.create();
      mocks.tag.delete.mockResolvedValue();
      mocks.tag.getAssetIdsByTagId.mockResolvedValue([]);

      await sut.remove(auth, 'tag-1');

      expectResourceEvents(mocks, { userIds: [auth.user.id], deleted: [Resource.tag({ id: 'tag-1' })] });
    });
  });

  describe('bulkTagAssets', () => {
    it('should handle invalid requests', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set());
      mocks.tag.upsertAssetIds.mockResolvedValue([]);
      await expect(sut.bulkTagAssets(authStub.admin, { tagIds: ['tag-1'], assetIds: ['asset-1'] })).resolves.toEqual({
        count: 0,
      });
      expect(mocks.tag.upsertAssetIds).toHaveBeenCalledWith([]);
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should upsert records', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-1', 'tag-2']));
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1', 'asset-2', 'asset-3']));
      mocks.tag.upsertAssetIds.mockResolvedValue([
        { tagId: 'tag-1', assetId: 'asset-1', updateId: newUuidV7() },
        { tagId: 'tag-1', assetId: 'asset-2', updateId: newUuidV7() },
        { tagId: 'tag-1', assetId: 'asset-3', updateId: newUuidV7() },
        { tagId: 'tag-2', assetId: 'asset-1', updateId: newUuidV7() },
        { tagId: 'tag-2', assetId: 'asset-2', updateId: newUuidV7() },
        { tagId: 'tag-2', assetId: 'asset-3', updateId: newUuidV7() },
      ]);
      await expect(
        sut.bulkTagAssets(authStub.admin, { tagIds: ['tag-1', 'tag-2'], assetIds: ['asset-1', 'asset-2', 'asset-3'] }),
      ).resolves.toEqual({
        count: 3,
      });
      expect(mocks.tag.upsertAssetIds).toHaveBeenCalledWith([
        { tagId: 'tag-1', assetId: 'asset-1' },
        { tagId: 'tag-1', assetId: 'asset-2' },
        { tagId: 'tag-1', assetId: 'asset-3' },
        { tagId: 'tag-2', assetId: 'asset-1' },
        { tagId: 'tag-2', assetId: 'asset-2' },
        { tagId: 'tag-2', assetId: 'asset-3' },
      ]);
    });

    it('should tell the owner once about all tagged assets', async () => {
      const auth = AuthFactory.create();
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-1', 'tag-2']));
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.tag.upsertAssetIds.mockResolvedValue([
        { tagId: 'tag-1', assetId: 'asset-1', updateId: newUuidV7() },
        { tagId: 'tag-2', assetId: 'asset-1', updateId: newUuidV7() },
      ]);

      await sut.bulkTagAssets(auth, { tagIds: ['tag-1', 'tag-2'], assetIds: ['asset-1'] });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.tags()] });
    });
  });

  describe('bulkUntagAssets', () => {
    it('should handle invalid requests', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set());
      mocks.tag.deleteAssetIds.mockResolvedValue([]);
      await expect(sut.bulkUntagAssets(authStub.admin, { tagIds: ['tag-1'], assetIds: ['asset-1'] })).resolves.toEqual({
        count: 0,
      });
      expect(mocks.tag.deleteAssetIds).toHaveBeenCalledWith([], []);
      expect(mocks.event.emit).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should count each untagged asset once', async () => {
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-1', 'tag-2']));
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1', 'asset-2', 'asset-3']));
      mocks.tag.deleteAssetIds.mockResolvedValue([
        { tagId: 'tag-1', assetId: 'asset-1', updateId: newUuidV7() },
        { tagId: 'tag-1', assetId: 'asset-2', updateId: newUuidV7() },
        { tagId: 'tag-1', assetId: 'asset-3', updateId: newUuidV7() },
        { tagId: 'tag-2', assetId: 'asset-1', updateId: newUuidV7() },
        { tagId: 'tag-2', assetId: 'asset-2', updateId: newUuidV7() },
      ]);

      await expect(
        sut.bulkUntagAssets(authStub.admin, {
          tagIds: ['tag-1', 'tag-2'],
          assetIds: ['asset-1', 'asset-2', 'asset-3'],
        }),
      ).resolves.toEqual({ count: 3 });

      expect(mocks.tag.deleteAssetIds).toHaveBeenCalledWith(['tag-1', 'tag-2'], ['asset-1', 'asset-2', 'asset-3']);
      for (const assetId of ['asset-1', 'asset-2', 'asset-3']) {
        expect(mocks.event.emit).toHaveBeenCalledWith('AssetUntag', { assetId });
      }
      expect(mocks.event.emit).toHaveBeenCalledTimes(3);
    });

    it('should tell the owner once about all untagged assets', async () => {
      const auth = AuthFactory.create();
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-1', 'tag-2']));
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.tag.deleteAssetIds.mockResolvedValue([
        { tagId: 'tag-1', assetId: 'asset-1', updateId: newUuidV7() },
        { tagId: 'tag-2', assetId: 'asset-1', updateId: newUuidV7() },
      ]);

      await sut.bulkUntagAssets(auth, { tagIds: ['tag-1', 'tag-2'], assetIds: ['asset-1'] });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.tags()] });
    });
  });

  describe('getAllForAssets', () => {
    it('should throw an error for no asset update access', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      await expect(sut.getAllForAssets(authStub.admin, ['asset-1'])).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.tag.getIdsForAssets).not.toHaveBeenCalled();
    });
    it('should get all tags for the specified assets', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      mocks.tag.getIdsForAssets.mockResolvedValue([{ tagId: tagStub.tag.id, assetIds: ['asset-1'] }]);
      await expect(sut.getAllForAssets(authStub.admin, ['asset-1'])).resolves.toEqual([
        {
          tagId: tagStub.tag.id,
          assetIds: ['asset-1'],
        },
      ]);
      expect(mocks.tag.getIdsForAssets).toHaveBeenCalledWith(['asset-1'], { withHidden: false });
    });
  });

  describe('addAssets', () => {
    it('should handle invalid ids', async () => {
      mocks.tag.getAssetIds.mockResolvedValue(new Set());
      await expect(sut.addAssets(authStub.admin, 'tag-1', { ids: ['asset-1'] })).resolves.toEqual([
        { id: 'asset-1', success: false, error: 'no_permission' },
      ]);
      expect(mocks.tag.getAssetIds).toHaveBeenCalledWith('tag-1', ['asset-1']);
      expect(mocks.tag.addAssetIds).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should accept accept ids that are new and reject the rest', async () => {
      mocks.tag.get.mockResolvedValue(tagStub.tag);
      mocks.tag.getAssetIds.mockResolvedValue(new Set(['asset-1']));
      mocks.tag.addAssetIds.mockResolvedValue();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-2']));

      await expect(
        sut.addAssets(authStub.admin, 'tag-1', {
          ids: ['asset-1', 'asset-2'],
        }),
      ).resolves.toEqual([
        { id: 'asset-1', success: false, error: BulkIdErrorReason.DUPLICATE },
        { id: 'asset-2', success: true },
      ]);

      expect(mocks.tag.getAssetIds).toHaveBeenCalledWith('tag-1', ['asset-1', 'asset-2']);
      expect(mocks.tag.addAssetIds).toHaveBeenCalledWith('tag-1', ['asset-2']);
    });

    it('should tell the owner about the tagged assets', async () => {
      const auth = AuthFactory.create();
      mocks.tag.getAssetIds.mockResolvedValue(new Set());
      mocks.tag.addAssetIds.mockResolvedValue();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

      await sut.addAssets(auth, 'tag-1', { ids: ['asset-1'] });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.tag({ id: 'tag-1' })] });
    });
  });

  describe('removeAssets', () => {
    it('should throw an error for an invalid id', async () => {
      mocks.tag.getAssetIds.mockResolvedValue(new Set());
      mocks.tag.removeAssetIds.mockResolvedValue();

      await expect(sut.removeAssets(authStub.admin, 'tag-1', { ids: ['asset-1'] })).resolves.toEqual([
        { id: 'asset-1', success: false, error: 'not_found' },
      ]);
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should accept accept ids that are tagged and reject the rest', async () => {
      mocks.tag.get.mockResolvedValue(tagStub.tag);
      mocks.tag.getAssetIds.mockResolvedValue(new Set(['asset-1']));
      mocks.tag.removeAssetIds.mockResolvedValue();

      await expect(
        sut.removeAssets(authStub.admin, 'tag-1', {
          ids: ['asset-1', 'asset-2'],
        }),
      ).resolves.toEqual([
        { id: 'asset-1', success: true },
        { id: 'asset-2', success: false, error: BulkIdErrorReason.NOT_FOUND },
      ]);

      expect(mocks.tag.getAssetIds).toHaveBeenCalledWith('tag-1', ['asset-1', 'asset-2']);
      expect(mocks.tag.removeAssetIds).toHaveBeenCalledWith('tag-1', ['asset-1']);
    });

    it('should tell the owner about the untagged assets', async () => {
      const auth = AuthFactory.create();
      mocks.tag.getAssetIds.mockResolvedValue(new Set(['asset-1']));
      mocks.tag.removeAssetIds.mockResolvedValue();

      await sut.removeAssets(auth, 'tag-1', { ids: ['asset-1'] });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.tag({ id: 'tag-1' })] });
    });
  });

  describe('handleTagCleanup', () => {
    it('should delete empty tags', async () => {
      mocks.tag.deleteEmptyTags.mockResolvedValue();

      await expect(sut.handleTagCleanup()).resolves.toBe(JobStatus.Success);

      expect(mocks.tag.deleteEmptyTags).toHaveBeenCalled();
    });
  });
});
