import { BadRequestException, Injectable } from '@nestjs/common';
import { Insertable } from 'kysely';
import { OnJob } from 'src/decorators.js';
import { BulkIdResponseDto, BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  TagBulkAssetsDto,
  TagBulkAssetsResponseDto,
  TagCreateDto,
  TagResponseDto,
  TagUpdateDto,
  TagUpsertDto,
  TagsForAssetsResponseDto,
  mapTag,
} from 'src/dtos/tag.dto.js';
import { JobName, JobStatus, Permission, QueueName } from 'src/enum.js';
import { Resource } from 'src/resource-paths.js';
import { TagAssetTable } from 'src/schema/tables/tag-asset.table.js';
import { BaseService } from 'src/services/base.service.js';
import { isPrivateMode } from 'src/utils/access.js';
import { addAssets, removeAssets } from 'src/utils/asset.util.js';
import { findOrFail } from 'src/utils/misc.js';
import { upsertTags } from 'src/utils/tag.js';

@Injectable()
export class TagService extends BaseService {
  async getAll(auth: AuthDto) {
    const tags = await this.tagRepository.getAll(auth.user.id, { withHidden: isPrivateMode(auth) });
    return tags.map((tag) => mapTag(tag));
  }

  async get(auth: AuthDto, id: string): Promise<TagResponseDto> {
    await this.requireAccess({ auth, permission: Permission.TagRead, ids: [id] });
    const tag = await this.findOrFail(id);
    return mapTag(tag);
  }

  async getAllForAssets(auth: AuthDto, assetIds: string[]): Promise<TagsForAssetsResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: assetIds });
    return this.tagRepository.getIdsForAssets(assetIds, { withHidden: isPrivateMode(auth) });
  }

  async create(auth: AuthDto, dto: TagCreateDto) {
    let parent;
    if (dto.parentId) {
      await this.requireAccess({ auth, permission: Permission.TagRead, ids: [dto.parentId] });
      parent = await this.tagRepository.get(dto.parentId);
      if (!parent) {
        throw new BadRequestException('Tag not found');
      }
    }

    const userId = auth.user.id;
    const value = parent ? `${parent.value}/${dto.name}` : dto.name;
    const duplicate = await this.tagRepository.getByValue(userId, value);
    if (duplicate) {
      throw new BadRequestException(`A tag with that name already exists`);
    }

    const { color, isHidden } = dto;
    const tag = await this.tagRepository.create({ userId, value, color, parentId: parent?.id, isHidden });
    this.resourceRepository.send({ userIds: [userId], changed: [Resource.tags()] });

    return mapTag(tag);
  }

  async update(auth: AuthDto, id: string, dto: TagUpdateDto): Promise<TagResponseDto> {
    await this.requireAccess({ auth, permission: Permission.TagUpdate, ids: [id] });

    const { name, color, isHidden, parentId } = dto;
    const existing = await this.findOrFail(id);

    const parts = existing.value.split('/');
    const leaf = name || parts.at(-1)!;
    const moved = parentId !== undefined && parentId !== existing.parentId;
    const parentValue = moved ? await this.getNewParentValue(auth, id, parentId) : parts.slice(0, -1).join('/');
    const value = parentValue ? `${parentValue}/${leaf}` : leaf;

    if (value !== existing.value) {
      const duplicate = await this.tagRepository.getByValue(auth.user.id, value);
      if (duplicate) {
        throw new BadRequestException('A tag with that name already exists');
      }
    }

    const assetIds = value === existing.value ? [] : await this.tagRepository.getAssetIdsByTagId(id);
    const tag = await this.tagRepository.update(
      id,
      {
        value,
        color,
        isHidden: moved ? await this.keepHidden(id, parentId, existing.isHidden, isHidden) : isHidden,
        ...(moved && { parentId }),
      },
      assetIds,
    );
    await this.writeSidecars(assetIds);
    if (moved && assetIds.length > 0) {
      // a rule on a parent tag covers its children, so the moved assets can enter or leave views: they sync again for
      // clients that only receive the default view
      await this.customViewRepository.touchAssets(assetIds);
    }
    // a move changes the tree (both parents and every path below the tag)
    this.resourceRepository.send({
      userIds: [auth.user.id],
      changed: [moved ? Resource.tags() : Resource.tag({ id })],
    });

    return mapTag(tag);
  }

  /** The path of the tag a tag moves under, which must not be the tag itself or one of its children */
  private async getNewParentValue(auth: AuthDto, id: string, parentId: string | null) {
    if (!parentId) {
      return '';
    }

    await this.requireAccess({ auth, permission: Permission.TagRead, ids: [parentId] });
    if (await this.tagRepository.isInSubtree(id, parentId)) {
      throw new BadRequestException('A tag cannot move under itself or one of its children');
    }

    const parent = await this.findOrFail(parentId);
    return parent.value;
  }

  /**
  The isHidden flag of a moved tag. A tag hidden through a hidden parent stays hidden when it moves out from under
  it (it becomes hidden itself, so its children stay hidden too), unless the same update unhides it.
  */
  private async keepHidden(id: string, parentId: string | null, wasHiddenItself: boolean, isHidden?: boolean) {
    if (isHidden !== undefined || wasHiddenItself) {
      return isHidden;
    }

    const wasHidden = await this.tagRepository.isHidden(id);
    const parentHidden = parentId ? await this.tagRepository.isHidden(parentId) : false;
    return wasHidden && !parentHidden ? true : undefined;
  }

  async upsert(auth: AuthDto, dto: TagUpsertDto) {
    const tags = await upsertTags(this.tagRepository, { userId: auth.user.id, tags: dto.tags });
    if (tags.length > 0) {
      this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.tags()] });
    }

    return tags.map((tag) => mapTag(tag));
  }

  async remove(auth: AuthDto, id: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.TagDelete, ids: [id] });

    const assetIds = await this.tagRepository.getAssetIdsByTagId(id);
    await this.tagRepository.delete(id, assetIds);
    await this.writeSidecars(assetIds);
    this.resourceRepository.send({ userIds: [auth.user.id], deleted: [Resource.tag({ id })] });
  }

  async bulkTagAssets(auth: AuthDto, dto: TagBulkAssetsDto): Promise<TagBulkAssetsResponseDto> {
    const [tagIds, assetIds] = await Promise.all([
      this.checkAccess({ auth, permission: Permission.TagAsset, ids: dto.tagIds }),
      this.checkAccess({ auth, permission: Permission.AssetUpdate, ids: dto.assetIds }),
    ]);

    const results = await this.tagRepository.upsertAssetIds(toTagAssets(tagIds, assetIds));
    const changedAssetIds = new Set(results.map((item) => item.assetId));
    for (const assetId of changedAssetIds) {
      await this.eventRepository.emit('AssetTag', { assetId, userId: auth.user.id });
    }

    if (changedAssetIds.size > 0) {
      this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.tags()] });
    }

    return { count: changedAssetIds.size };
  }

  async bulkUntagAssets(auth: AuthDto, dto: TagBulkAssetsDto): Promise<TagBulkAssetsResponseDto> {
    const [tagIds, assetIds] = await Promise.all([
      this.checkAccess({ auth, permission: Permission.TagAsset, ids: dto.tagIds }),
      this.checkAccess({ auth, permission: Permission.AssetUpdate, ids: dto.assetIds }),
    ]);

    const results = await this.tagRepository.deleteAssetIds([...tagIds], [...assetIds]);
    const changedAssetIds = new Set(results.map((item) => item.assetId));
    for (const assetId of changedAssetIds) {
      await this.eventRepository.emit('AssetUntag', { assetId });
    }

    if (changedAssetIds.size > 0) {
      this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.tags()] });
    }

    return { count: changedAssetIds.size };
  }

  async addAssets(auth: AuthDto, id: string, dto: BulkIdsDto): Promise<BulkIdResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.TagAsset, ids: [id] });

    const results = await addAssets(
      auth,
      { access: this.accessRepository, bulk: this.tagRepository },
      { parentId: id, assetIds: dto.ids, permission: Permission.AssetUpdate },
    );

    for (const { id: assetId, success } of results) {
      if (!success) {
        continue;
      }

      await this.eventRepository.emit('AssetTag', { assetId, userId: auth.user.id });
    }

    if (results.some(({ success }) => success)) {
      this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.tag({ id })] });
    }

    return results;
  }

  async removeAssets(auth: AuthDto, id: string, dto: BulkIdsDto): Promise<BulkIdResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.TagAsset, ids: [id] });

    const results = await removeAssets(
      auth,
      { access: this.accessRepository, bulk: this.tagRepository },
      { parentId: id, assetIds: dto.ids, canAlwaysRemove: Permission.TagDelete },
    );

    for (const { id: assetId, success } of results) {
      if (!success) {
        continue;
      }

      await this.eventRepository.emit('AssetUntag', { assetId });
    }

    if (results.some(({ success }) => success)) {
      this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.tag({ id })] });
    }

    return results;
  }

  @OnJob({ name: JobName.TagCleanup, queue: QueueName.BackgroundTask })
  async handleTagCleanup() {
    await this.tagRepository.deleteEmptyTags();
    return JobStatus.Success;
  }

  private findOrFail(id: string) {
    return findOrFail(() => this.tagRepository.get(id), 'Tag');
  }

  private async writeSidecars(assetIds: string[]) {
    if (assetIds.length === 0) {
      return;
    }

    await this.jobRepository.queueAll(assetIds.map((id) => ({ name: JobName.SidecarWrite, data: { id } })));
  }
}

const toTagAssets = (tagIds: Set<string>, assetIds: Set<string>): Insertable<TagAssetTable>[] =>
  [...tagIds].flatMap((tagId) => [...assetIds].map((assetId) => ({ tagId, assetId })));
