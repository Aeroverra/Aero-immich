import { BadRequestException, Injectable } from '@nestjs/common';
import { BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { StackCreateDto, StackResponseDto, StackSearchDto, StackUpdateDto, mapStack } from 'src/dtos/stack.dto.js';
import { Permission } from 'src/enum.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import { toPrivateScope } from 'src/utils/access.js';
import { findOrFail } from 'src/utils/misc.js';
import { UUIDAssetIDParamDto } from 'src/validation.js';

@Injectable()
export class StackService extends BaseService {
  async search(auth: AuthDto, dto: StackSearchDto): Promise<StackResponseDto[]> {
    const stacks = await this.stackRepository.search(
      {
        ownerId: auth.user.id,
        primaryAssetId: dto.primaryAssetId,
      },
      toPrivateScope(auth),
    );

    return (
      stacks
        // a stack whose primary asset is hidden by private mode is hidden as a whole
        .filter((stack) => stack.assets.some(({ id }) => id === stack.primaryAssetId))
        .map((stack) => mapStack(stack, { auth }))
    );
  }

  async create(auth: AuthDto, dto: StackCreateDto): Promise<StackResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: dto.assetIds });

    const stack = await this.stackRepository.create({ ownerId: auth.user.id }, dto.assetIds, toPrivateScope(auth));

    // a stack is never half private: one private member makes every member private
    if (stack.assets.some(({ isPrivate }) => isPrivate)) {
      const assetIds = stack.assets.filter(({ isPrivate }) => !isPrivate).map(({ id }) => id);
      if (assetIds.length > 0) {
        await this.assetRepository.updateAll(assetIds, { isPrivate: true });
        await this.eventRepository.emit('AssetPrivateUpdateAll', { assetIds, userId: auth.user.id });
      }
      for (const asset of stack.assets) {
        asset.isPrivate = true;
      }
    }
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.stacks()] });

    await this.eventRepository.emit('StackCreate', { stackId: stack.id, userId: auth.user.id });

    return mapStack(stack, { auth });
  }

  async get(auth: AuthDto, id: string): Promise<StackResponseDto> {
    await this.requireAccess({ auth, permission: Permission.StackRead, ids: [id] });
    const stack = await this.findOrFail(id, auth);
    return mapStack(stack, { auth });
  }

  async update(auth: AuthDto, id: string, dto: StackUpdateDto): Promise<StackResponseDto> {
    await this.requireAccess({ auth, permission: Permission.StackUpdate, ids: [id] });
    const stack = await this.findOrFail(id, auth);
    if (dto.primaryAssetId && stack.assets.every(({ id }) => id !== dto.primaryAssetId)) {
      throw new BadRequestException('Primary asset must be in the stack');
    }

    const updatedStack = await this.stackRepository.update(
      id,
      { id, primaryAssetId: dto.primaryAssetId },
      toPrivateScope(auth),
    );
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.stack({ id })] });

    await this.eventRepository.emit('StackUpdate', { stackId: id, userId: auth.user.id });

    return mapStack(updatedStack, { auth });
  }

  async delete(auth: AuthDto, id: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.StackDelete, ids: [id] });
    await this.stackRepository.delete(id);
    this.resourceRepository.send({ userIds: [auth.user.id], deleted: [Resource.stack({ id })] });
    await this.eventRepository.emit('StackDelete', { stackId: id, userId: auth.user.id });
  }

  async deleteAll(auth: AuthDto, dto: BulkIdsDto): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.StackDelete, ids: dto.ids });
    await this.stackRepository.deleteAll(dto.ids);
    this.resourceRepository.send({ userIds: [auth.user.id], deleted: dto.ids.map((id) => Resource.stack({ id })) });
    await this.eventRepository.emit('StackDeleteAll', { stackIds: dto.ids, userId: auth.user.id });
  }

  async removeAsset(auth: AuthDto, dto: UUIDAssetIDParamDto): Promise<void> {
    const { id: stackId, assetId } = dto;
    await this.requireAccess({ auth, permission: Permission.StackUpdate, ids: [stackId] });

    const stack = await this.stackRepository.getForAssetRemoval(assetId);

    if (!stack?.id || stack.id !== stackId) {
      throw new BadRequestException('Asset not in stack');
    }

    if (stack.primaryAssetId === assetId) {
      throw new BadRequestException("Cannot remove stack's primary asset");
    }

    await this.assetRepository.update({ id: assetId, stackId: null });
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.stack({ id: stackId })] });
    await this.eventRepository.emit('StackUpdate', { stackId, userId: auth.user.id });
  }

  private findOrFail(id: string, auth: AuthDto) {
    return findOrFail(() => this.stackRepository.getById(id, toPrivateScope(auth)), 'Asset stack');
  }
}
