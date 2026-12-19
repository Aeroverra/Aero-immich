import { BadRequestException } from '@nestjs/common';
import { StackSource, StackUserEditAction } from 'src/enum.js';
import { Resource } from 'src/resource-paths.js';
import { StackService } from 'src/services/stack.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { StackFactory } from 'test/factories/stack.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { getForStack } from 'test/mappers.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, expectResourceEvents, newTestService } from 'test/utils.js';

describe(StackService.name, () => {
  let sut: StackService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(StackService));
  });

  it('should be defined', () => {
    expect(sut).toBeDefined();
  });

  describe('search', () => {
    it('should search stacks', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.from().exif().build();
      const stack = StackFactory.from()
        .primaryAsset(asset, (builder) => builder.exif())
        .build();
      mocks.stack.search.mockResolvedValue([getForStack(stack)]);

      await sut.search(auth, { primaryAssetId: asset.id });
      expect(mocks.stack.search).toHaveBeenCalledWith(
        {
          ownerId: auth.user.id,
          primaryAssetId: asset.id,
        },
        { privateMode: false, userId: expect.any(String) },
      );
    });
  });

  describe('create', () => {
    it('should require asset.update permissions', async () => {
      const auth = AuthFactory.create();
      const [primaryAsset, asset] = [AssetFactory.create(), AssetFactory.create()];

      await expect(sut.create(auth, { assetIds: [primaryAsset.id, asset.id] })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.access.asset.checkOwnerAccess).toHaveBeenCalled();
      expect(mocks.stack.create).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should create a stack', async () => {
      const auth = AuthFactory.create();
      const [primaryAsset, asset] = [AssetFactory.from().exif().build(), AssetFactory.from().exif().build()];
      const stack = StackFactory.from()
        .primaryAsset(primaryAsset, (builder) => builder.exif())
        .asset(asset, (builder) => builder.exif())
        .build();

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([primaryAsset.id, asset.id]));
      mocks.stack.getForUserEdit.mockResolvedValue([]);
      mocks.stack.create.mockResolvedValue(getForStack(stack));

      await expect(sut.create(auth, { assetIds: [primaryAsset.id, asset.id] })).resolves.toEqual({
        id: stack.id,
        primaryAssetId: primaryAsset.id,
        assets: [expect.objectContaining({ id: primaryAsset.id }), expect.objectContaining({ id: asset.id })],
        source: StackSource.Manual,
      });

      expect(mocks.stack.create).toHaveBeenCalledWith(
        { ownerId: auth.user.id },
        [primaryAsset.id, asset.id],
        expect.anything(),
      );
      expect(mocks.event.emit).toHaveBeenCalledWith('StackCreate', {
        stackId: stack.id,
        userId: auth.user.id,
      });
      expect(mocks.event.emit).not.toHaveBeenCalledWith('StackUserEdit', expect.anything());
      expect(mocks.access.asset.checkOwnerAccess).toHaveBeenCalled();
      expect(mocks.asset.updateAll).not.toHaveBeenCalled();
    });

    it('should report the stacks that were merged into the new stack', async () => {
      const auth = AuthFactory.create();
      const [primaryAsset, asset, sibling, lone, loneSibling] = [
        AssetFactory.from().exif().build(),
        AssetFactory.from().exif().build(),
        AssetFactory.from().exif().build(),
        AssetFactory.from().exif().build(),
        AssetFactory.from().exif().build(),
      ];
      const stack = StackFactory.from()
        .primaryAsset(primaryAsset, (builder) => builder.exif())
        .asset(asset, (builder) => builder.exif())
        .asset(sibling, (builder) => builder.exif())
        .asset(lone, (builder) => builder.exif())
        .build();

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([primaryAsset.id, asset.id, lone.id]));
      mocks.stack.getForUserEdit.mockResolvedValue([
        // an automatic stack whose primary asset was passed moves as a whole
        {
          id: 'auto-stack',
          primaryAssetId: asset.id,
          source: StackSource.Auto,
          assets: [{ id: asset.id }, { id: sibling.id }],
        },
        // a manual stack that only loses the asset that was passed
        {
          id: 'manual-stack',
          primaryAssetId: loneSibling.id,
          source: StackSource.Manual,
          assets: [{ id: loneSibling.id }, { id: lone.id }],
        },
      ]);
      mocks.stack.create.mockResolvedValue(getForStack(stack));

      await sut.create(auth, { assetIds: [primaryAsset.id, asset.id, lone.id] });

      expect(mocks.stack.getForUserEdit).toHaveBeenCalledWith({ assetIds: [primaryAsset.id, asset.id, lone.id] });
      expect(mocks.event.emit).toHaveBeenCalledWith('StackUserEdit', {
        userId: auth.user.id,
        stackId: 'auto-stack',
        source: StackSource.Auto,
        action: StackUserEditAction.Merge,
        assetIds: [asset.id, sibling.id],
        targetStackId: stack.id,
      });
      expect(mocks.event.emit).toHaveBeenCalledWith('StackUserEdit', {
        userId: auth.user.id,
        stackId: 'manual-stack',
        source: StackSource.Manual,
        action: StackUserEditAction.Merge,
        assetIds: [lone.id],
        targetStackId: stack.id,
      });
    });

    it('should mark every member private when one member is private', async () => {
      const auth = AuthFactory.from().session({ privateMode: true }).build();
      const [primaryAsset, asset] = [
        AssetFactory.from().exif().build(),
        AssetFactory.from({ isPrivate: true }).exif().build(),
      ];
      const stack = StackFactory.from()
        .primaryAsset(primaryAsset, (builder) => builder.exif())
        .asset(asset, (builder) => builder.exif())
        .build();

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([primaryAsset.id, asset.id]));
      mocks.stack.getForUserEdit.mockResolvedValue([]);
      mocks.stack.create.mockResolvedValue(getForStack(stack));

      await expect(sut.create(auth, { assetIds: [primaryAsset.id, asset.id] })).resolves.toEqual({
        id: stack.id,
        primaryAssetId: primaryAsset.id,
        assets: [
          expect.objectContaining({ id: primaryAsset.id, isPrivate: true }),
          expect.objectContaining({ id: asset.id, isPrivate: true }),
        ],
        source: StackSource.Manual,
      });

      expect(mocks.asset.updateAll).toHaveBeenCalledWith([primaryAsset.id], { isPrivate: true });
      expect(mocks.event.emit).toHaveBeenCalledWith('AssetPrivateUpdateAll', {
        assetIds: [primaryAsset.id],
        userId: auth.user.id,
      });
    });

    it('should not flag anything when every member is private already', async () => {
      const auth = AuthFactory.from().session({ privateMode: true }).build();
      const [primaryAsset, asset] = [
        AssetFactory.from({ isPrivate: true }).exif().build(),
        AssetFactory.from({ isPrivate: true }).exif().build(),
      ];
      const stack = StackFactory.from()
        .primaryAsset(primaryAsset, (builder) => builder.exif())
        .asset(asset, (builder) => builder.exif())
        .build();

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([primaryAsset.id, asset.id]));
      mocks.stack.getForUserEdit.mockResolvedValue([]);
      mocks.stack.create.mockResolvedValue(getForStack(stack));

      await sut.create(auth, { assetIds: [primaryAsset.id, asset.id] });

      expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalledWith('AssetPrivateUpdateAll', expect.anything());
    });

    it('should tell the owner about the new stack', async () => {
      const auth = AuthFactory.create();
      const [primaryAsset, asset] = [AssetFactory.from().exif().build(), AssetFactory.from().exif().build()];
      const stack = StackFactory.from()
        .primaryAsset(primaryAsset, (builder) => builder.exif())
        .asset(asset, (builder) => builder.exif())
        .build();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([primaryAsset.id, asset.id]));
      mocks.stack.getForUserEdit.mockResolvedValue([]);
      mocks.stack.create.mockResolvedValue(getForStack(stack));

      await sut.create(auth, { assetIds: [primaryAsset.id, asset.id] });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.stacks()] });
    });
  });

  describe('get', () => {
    it('should require stack.read permissions', async () => {
      await expect(sut.get(authStub.admin, 'stack-id')).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.access.stack.checkOwnerAccess).toHaveBeenCalled();
      expect(mocks.stack.getById).not.toHaveBeenCalled();
    });

    it('should fail if stack could not be found', async () => {
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set(['stack-id']));
      mocks.stack.getById.mockResolvedValue(void 0);

      await expect(sut.get(authStub.admin, 'stack-id')).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.access.stack.checkOwnerAccess).toHaveBeenCalled();
      expect(mocks.stack.getById).toHaveBeenCalledWith('stack-id', { privateMode: false, userId: expect.any(String) });
    });

    it('should get stack', async () => {
      const auth = AuthFactory.create();
      const [primaryAsset, asset] = [AssetFactory.from().exif().build(), AssetFactory.from().exif().build()];
      const stack = StackFactory.from()
        .primaryAsset(primaryAsset, (builder) => builder.exif())
        .asset(asset, (builder) => builder.exif())
        .build();

      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set([stack.id]));
      mocks.stack.getById.mockResolvedValue(getForStack(stack));

      await expect(sut.get(auth, stack.id)).resolves.toEqual({
        id: stack.id,
        primaryAssetId: primaryAsset.id,
        assets: [expect.objectContaining({ id: primaryAsset.id }), expect.objectContaining({ id: asset.id })],
        source: StackSource.Manual,
      });
    });

    it('should return the source of an automatic stack', async () => {
      const auth = AuthFactory.create();
      const stack = StackFactory.from({ source: StackSource.Auto })
        .primaryAsset({}, (builder) => builder.exif())
        .asset({}, (builder) => builder.exif())
        .build();

      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set([stack.id]));
      mocks.stack.getById.mockResolvedValue(getForStack(stack));

      await expect(sut.get(auth, stack.id)).resolves.toMatchObject({ id: stack.id, source: StackSource.Auto });
      expect(mocks.access.stack.checkOwnerAccess).toHaveBeenCalled();
      expect(mocks.stack.getById).toHaveBeenCalledWith(stack.id, { privateMode: false, userId: expect.any(String) });
    });
  });

  describe('update', () => {
    it('should require stack.update permissions', async () => {
      await expect(sut.update(AuthFactory.create(), 'stack-id', {})).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.stack.getById).not.toHaveBeenCalled();
      expect(mocks.stack.update).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should fail if stack could not be found', async () => {
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set(['stack-id']));
      mocks.stack.getById.mockResolvedValue(void 0);

      await expect(sut.update(AuthFactory.create(), 'stack-id', {})).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.stack.getById).toHaveBeenCalledWith('stack-id', { privateMode: false, userId: expect.any(String) });
      expect(mocks.stack.update).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should fail if the provided primary asset id is not in the stack', async () => {
      const auth = AuthFactory.create();
      const stack = StackFactory.from()
        .primaryAsset({}, (builder) => builder.exif())
        .asset({}, (builder) => builder.exif())
        .build();

      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set([stack.id]));
      mocks.stack.getById.mockResolvedValue(getForStack(stack));

      await expect(sut.update(auth, stack.id, { primaryAssetId: 'unknown-asset' })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.stack.getById).toHaveBeenCalledWith(stack.id, { privateMode: false, userId: expect.any(String) });
      expect(mocks.stack.update).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should update stack', async () => {
      const auth = AuthFactory.create();
      const [primaryAsset, asset] = [AssetFactory.from().exif().build(), AssetFactory.from().exif().build()];
      const stack = StackFactory.from()
        .primaryAsset(primaryAsset, (builder) => builder.exif())
        .asset(asset, (builder) => builder.exif())
        .build();

      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set([stack.id]));
      mocks.stack.getById.mockResolvedValue(getForStack(stack));
      mocks.stack.update.mockResolvedValue(getForStack(stack));

      await sut.update(auth, stack.id, { primaryAssetId: asset.id });

      expect(mocks.stack.getById).toHaveBeenCalledWith(stack.id, { privateMode: false, userId: expect.any(String) });
      expect(mocks.stack.update).toHaveBeenCalledWith(
        stack.id,
        {
          id: stack.id,
          primaryAssetId: asset.id,
        },
        { privateMode: false, userId: expect.any(String) },
      );
      expect(mocks.event.emit).toHaveBeenCalledWith('StackUpdate', {
        stackId: stack.id,
        userId: auth.user.id,
      });
      expect(mocks.event.emit).toHaveBeenCalledWith('StackUserEdit', {
        userId: auth.user.id,
        stackId: stack.id,
        source: StackSource.Manual,
        action: StackUserEditAction.UpdatePrimary,
        assetIds: [asset.id],
      });
    });

    it('should not report a user edit when the primary asset stays the same', async () => {
      const auth = AuthFactory.create();
      const [primaryAsset, asset] = [AssetFactory.from().exif().build(), AssetFactory.from().exif().build()];
      const stack = StackFactory.from({ source: StackSource.Auto })
        .primaryAsset(primaryAsset, (builder) => builder.exif())
        .asset(asset, (builder) => builder.exif())
        .build();

      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set([stack.id]));
      mocks.stack.getById.mockResolvedValue(getForStack(stack));
      mocks.stack.update.mockResolvedValue(getForStack(stack));

      await sut.update(auth, stack.id, { primaryAssetId: primaryAsset.id });

      expect(mocks.event.emit).not.toHaveBeenCalledWith('StackUserEdit', expect.anything());
    });

    it('should tell the owner about the updated stack', async () => {
      const auth = AuthFactory.create();
      const [primaryAsset, asset] = [AssetFactory.from().exif().build(), AssetFactory.from().exif().build()];
      const stack = StackFactory.from()
        .primaryAsset(primaryAsset, (builder) => builder.exif())
        .asset(asset, (builder) => builder.exif())
        .build();
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set([stack.id]));
      mocks.stack.getById.mockResolvedValue(getForStack(stack));
      mocks.stack.update.mockResolvedValue(getForStack(stack));

      await sut.update(auth, stack.id, { primaryAssetId: asset.id });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.stack(stack)] });
    });
  });

  describe('delete', () => {
    it('should require stack.delete permissions', async () => {
      await expect(sut.delete(AuthFactory.create(), 'stack-id')).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.stack.delete).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should delete stack', async () => {
      const auth = AuthFactory.create();

      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set(['stack-id']));
      mocks.stack.getForUserEdit.mockResolvedValue([
        {
          id: 'stack-id',
          primaryAssetId: 'asset-1',
          source: StackSource.Auto,
          assets: [{ id: 'asset-1' }, { id: 'asset-2' }],
        },
      ]);
      mocks.stack.delete.mockResolvedValue();

      await sut.delete(auth, 'stack-id');

      expect(mocks.stack.getForUserEdit).toHaveBeenCalledWith({ stackIds: ['stack-id'] });
      expect(mocks.stack.delete).toHaveBeenCalledWith('stack-id');
      expect(mocks.event.emit).toHaveBeenCalledWith('StackDelete', {
        stackId: 'stack-id',
        userId: auth.user.id,
      });
      expect(mocks.event.emit).toHaveBeenCalledWith('StackUserEdit', {
        userId: auth.user.id,
        stackId: 'stack-id',
        source: StackSource.Auto,
        action: StackUserEditAction.Delete,
        assetIds: ['asset-1', 'asset-2'],
      });
    });

    it('should tell the owner about the deleted stack', async () => {
      const auth = AuthFactory.create();
      const stackId = newUuid();
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set([stackId]));
      mocks.stack.getForUserEdit.mockResolvedValue([]);
      mocks.stack.delete.mockResolvedValue();

      await sut.delete(auth, stackId);
      expectResourceEvents(mocks, { userIds: [auth.user.id], deleted: [Resource.stack({ id: stackId })] });
    });
  });

  describe('deleteAll', () => {
    it('should require stack.delete permissions', async () => {
      await expect(sut.deleteAll(authStub.admin, { ids: ['stack-id'] })).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.stack.deleteAll).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should delete all stacks', async () => {
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set(['stack-id']));
      mocks.stack.getForUserEdit.mockResolvedValue([
        { id: 'stack-id', primaryAssetId: 'asset-1', source: StackSource.Manual, assets: [{ id: 'asset-1' }] },
      ]);
      mocks.stack.deleteAll.mockResolvedValue();

      await sut.deleteAll(authStub.admin, { ids: ['stack-id'] });

      expect(mocks.stack.deleteAll).toHaveBeenCalledWith(['stack-id']);
      expect(mocks.event.emit).toHaveBeenCalledWith('StackUserEdit', {
        userId: authStub.admin.user.id,
        stackId: 'stack-id',
        source: StackSource.Manual,
        action: StackUserEditAction.Delete,
        assetIds: ['asset-1'],
      });
      expect(mocks.event.emit).toHaveBeenCalledWith('StackDeleteAll', {
        stackIds: ['stack-id'],
        userId: authStub.admin.user.id,
      });
    });

    it('should tell the owner once about all deleted stacks', async () => {
      const auth = AuthFactory.create();
      const stackIds = [newUuid(), newUuid()];
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set(stackIds));
      mocks.stack.getForUserEdit.mockResolvedValue([]);
      mocks.stack.deleteAll.mockResolvedValue();

      await sut.deleteAll(auth, { ids: stackIds });

      expectResourceEvents(mocks, { userIds: [auth.user.id], deleted: stackIds.map((id) => Resource.stack({ id })) });
    });
  });

  describe('removeAsset', () => {
    it('should require stack.update permissions', async () => {
      await expect(sut.removeAsset(authStub.admin, { id: 'stack-id', assetId: 'asset-id' })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.stack.getForAssetRemoval).not.toHaveBeenCalled();
      expect(mocks.asset.update).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should fail if the asset is not in the stack', async () => {
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set(['stack-id']));
      mocks.stack.getForAssetRemoval.mockResolvedValue({ id: null, primaryAssetId: null, source: null });

      await expect(sut.removeAsset(authStub.admin, { id: 'stack-id', assetId: newUuid() })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.asset.update).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should fail if the assetId is the primaryAssetId', async () => {
      const asset = AssetFactory.create();
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set(['stack-id']));
      mocks.stack.getForAssetRemoval.mockResolvedValue({
        id: 'stack-id',
        primaryAssetId: asset.id,
        source: StackSource.Manual,
      });

      await expect(sut.removeAsset(authStub.admin, { id: 'stack-id', assetId: asset.id })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.asset.update).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it("should update the asset to nullify it's stack-id", async () => {
      const [primaryAsset, asset] = [AssetFactory.create(), AssetFactory.create()];
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set(['stack-id']));
      mocks.stack.getForAssetRemoval.mockResolvedValue({
        id: 'stack-id',
        primaryAssetId: primaryAsset.id,
        source: StackSource.Auto,
      });

      await sut.removeAsset(authStub.admin, { id: 'stack-id', assetId: asset.id });

      expect(mocks.asset.update).toHaveBeenCalledWith({ id: asset.id, stackId: null });
      expect(mocks.event.emit).toHaveBeenCalledWith('StackUpdate', {
        stackId: 'stack-id',
        userId: authStub.admin.user.id,
      });
      expect(mocks.event.emit).toHaveBeenCalledWith('StackUserEdit', {
        userId: authStub.admin.user.id,
        stackId: 'stack-id',
        source: StackSource.Auto,
        action: StackUserEditAction.RemoveAssets,
        assetIds: [asset.id],
      });
    });

    it('should tell the owner about the changed stack', async () => {
      const auth = AuthFactory.create();
      const [primaryAsset, asset] = [AssetFactory.create(), AssetFactory.create()];
      const stackId = newUuid();
      mocks.access.stack.checkOwnerAccess.mockResolvedValue(new Set([stackId]));
      mocks.stack.getForAssetRemoval.mockResolvedValue({
        id: stackId,
        primaryAssetId: primaryAsset.id,
        source: StackSource.Manual,
      });

      await sut.removeAsset(auth, { id: stackId, assetId: asset.id });

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.stack({ id: stackId })] });
    });
  });
});
