import { BadRequestException, Injectable } from '@nestjs/common';
import { isUndefined, omitBy } from 'lodash-es';
import { DateTime, Duration } from 'luxon';
import { ASSET_VISIBILITY_DEPENDENT_PATHS } from 'src/constants.js';
import type { AssetFile } from 'src/database.js';
import { OnJob } from 'src/decorators.js';
import { AssetResponseDto, SanitizedAssetResponseDto, mapAsset } from 'src/dtos/asset-response.dto.js';
import {
  AssetBulkDeleteDto,
  AssetBulkUpdateDto,
  AssetCopyDto,
  AssetJobName,
  AssetJobsDto,
  AssetMetadataBulkDeleteDto,
  AssetMetadataBulkResponseDto,
  AssetMetadataBulkUpsertDto,
  AssetMetadataResponseDto,
  AssetMetadataUpsertDto,
  AssetStatsDto,
  UpdateAssetDto,
  mapStats,
} from 'src/dtos/asset.dto.js';
import { isMetadataHidden, type AuthDto } from 'src/dtos/auth.dto.js';
import {
  AssetEditAction,
  AssetEditsCreateDto,
  AssetEditsResponseDto,
  type AssetEditActionItem,
} from 'src/dtos/editing.dto.js';
import { AssetOcrResponseDto } from 'src/dtos/ocr.dto.js';
import { AssetTranscriptResponseDto } from 'src/dtos/transcript.dto.js';
import {
  AssetFileType,
  AssetStatus,
  AssetType,
  AssetVisibility,
  JobName,
  JobStatus,
  Permission,
  QueueName,
  StackUserEditAction,
} from 'src/enum.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import type { JobItem, JobOf } from 'src/types.js';
import { requireElevatedPermission, requirePrivateMode, toPrivateScope } from 'src/utils/access.js';
import {
  getAssetFiles,
  getDimensions,
  isPanorama,
  onAfterUnlink,
  onBeforeLink,
  onBeforeUnlink,
} from 'src/utils/asset.util.js';
import {
  GOOGLE_PHOTOS_METADATA_KEY,
  getGoogleUploadedAt,
  updateLockedColumns,
  type PrivateScope,
} from 'src/utils/database.js';
import { extractTimeZone } from 'src/utils/date.js';
import { batched, findOrFail, isVideoTranscriptionEnabled } from 'src/utils/misc.js';
import { transformOcrBoundingBox } from 'src/utils/transform.js';

@Injectable()
export class AssetService extends BaseService {
  async getStatistics(auth: AuthDto, dto: AssetStatsDto) {
    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    if (dto.isPrivate) {
      requirePrivateMode(auth);
    }

    const stats = await this.assetRepository.getStatistics(auth.user.id, dto, toPrivateScope(auth));
    return mapStats(stats);
  }

  async get(auth: AuthDto, id: string): Promise<AssetResponseDto | SanitizedAssetResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    return this.getResponse(auth, id, toPrivateScope(auth));
  }

  private async getResponse(
    auth: AuthDto,
    id: string,
    scope: PrivateScope,
  ): Promise<AssetResponseDto | SanitizedAssetResponseDto> {
    const asset = await this.assetRepository.getById(
      id,
      {
        exifInfo: true,
        owner: true,
        faces: { person: true, viewingUserId: auth.user.id },
        stack: { assets: true },
        edits: true,
        tags: true,
        files: true,
      },
      scope,
    );

    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    const data = mapAsset(asset, { withStack: true, auth });
    // a shared link without metadata gets the sanitized asset, which has no upload date
    if (!isMetadataHidden(auth)) {
      const google = await this.assetRepository.getMetadataByKey(id, GOOGLE_PHOTOS_METADATA_KEY);
      data.uploadedAt = getGoogleUploadedAt(google?.value)?.toISOString() ?? data.createdAt;
    }

    return data;
  }

  async update(auth: AuthDto, id: string, dto: UpdateAssetDto): Promise<AssetResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [id] });

    const { description, dateTimeOriginal, latitude, longitude, rating, ...rest } = dto;
    const repos = { asset: this.assetRepository, event: this.eventRepository };
    const stackMemberIds =
      rest.isPrivate === undefined ? [] : await this.getStackMembersToFlag(auth, [id], rest.isPrivate);

    let previousMotion: { id: string } | null = null;
    if (rest.livePhotoVideoId) {
      await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [rest.livePhotoVideoId] });
      await onBeforeLink(repos, { userId: auth.user.id, livePhotoVideoId: rest.livePhotoVideoId });
    } else if (rest.livePhotoVideoId === null) {
      const asset = await this.findOrFail(id);
      if (asset.livePhotoVideoId) {
        previousMotion = await onBeforeUnlink(repos, { livePhotoVideoId: asset.livePhotoVideoId });
      }
    }

    const wroteMetadata = await this.updateExif({ id, description, dateTimeOriginal, latitude, longitude, rating });

    const asset = await this.assetRepository.update({ id, ...rest });

    if (rest.isPrivate !== undefined) {
      await this.assetRepository.updateAll(stackMemberIds, { isPrivate: rest.isPrivate });
      // clients that did not opt in to private assets never received the related rows; bump them so they sync when the asset comes back
      await this.assetRepository.touchPrivateRelations([id, ...stackMemberIds]);
      await this.eventRepository.emit('AssetPrivateUpdateAll', {
        assetIds: [id, ...stackMemberIds],
        userId: auth.user.id,
      });
    }

    if (previousMotion && asset) {
      await onAfterUnlink(repos, {
        userId: auth.user.id,
        livePhotoVideoId: previousMotion.id,
        visibility: asset.visibility,
      });
    }

    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    if (Object.values(dto).some((value) => value !== undefined)) {
      const { isFavorite, isPrivate, visibility, livePhotoVideoId } = rest;
      // the private flag hides assets like a visibility change does
      const changesVisibility = visibility !== undefined || livePhotoVideoId !== undefined || isPrivate !== undefined;
      this.resourceRepository.send({
        userIds: [auth.user.id],
        changed: [
          Resource.asset({ id }),
          ...stackMemberIds.map((id) => Resource.asset({ id })),
          (isFavorite !== undefined || changesVisibility) && Resource.assetStatistics(),
          ...(changesVisibility ? ASSET_VISIBILITY_DEPENDENT_PATHS : []),
          (isFavorite !== undefined || latitude !== undefined || longitude !== undefined) && Resource.mapMarkers(),
        ],
      });
    }

    if (!wroteMetadata) {
      this.websocketRepository.clientSend('on_asset_update', auth.user.id, mapAsset(asset, { auth }));
    }

    // marking the asset private hides it from a session without private mode, but the
    // update itself was allowed, so the caller still gets the updated asset back once
    const scope = rest.isPrivate ? { privateMode: true, userId: auth.user.id } : toPrivateScope(auth);
    return this.getResponse(auth, id, scope) as Promise<AssetResponseDto>;
  }

  async updateAll(auth: AuthDto, dto: AssetBulkUpdateDto): Promise<void> {
    const {
      ids,
      isFavorite,
      isPrivate,
      visibility,
      dateTimeOriginal,
      latitude,
      longitude,
      rating,
      description,
      duplicateId,
      dateTimeRelative,
      timeZone,
    } = dto;

    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids });
    const stackMemberIds = isPrivate === undefined ? [] : await this.getStackMembersToFlag(auth, ids, isPrivate);

    const assetDto = omitBy({ isFavorite, isPrivate, visibility, duplicateId }, isUndefined);
    const exifDto = omitBy(
      {
        latitude,
        longitude,
        rating,
        description,
        dateTimeOriginal,
      },
      isUndefined,
    );

    let shouldWriteSidecar = false;
    if (Object.keys(exifDto).length > 0) {
      await this.assetRepository.updateAllExif(ids, exifDto);
      shouldWriteSidecar = true;
    }

    const extractedTimeZone = extractTimeZone(dateTimeOriginal);

    if (
      (dateTimeRelative !== undefined && dateTimeRelative !== 0) ||
      timeZone !== undefined ||
      extractedTimeZone?.type === 'fixed'
    ) {
      await this.assetRepository.updateDateTimeOriginal(ids, dateTimeRelative, timeZone ?? extractedTimeZone?.name);
      shouldWriteSidecar = true;
    }

    if (Object.keys(assetDto).length > 0) {
      await this.assetRepository.updateAll(ids, assetDto);
    }

    if (isPrivate !== undefined) {
      await this.assetRepository.updateAll(stackMemberIds, { isPrivate });
      // clients that did not opt in to private assets never received the related rows; bump them so they sync when the asset comes back
      await this.assetRepository.touchPrivateRelations([...ids, ...stackMemberIds]);
      await this.eventRepository.emit('AssetPrivateUpdateAll', {
        assetIds: [...ids, ...stackMemberIds],
        userId: auth.user.id,
      });
    }

    if (visibility === AssetVisibility.Locked) {
      await this.albumRepository.removeAssetsFromAll(ids);
    }

    if (shouldWriteSidecar || Object.keys(assetDto).length > 0) {
      this.resourceRepository.send({
        userIds: [auth.user.id],
        changed: [
          Resource.assets(),
          // the private flag hides assets like a visibility change does
          ...(visibility === undefined && isPrivate === undefined ? [] : ASSET_VISIBILITY_DEPENDENT_PATHS),
          (isFavorite !== undefined || latitude !== undefined || longitude !== undefined) && Resource.mapMarkers(),
          duplicateId !== undefined && Resource.duplicates(),
        ],
      });
    }

    if (shouldWriteSidecar) {
      await this.jobRepository.queueAll(ids.map((id) => ({ name: JobName.SidecarWrite, data: { id } })));
    } else {
      const assets = await this.assetRepository.getByIds([...ids, ...stackMemberIds]);
      for (const asset of assets) {
        this.websocketRepository.clientSend('on_asset_update', auth.user.id, mapAsset(asset, { auth }));
      }
    }
  }

  /**
  A stack is never half private: the private flag applies to every member of every stack the
  targeted assets belong to. Returns the members that still need the flag, access-checked.
  */
  private async getStackMembersToFlag(auth: AuthDto, ids: string[], isPrivate: boolean) {
    const members = await this.assetRepository.getStackMembers(auth.user.id, ids);
    const memberIds = members
      .filter((member) => member.isPrivate !== isPrivate && !ids.includes(member.id))
      .map(({ id }) => id);
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: memberIds });
    return memberIds;
  }

  async copy(
    auth: AuthDto,
    {
      sourceId,
      targetId,
      albums = true,
      sidecar = true,
      sharedLinks = true,
      stack = true,
      favorite = true,
    }: AssetCopyDto,
  ) {
    await this.requireAccess({ auth, permission: Permission.AssetCopy, ids: [sourceId, targetId] });
    const sourceAsset = await this.assetRepository.getForCopy(sourceId);
    const targetAsset = await this.assetRepository.getForCopy(targetId);

    if (!sourceAsset || !targetAsset) {
      throw new BadRequestException('Both assets must exist');
    }

    if (sourceId === targetId) {
      throw new BadRequestException('Source and target id must be distinct');
    }

    if (albums) {
      await this.albumRepository.copyAlbums({ sourceAssetId: sourceId, targetAssetId: targetId });
    }

    if (sharedLinks) {
      await this.sharedLinkAssetRepository.copySharedLinks({ sourceAssetId: sourceId, targetAssetId: targetId });
    }

    if (stack) {
      await this.copyStack(auth, { sourceAsset, targetAsset });
    }

    if (favorite) {
      // getForCopy does not carry isPrivate, so read it from the full row
      const [source] = (await this.assetRepository.getByIds([sourceId])) ?? [];
      await this.assetRepository.update({
        id: targetId,
        isFavorite: sourceAsset.isFavorite,
        isPrivate: source?.isPrivate,
      });
    }

    if (sidecar) {
      await this.copySidecar({ sourceAsset, targetAsset });
    }

    this.resourceRepository.send({
      userIds: [auth.user.id],
      changed: [
        Resource.asset({ id: targetId }),
        albums && Resource.albums(),
        sharedLinks && Resource.sharedLinks(),
        stack && !!sourceAsset.stackId && Resource.stacks(),
        favorite && Resource.assetStatistics(),
      ],
    });
  }

  private async copyStack(
    auth: AuthDto,
    {
      sourceAsset,
      targetAsset,
    }: {
      sourceAsset: { id: string; stackId: string | null };
      targetAsset: { id: string; stackId: string | null };
    },
  ) {
    if (!sourceAsset.stackId) {
      return;
    }

    if (targetAsset.stackId) {
      const stacks = await this.stackRepository.getForUserEdit({ stackIds: [sourceAsset.stackId] });
      await this.stackRepository.merge({ sourceId: sourceAsset.stackId, targetId: targetAsset.stackId });
      await this.stackRepository.delete(sourceAsset.stackId);
      for (const stack of stacks) {
        await this.eventRepository.emit('StackUserEdit', {
          userId: auth.user.id,
          stackId: stack.id,
          source: stack.source,
          action: StackUserEditAction.Merge,
          assetIds: stack.assets.map(({ id }) => id),
          targetStackId: targetAsset.stackId,
        });
      }
    } else {
      await this.assetRepository.update({ id: targetAsset.id, stackId: sourceAsset.stackId });
    }
  }

  private async copySidecar({
    sourceAsset,
    targetAsset,
  }: {
    sourceAsset: { files: AssetFile[] };
    targetAsset: { id: string; files: AssetFile[]; originalPath: string };
  }) {
    const { sidecarFile: sourceFile } = getAssetFiles(sourceAsset.files);
    if (!sourceFile?.path) {
      return;
    }

    const { sidecarFile: targetFile } = getAssetFiles(targetAsset.files ?? []);
    if (targetFile?.path) {
      await this.storageRepository.unlink(targetFile.path);
    }

    await this.storageRepository.copyFile(sourceFile.path, `${targetAsset.originalPath}.xmp`);
    await this.assetRepository.upsertFile({
      assetId: targetAsset.id,
      path: `${targetAsset.originalPath}.xmp`,
      type: AssetFileType.Sidecar,
    });
    await this.jobRepository.queue({ name: JobName.AssetExtractMetadata, data: { id: targetAsset.id } });
  }

  @OnJob({ name: JobName.AssetDeleteCheck, queue: QueueName.BackgroundTask })
  async handleAssetDeletionCheck(): Promise<JobStatus> {
    const config = await this.getConfig({ withCache: false });
    const trashedDays = config.trash.enabled ? config.trash.days : 0;
    const trashedBefore = DateTime.now()
      .minus(Duration.fromObject({ days: trashedDays }))
      .toJSDate();

    let count = 0;
    for await (const assets of batched(this.assetJobRepository.streamForDeletedJob(trashedBefore))) {
      await this.jobRepository.queueAll(
        assets.map(({ id }) => ({ name: JobName.AssetDelete, data: { id, deleteOnDisk: true } })),
      );
      count += assets.length;
    }
    if (count > 0) {
      this.logger.log(`Automatically queued ${count} expired trash asset(s) for deletion`);
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetDelete, queue: QueueName.BackgroundTask })
  async handleAssetDeletion(job: JobOf<JobName.AssetDelete>): Promise<JobStatus> {
    const { id, deleteOnDisk: isDeleteOnDiskRequest } = job;

    const asset = await this.assetJobRepository.getForAssetDeletion(id);

    if (!asset) {
      return JobStatus.Failed;
    }

    // isOffline is an alias for excluded library assets
    const deleteOnDisk = isDeleteOnDiskRequest && !asset.isOffline;

    if (asset.stack) {
      // asset.stack.assets only includes timeline visible assets and excludes the primary asset
      const remainingStackAssetIds = asset.stack.assets.map((a) => a.id).filter((assetId) => assetId !== id);

      // the primary survives unless it is the asset being deleted
      let remainingCount = remainingStackAssetIds.length;
      if (asset.stack.primaryAssetId !== id) {
        remainingCount++;
      }

      if (remainingCount < 2) {
        // 0 or 1 asset would remain: dissolve the stack so it does not linger as a single-asset stack
        await this.stackRepository.delete(asset.stack.id);
      } else if (asset.stack.primaryAssetId === id) {
        // the primary is being deleted but others remain: promote a new primary
        await this.stackRepository.update(
          asset.stack.id,
          {
            id: asset.stack.id,
            primaryAssetId: remainingStackAssetIds[0],
          },
          { privateMode: true, userId: asset.ownerId },
        );
      }
    }

    // remember uploaded files so a later upload of the same file can be recognised
    if (!asset.libraryId && asset.visibility !== AssetVisibility.Hidden) {
      await this.assetDeletedChecksumRepository.upsert({
        ownerId: asset.ownerId,
        checksum: asset.checksum,
        assetId: asset.id,
        originalFileName: asset.originalFileName,
      });
    }

    await this.assetRepository.remove(asset);
    if (!asset.libraryId) {
      await this.userRepository.updateUsage(asset.ownerId, -(asset.exifInfo?.fileSizeInByte || 0));
    }

    await this.eventRepository.emit('AssetDelete', { assetId: id, userId: asset.ownerId });

    // delete the motion if it is not used by another asset
    if (asset.livePhotoVideoId) {
      const count = await this.assetRepository.getLivePhotoCount(asset.livePhotoVideoId);
      if (count === 0) {
        await this.jobRepository.queue({
          name: JobName.AssetDelete,
          data: { id: asset.livePhotoVideoId, deleteOnDisk },
        });
      }
    }

    const assetFiles = getAssetFiles(asset.files ?? []);
    const files = [
      assetFiles.thumbnailFile?.path,
      assetFiles.previewFile?.path,
      assetFiles.fullsizeFile?.path,
      assetFiles.editedFullsizeFile?.path,
      assetFiles.editedPreviewFile?.path,
      assetFiles.editedThumbnailFile?.path,
      assetFiles.encodedVideoFile?.path,
    ];

    if (deleteOnDisk) {
      files.push(assetFiles.sidecarFile?.path, asset.originalPath);
    }

    await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: files.filter(Boolean) } });

    return JobStatus.Success;
  }

  async deleteAll(auth: AuthDto, dto: AssetBulkDeleteDto): Promise<void> {
    const { ids, force } = dto;

    await this.requireAccess({ auth, permission: Permission.AssetDelete, ids });
    await this.assetRepository.updateAll(ids, {
      deletedAt: new Date(),
      status: force ? AssetStatus.Deleted : AssetStatus.Trashed,
    });
    this.resourceRepository.send({
      userIds: [auth.user.id],
      changed: [Resource.assets(), ...ASSET_VISIBILITY_DEPENDENT_PATHS],
    });
    await this.eventRepository.emit(force ? 'AssetDeleteAll' : 'AssetTrashAll', {
      assetIds: ids,
      userId: auth.user.id,
    });
  }

  async getMetadata(auth: AuthDto, id: string): Promise<AssetMetadataResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    return this.assetRepository.getMetadata(id);
  }

  async getTranscript(auth: AuthDto, id: string): Promise<AssetTranscriptResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    const transcript = await this.transcriptRepository.getByAssetId(id);
    return {
      assetId: id,
      language: transcript?.language ?? null,
      segments: (transcript?.segments ?? []).map(({ startTime, endTime, text }) => ({ startTime, endTime, text })),
    };
  }

  async getOcr(auth: AuthDto, id: string): Promise<AssetOcrResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    const ocr = await this.ocrRepository.getByAssetId(id);
    const asset = await this.assetRepository.getForOcr(id);

    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    const dimensions = getDimensions({
      exifImageHeight: asset.exifImageHeight,
      exifImageWidth: asset.exifImageWidth,
      orientation: asset.orientation,
    });

    return ocr.map((item) => transformOcrBoundingBox(item, asset.edits, dimensions));
  }

  async upsertBulkMetadata(auth: AuthDto, dto: AssetMetadataBulkUpsertDto): Promise<AssetMetadataBulkResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: dto.items.map((item) => item.assetId) });

    const uniqueKeys = new Set<string>();
    for (const item of dto.items) {
      const key = `(${item.assetId}, ${item.key})`;
      if (uniqueKeys.has(key)) {
        throw new BadRequestException(`Duplicate items are not allowed: "${key}"`);
      }

      uniqueKeys.add(key);
    }

    return this.assetRepository.upsertBulkMetadata(dto.items);
  }

  async upsertMetadata(auth: AuthDto, id: string, dto: AssetMetadataUpsertDto): Promise<AssetMetadataResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [id] });

    const uniqueKeys = new Set<string>();
    for (const { key } of dto.items) {
      if (uniqueKeys.has(key)) {
        throw new BadRequestException(`Duplicate items are not allowed: "${key}"`);
      }

      uniqueKeys.add(key);
    }

    return this.assetRepository.upsertMetadata(id, dto.items);
  }

  async getMetadataByKey(auth: AuthDto, id: string, key: string): Promise<AssetMetadataResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });

    const item = await this.assetRepository.getMetadataByKey(id, key);
    if (!item) {
      throw new BadRequestException(`Metadata with key "${key}" not found for asset with id "${id}"`);
    }
    return item;
  }

  async deleteMetadataByKey(auth: AuthDto, id: string, key: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [id] });
    await this.assetRepository.deleteMetadataByKey(id, key);
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.asset({ id })] });
  }

  async deleteBulkMetadata(auth: AuthDto, dto: AssetMetadataBulkDeleteDto) {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: dto.items.map((item) => item.assetId) });
    await this.assetRepository.deleteBulkMetadata(dto.items);
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.assets()] });
  }

  async run(auth: AuthDto, dto: AssetJobsDto) {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: dto.assetIds });

    if (dto.name === AssetJobName.TRANSCRIBE_VIDEO) {
      await this.queueTranscriptions(dto.assetIds);
      return;
    }

    const jobs: JobItem[] = [];

    for (const id of dto.assetIds) {
      switch (dto.name) {
        case AssetJobName.REFRESH_FACES: {
          jobs.push({ name: JobName.AssetDetectFaces, data: { id } });
          break;
        }

        case AssetJobName.REFRESH_METADATA: {
          jobs.push({ name: JobName.AssetExtractMetadata, data: { id } });
          break;
        }

        case AssetJobName.REGENERATE_THUMBNAIL: {
          jobs.push({ name: JobName.AssetGenerateThumbnails, data: { id } });
          break;
        }

        case AssetJobName.TRANSCODE_VIDEO: {
          jobs.push({ name: JobName.AssetEncodeVideo, data: { id } });
          break;
        }
      }
    }

    await this.jobRepository.queueAll(jobs);
  }

  private async queueTranscriptions(assetIds: string[]) {
    const { machineLearning } = await this.getConfig({ withCache: true });
    if (!isVideoTranscriptionEnabled(machineLearning)) {
      throw new BadRequestException('Video transcription is not enabled');
    }

    const videos = await this.assetRepository.getByIds(assetIds);
    await this.jobRepository.queueAll(
      videos
        .filter((asset) => asset.type === AssetType.Video)
        .map((asset) => ({ name: JobName.AssetTranscribeVideo, data: { id: asset.id, force: true, next: true } })),
    );
  }

  private findOrFail(id: string) {
    return findOrFail(() => this.assetRepository.getById(id), 'Asset');
  }

  private async updateExif(dto: {
    id: string;
    description?: string;
    dateTimeOriginal?: string;
    latitude?: number;
    longitude?: number;
    rating?: number | null;
  }) {
    const { id, description, dateTimeOriginal, latitude, longitude, rating } = dto;
    const writes = omitBy(
      {
        description,
        dateTimeOriginal,
        timeZone: extractTimeZone(dateTimeOriginal)?.name,
        latitude,
        longitude,
        rating,
      },
      isUndefined,
    );

    if (Object.keys(writes).length === 0) {
      return false;
    }

    await this.assetRepository.upsertExif({
      exif: updateLockedColumns({
        assetId: id,
        ...writes,
      }),
      lockedPropertiesBehavior: 'append',
    });
    await this.jobRepository.queue({ name: JobName.SidecarWrite, data: { id } });
    return true;
  }

  async getAssetEdits(auth: AuthDto, id: string): Promise<AssetEditsResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    const edits = await this.assetEditRepository.getAll(id);

    return {
      assetId: id,
      edits,
    };
  }

  async editAsset(auth: AuthDto, id: string, dto: AssetEditsCreateDto): Promise<AssetEditsResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetEditCreate, ids: [id] });

    const asset = await this.assetRepository.getForEdit(id);
    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    if (asset.type !== AssetType.Image && asset.type !== AssetType.Video) {
      throw new BadRequestException('Only images and videos can be edited');
    }

    const edits = dto.edits as AssetEditActionItem[];

    // players turn a video by its rotation metadata, so a video (or the video of a live photo) can only be rotated
    if (asset.type === AssetType.Video && edits.some((edit) => edit.action !== AssetEditAction.Rotate)) {
      throw new BadRequestException('Videos can only be rotated');
    }

    if (asset.livePhotoVideoId && edits.some((edit) => edit.action !== AssetEditAction.Rotate)) {
      throw new BadRequestException('Live photos can only be rotated');
    }

    if (isPanorama(asset)) {
      throw new BadRequestException('Editing panorama images is not supported');
    }

    if (asset.originalPath?.toLowerCase().endsWith('.gif')) {
      throw new BadRequestException('Editing GIF images is not supported');
    }

    if (asset.originalPath?.toLowerCase().endsWith('.svg')) {
      throw new BadRequestException('Editing SVG images is not supported');
    }

    // check that crop parameters will not go out of bounds
    const { width: assetWidth, height: assetHeight } = getDimensions(asset);

    if (!assetWidth || !assetHeight) {
      throw new BadRequestException('Asset dimensions are not available for editing');
    }

    const crop = edits.find((e) => e.action === AssetEditAction.Crop);
    if (crop) {
      if (edits[0].action !== AssetEditAction.Crop) {
        throw new BadRequestException('Crop action must be the first edit action');
      }

      // check that crop parameters will not go out of bounds
      const { width: assetWidth, height: assetHeight } = getDimensions(asset);

      if (!assetWidth || !assetHeight) {
        throw new BadRequestException('Asset dimensions are not available for editing');
      }

      const { x, y, width, height } = crop.parameters;
      if (x + width > assetWidth || y + height > assetHeight) {
        throw new BadRequestException('Crop parameters are out of bounds');
      }
    }

    const newEdits = await this.assetEditRepository.replaceAll(id, edits);
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.asset({ id })] });
    await this.jobRepository.queue({ name: JobName.AssetEditThumbnailGeneration, data: { id } });

    // the video of a live photo turns with the photo
    if (asset.livePhotoVideoId) {
      await this.assetEditRepository.replaceAll(asset.livePhotoVideoId, edits);
      await this.jobRepository.queue({
        name: JobName.AssetEditThumbnailGeneration,
        data: { id: asset.livePhotoVideoId },
      });
    }

    // Return the asset and its applied edits
    return {
      assetId: id,
      edits: newEdits,
    };
  }

  async removeAssetEdits(auth: AuthDto, id: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.AssetEditDelete, ids: [id] });

    const asset = await this.assetRepository.getById(id);
    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    await this.assetEditRepository.replaceAll(id, []);
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.asset({ id })] });
    await this.jobRepository.queue({ name: JobName.AssetEditThumbnailGeneration, data: { id } });

    if (!asset.livePhotoVideoId) {
      return;
    }

    await this.assetEditRepository.replaceAll(asset.livePhotoVideoId, []);
    await this.jobRepository.queue({
      name: JobName.AssetEditThumbnailGeneration,
      data: { id: asset.livePhotoVideoId },
    });
  }
}
