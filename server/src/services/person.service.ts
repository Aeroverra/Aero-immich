import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Insertable } from 'kysely';
import { isUndefined, omitBy } from 'lodash-es';
import { join } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { Chunked, OnJob } from 'src/decorators.js';
import { BulkIdErrorReason, BulkIdResponseDto, BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import type { SystemConfig } from 'src/dtos/config.dto.js';
import {
  AssetFaceCreateDto,
  AssetFaceDeleteDto,
  AssetFaceResponseDto,
  AssetFaceUpdateDto,
  FaceDto,
  MergePersonDto,
  PeopleDeleteDto,
  PeopleResponseDto,
  PeopleUpdateDto,
  PeopleUsersUpsertDto,
  PersonAssetCountResponseDto,
  PersonAssetCountsDto,
  PersonCreateDto,
  PersonDeleteDto,
  PersonResponseDto,
  PersonSearchDto,
  PersonStatisticsResponseDto,
  PersonThumbnailDto,
  PersonUnassignResponseDto,
  PersonUpdateDto,
  PersonUserRole,
  PersonUsersDeleteDto,
  PersonUsersResponseDto,
  PersonUsersSearchDto,
  mapFaces,
  mapPerson,
  mapPersonUsers,
} from 'src/dtos/person.dto.js';
import {
  AssetType,
  AssetVisibility,
  CacheControl,
  DatabaseLock,
  JobName,
  JobStatus,
  Permission,
  PersonPathType,
  PetSpecies,
  QueueName,
  SharingDirection,
  SourceType,
  SystemMetadataKey,
  VectorIndex,
} from 'src/enum.js';
import { PersonId } from 'src/repositories/person.repository.js';
import type { FaceEmbeddingSearch, FaceSearchResult } from 'src/repositories/search.repository.js';
import { Resource } from 'src/resource-paths.js';
import { DB } from 'src/schema/index.js';
import { AssetFaceTable } from 'src/schema/tables/asset-face.table.js';
import { FaceSearchTable } from 'src/schema/tables/face-search.table.js';
import { PersonUserTable } from 'src/schema/tables/person-user.table.js';
import { BaseService } from 'src/services/base.service.js';
import { generateFaceThumbnail, generatePersonPlaceholder } from 'src/services/media.service.js';
import type { JobItem, JobOf } from 'src/types.js';
import { getActiveView, isPrivateMode, toPrivateScope } from 'src/utils/access.js';
import { getDimensions, getMyPartnerIds } from 'src/utils/asset.util.js';
import { isViewUnrestricted } from 'src/utils/database.js';
import { ImmichFileResponse } from 'src/utils/file.js';
import { isHttpException } from 'src/utils/logger.js';
import { mimeTypes } from 'src/utils/mime-types.js';
import {
  batched,
  findOrFail,
  hasSomeDefined,
  isFacialRecognitionEnabled,
  isVideoFrameAnalysisEnabled,
} from 'src/utils/misc.js';
import { getBoxOverlap, getOutputDimensions, inverseTransformFaceBoundingBox } from 'src/utils/transform.js';

const personKey = ({ ownerId, personGroupId }: PersonId) => `${ownerId}/${personGroupId}`;
const shareKey = ({ personId, sharedWithId }: { personId: string; sharedWithId: string }) =>
  `${personId}/${sharedWithId}`;

/**
The frame a whole-asset face covers: the oriented original for a photo (the space faces drawn on an edited photo are
stored in), the video's own dimensions for a video, and a unit frame when neither is known
*/
const getWholeAssetDimensions = (asset: {
  type: AssetType;
  width: number | null;
  height: number | null;
  exifImageWidth: number | null;
  exifImageHeight: number | null;
  orientation: string | null;
}) => {
  const original = getDimensions(asset);
  if (asset.type === AssetType.Image && original.width && original.height) {
    return original;
  }

  if (asset.width && asset.height) {
    return { width: asset.width, height: asset.height };
  }

  return original.width && original.height ? original : { width: 1, height: 1 };
};

/** how many times the faces a person needs are looked at when the closest ones share an asset */
const FRAME_PERSON_SEARCH_FACTOR = 4;
/** stand-in person thumbnails being cut on demand, shared by every request this server handles */
const fallbackCuts = { running: 0, waiting: [] as (() => void)[], inFlight: new Map<string, Promise<boolean>>() };

@Injectable()
export class PersonService extends BaseService {
  async getAll(auth: AuthDto, dto: PersonSearchDto): Promise<PeopleResponseDto> {
    const { withHidden = false, closestAssetId, closestPersonId, page, size, ...filters } = dto;
    const pagination = {
      take: size,
      skip: (page - 1) * size,
    };
    const partnerIds = await getMyPartnerIds({
      userId: auth.user.id,
      repository: this.partnerRepository,
    });
    const { items, hasNextPage, total, hidden } = await this.personRepository.getAllForUser(
      pagination,
      auth.user.id,
      toPrivateScope(auth),
      {
        withHidden,
        partnerIds,
        closestFaceAssetId: closestAssetId,
        closestPersonId,
        ...filters,
      },
    );

    return {
      people: items.map((person) => mapPerson(person)),
      hasNextPage,
      total,
      hidden,
    };
  }

  async reassignFaces(auth: AuthDto, personGroupId: string, dto: AssetFaceUpdateDto): Promise<PersonResponseDto[]> {
    const ids = dto.data.map((item) => ({ personGroupId: item.personId, ownerId: item.userId ?? auth.user.id }));

    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonUpdate,
      ids: [{ personGroupId, ownerId: auth.user.id }, ...ids],
    });

    const person = await this.findOrFail(auth, personGroupId);

    const result: PersonResponseDto[] = [];
    const changedGroupIds = new Set<string>();
    const changeFeaturePhoto = new Map<string, PersonId>();
    for (const data of dto.data) {
      const faces = await this.personRepository.getFacesByIds(
        [{ personGroupId: data.personId, assetId: data.assetId }],
        { viewingUserId: auth.user.id },
      );

      // someone new who gets photos of a pet is a pet, whichever of its faces comes first
      const species = faces.find(({ person }) => person?.species)?.person?.species;
      if (species && !person.species && !(await this.personRepository.getRandomFace(person.personGroupId))) {
        person.species = species;
        await this.petRepository.setSpecies(person.personGroupId, species);
      }

      // a face answered to be someone else is never moved to this person
      const different = new Set(
        await this.personSuggestionRepository.getFacesDifferentFrom(
          faces.map(({ id }) => id),
          person.personGroupId,
        ),
      );
      for (const face of faces) {
        const ids = await this.checkAccess({ auth, permission: Permission.PersonCreate, ids: [face.id] });

        if (ids.size !== 1 || different.has(face.id) || !(await this.canHoldFace(person, face))) {
          continue;
        }

        if (person.faceAssetId === null) {
          changeFeaturePhoto.set(personKey(person), person);
        }
        if (face.person && face.person.faceAssetId === face.id) {
          changeFeaturePhoto.set(personKey(face.person), face.person);
        }

        await this.reassignFace(face, person);
        changedGroupIds.add(person.personGroupId).add(data.personId);
      }

      result.push(mapPerson(person));
    }
    if (changeFeaturePhoto.size > 0) {
      await this.createNewFeaturePhoto(changeFeaturePhoto.values().toArray());
    }

    if (changedGroupIds.size > 0) {
      this.resourceRepository.send({
        userIds: await this.getOwnerIds([...changedGroupIds]),
        changed: [Resource.people()],
      });
      this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.faces()] });
    }

    return result;
  }

  async reassignFacesById(auth: AuthDto, personGroupId: string, dto: FaceDto): Promise<PersonResponseDto> {
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonUpdate,
      ids: [{ personGroupId, ownerId: auth.user.id }],
    });
    await this.requireAccess({ auth, permission: Permission.PersonCreate, ids: [dto.id] });
    const face = await this.personRepository.getFaceById(dto.id, { viewingUserId: auth.user.id });
    const person = await this.findOrFail(auth, personGroupId);

    const [different] = await this.personSuggestionRepository.getFacesDifferentFrom([face.id], person.personGroupId);
    if (different) {
      throw new BadRequestException('This face was answered to be a different person');
    }

    if (!(await this.canHoldFace(person, face))) {
      throw new BadRequestException('A detected pet can only be assigned to a pet');
    }

    await this.reassignFace(face, person);
    if (person.faceAssetId === null) {
      await this.createNewFeaturePhoto([person]);
    }
    if (face.person && face.person.faceAssetId === face.id) {
      await this.createNewFeaturePhoto([face.person]);
    }

    const groupIds = [...new Set([personGroupId, face.personGroupId])].filter((id) => id !== null);
    this.resourceRepository.send({
      userIds: await this.getOwnerIds(groupIds),
      changed: groupIds.map((id) => Resource.person({ id })),
    });
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.faces()] });

    return mapPerson(await this.findOrFail(auth, personGroupId));
  }

  /** A detected pet only goes to a pet, or to someone new without any face, who becomes that pet */
  private async canHoldFace(
    person: PersonId & { species?: PetSpecies | null },
    face: { species?: PetSpecies | null },
  ): Promise<boolean> {
    if (!face.species || person.species) {
      return true;
    }

    return !(await this.personRepository.getRandomFace(person.personGroupId));
  }

  private async reassignFace(
    face: { id: string; species?: PetSpecies | null },
    person: PersonId & { species?: PetSpecies | null },
  ): Promise<void> {
    await this.personRepository.reassignFace(face.id, person.personGroupId);
    if (!face.species) {
      return;
    }

    person.species ??= face.species;
    await this.petRepository.setSpecies(person.personGroupId, person.species);
  }

  async getFacesById(auth: AuthDto, dto: FaceDto): Promise<AssetFaceResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [dto.id] });
    const faces = await this.personRepository.getFaces(dto.id, { viewingUserId: auth.user.id, isVisible: true });
    const asset = await this.assetRepository.getForFaces(dto.id);
    const assetDimensions = getDimensions(asset);

    return faces.map((face) => mapFaces(face, asset.edits, assetDimensions));
  }

  async createNewFeaturePhoto(changeFeaturePhoto: PersonId[]) {
    this.logger.debug(
      `Changing feature photos for ${changeFeaturePhoto.length} ${changeFeaturePhoto.length > 1 ? 'people' : 'person'}`,
    );

    const jobs: JobItem[] = [];
    for (const { ownerId, personGroupId } of changeFeaturePhoto) {
      const assetFace = await this.personRepository.getRandomFace(personGroupId);

      if (!assetFace) {
        continue;
      }

      await this.personRepository.update({ ownerId, personGroupId, faceAssetId: assetFace.id });
      jobs.push({ name: JobName.PersonGenerateThumbnail, data: { ownerId, personGroupId } });
    }

    await this.jobRepository.queueAll(jobs);
  }

  async getById(auth: AuthDto, personGroupId: string): Promise<PersonResponseDto> {
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonRead,
      ids: [{ personGroupId, ownerId: auth.user.id }],
    });
    return mapPerson(
      await findOrFail(() => this.personRepository.getByGroupId({ ownerId: auth.user.id, personGroupId }), 'Person'),
    );
  }

  async getStatistics(auth: AuthDto, personGroupId: string): Promise<PersonStatisticsResponseDto> {
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonRead,
      ids: [{ personGroupId, ownerId: auth.user.id }],
    });

    const partnerIds = await getMyPartnerIds({
      userId: auth.user.id,
      repository: this.partnerRepository,
    });
    return this.personRepository.getStatistics(
      personGroupId,
      { ownerId: auth.user.id, partnerIds },
      toPrivateScope(auth),
    );
  }

  async getThumbnail(auth: AuthDto, personGroupId: string, dto: PersonThumbnailDto = {}): Promise<ImmichFileResponse> {
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonRead,
      ids: [{ personGroupId, ownerId: auth.user.id }],
    });

    /*
    One rule for every person thumbnail: a face is never served from an asset the caller may not see right now (a
    private asset outside private mode, or an asset the active view hides). In order: the caller's own feature photo,
    then (when that one is hidden) a face of the person the caller may see, then a feature photo shared with the caller
    (never cut from a private asset, and only when its asset passes the view), then a placeholder.
    */
    const id = { ownerId: auth.user.id, personGroupId };
    const view = getActiveView(auth);
    const personGroup = await this.personRepository.getForThumbnail(id, view);
    if (!personGroup) {
      throw new NotFoundException();
    }

    const { thumbnailPath, sharedThumbnailPath } = personGroup;
    const isOwnThumbnailHidden =
      !!thumbnailPath &&
      ((!isPrivateMode(auth) && (await this.personRepository.isCoverAssetPrivate(id))) ||
        (!isViewUnrestricted(view) && !(await this.personRepository.isCoverAssetInView(id, view!))));
    if (thumbnailPath && !isOwnThumbnailHidden) {
      return this.toThumbnailResponse(thumbnailPath);
    }

    if (isOwnThumbnailHidden) {
      const facePath = await this.getVisibleFaceThumbnail(auth, { ...id, thumbnailPath }, dto.assetId);
      if (facePath) {
        return this.toThumbnailResponse(facePath);
      }
    }

    if (sharedThumbnailPath) {
      return this.toThumbnailResponse(sharedThumbnailPath);
    }

    // nothing the caller may see (or no thumbnail yet): a neutral silhouette instead of an error tile
    const config = await this.getConfig({ withCache: true });
    const placeholderPath = StorageCore.getPersonPlaceholderPath(config.image.thumbnail.format);
    await this.cutFallbackOnce(placeholderPath, async (temporaryPath) => {
      await generatePersonPlaceholder(this.faceThumbnailRepositories, config, temporaryPath);
      return true;
    });

    return this.toThumbnailResponse(placeholderPath);
  }

  private toThumbnailResponse(path: string) {
    // stand-ins vary with private mode and the active view, so clients revalidate every time
    return new ImmichFileResponse({
      path,
      contentType: mimeTypes.lookup(path),
      cacheControl: CacheControl.PrivateWithoutCache,
    });
  }

  private get faceThumbnailRepositories() {
    return { mediaRepository: this.mediaRepository, storageCore: this.storageCore, logger: this.logger };
  }

  /**
  A face of the person cut from an asset the caller may see, for when their feature photo is hidden from them. Shown
  next to an asset (its people list), the person's face on that asset comes first, as the caller is looking at it; an
  asset the caller may not read is ignored like any other hidden asset. Cuts are cached by face and its last change.
  */
  private async getVisibleFaceThumbnail(
    auth: AuthDto,
    person: PersonId & { thumbnailPath: string },
    assetId?: string,
  ): Promise<string | undefined> {
    const id = { ownerId: person.ownerId, personGroupId: person.personGroupId };
    const scope = toPrivateScope(auth);
    let face;
    if (assetId) {
      const readable = await this.checkAccess({ auth, permission: Permission.AssetRead, ids: [assetId] });
      if (readable.has(assetId)) {
        face = await this.personRepository.getVisibleFaceForThumbnail(id, scope, assetId);
      }
    }
    face ??= await this.personRepository.getVisibleFaceForThumbnail(id, scope);
    if (!face) {
      return;
    }

    const config = await this.getConfig({ withCache: true });
    const fallbackFolder = StorageCore.getPersonFallbackFolder(person);
    const facePrefix = `${face.id}-`;
    const facePath = join(
      fallbackFolder,
      `${facePrefix}${new Date(face.updatedAt).getTime()}.${config.image.thumbnail.format}`,
    );
    const isCut = await this.cutFallbackOnce(facePath, async (temporaryPath) => {
      if (!(await generateFaceThumbnail(this.faceThumbnailRepositories, config, face, temporaryPath))) {
        return false;
      }

      // drop the cuts of earlier versions of this face (or in another format)
      const files = await this.storageRepository.readdir(fallbackFolder);
      const stale = files.filter((file) => file.startsWith(facePrefix) && !file.endsWith('.tmp'));
      await Promise.all(stale.map((file) => this.storageRepository.unlink(join(fallbackFolder, file))));
      return true;
    });

    return isCut ? facePath : undefined;
  }

  /**
  Makes a cached stand-in thumbnail unless it is already on disk. The file is written next to its final path and
  renamed into place, so a reader never sees half a file; requests for the same file share one cut, and at most
  two cuts run at once because each decodes a whole original or runs ffmpeg.
  */
  private async cutFallbackOnce(path: string, cut: (temporaryPath: string) => Promise<boolean>): Promise<boolean> {
    if (await this.storageRepository.checkFileExists(path)) {
      return true;
    }

    let running = fallbackCuts.inFlight.get(path);
    if (!running) {
      running = (async () => {
        while (fallbackCuts.running >= 2) {
          await new Promise<void>((resolve) => {
            fallbackCuts.waiting.push(resolve);
          });
        }

        fallbackCuts.running++;
        const temporaryPath = `${path}.${this.cryptoRepository.randomUUID()}.tmp`;
        try {
          if (!(await cut(temporaryPath))) {
            return false;
          }

          await this.storageRepository.rename(temporaryPath, path);
          return true;
        } catch (error: Error | any) {
          this.logger.error(`Unable to cut person thumbnail ${path}: ${error}`, error?.stack);
          await this.storageRepository.unlink(temporaryPath).catch(() => {});
          return false;
        } finally {
          fallbackCuts.running--;
          fallbackCuts.waiting.shift()?.();
          fallbackCuts.inFlight.delete(path);
        }
      })();
      fallbackCuts.inFlight.set(path, running);
    }

    return running;
  }

  async create(auth: AuthDto, dto: PersonCreateDto): Promise<PersonResponseDto> {
    const group = await this.personRepository.createGroup(auth.user.id);
    const person = await this.personRepository.create({
      ownerId: auth.user.id,
      personGroupId: group.id,
      name: dto.name,
      birthDate: dto.birthDate,
      isHidden: dto.isHidden,
      isFavorite: dto.isFavorite,
      color: dto.color,
    });
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.people(), Resource.searchPerson()] });

    return mapPerson(person);
  }

  async update(auth: AuthDto, personGroupId: string, dto: PersonUpdateDto): Promise<PersonResponseDto> {
    const { person, userIds } = await this.updatePerson(auth, personGroupId, dto);
    this.resourceRepository.send({
      userIds,
      changed: [Resource.person({ id: personGroupId }), Resource.searchPerson()],
    });

    return mapPerson(person);
  }

  delete(auth: AuthDto, id: string, dto: PersonDeleteDto): Promise<void> {
    return this.deleteAll(auth, { ids: [id], ...dto });
  }

  async updateAll(auth: AuthDto, dto: PeopleUpdateDto): Promise<BulkIdResponseDto[]> {
    const results: BulkIdResponseDto[] = [];
    const userIds = new Set<string>();
    for (const person of dto.people) {
      try {
        const updated = await this.updatePerson(auth, person.id, {
          isHidden: person.isHidden,
          name: person.name,
          birthDate: person.birthDate,
          featureFaceAssetId: person.featureFaceAssetId,
          isFavorite: person.isFavorite,
          species: person.species,
          userId: person.userId,
        });
        for (const userId of updated.userIds) {
          userIds.add(userId);
        }
        results.push({ id: person.id, success: true });
      } catch (error: Error | any) {
        if (!isHttpException(error)) {
          this.logger.error(`Unable to update ${person.id} : ${error}`, error?.stack);
        }
        results.push({ id: person.id, success: false, error: BulkIdErrorReason.UNKNOWN });
      }
    }

    if (userIds.size > 0) {
      this.resourceRepository.send({ userIds: [...userIds], changed: [Resource.people(), Resource.searchPerson()] });
    }

    return results;
  }

  async deleteAll(auth: AuthDto, { ids, userId }: PeopleDeleteDto): Promise<void> {
    const ownerId = userId ?? auth.user.id;
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonDelete,
      ids: ids.map((id) => ({ personGroupId: id, ownerId })),
    });

    const groupIds = new Set(ids);
    const shares = await this.personUserRepository.searchPeopleUsers(ownerId, { direction: SharingDirection.SharedBy });
    const sharedWithIds = shares
      .filter(({ personId }) => groupIds.has(personId))
      .map(({ sharedWithId }) => sharedWithId);

    await this.removeAllPersonGroups(ids, ownerId);
    await this.personRepository.deleteEmptyGroups();
    const userIds = [ownerId, ...sharedWithIds];
    this.resourceRepository.send({
      userIds,
      changed: [Resource.searchPerson()],
      deleted: ids.map((id) => Resource.person({ id })),
    });
  }

  private async updatePerson(auth: AuthDto, personGroupId: string, dto: PersonUpdateDto) {
    const {
      userId: userIdOverride,
      name,
      birthDate,
      isHidden,
      featureFaceAssetId: assetId,
      isFavorite,
      color,
      species,
    } = dto;
    const targetOwnerId = userIdOverride ?? auth.user.id;
    const hasSharedProperties = hasSomeDefined([name, birthDate]);
    const hasPersonalProperties = hasSomeDefined([isHidden, isFavorite, color, assetId, species]);

    if (targetOwnerId !== auth.user.id && hasPersonalProperties) {
      throw new BadRequestException('Only name and birthDate can be updated for other users');
    }

    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonUpdate,
      ids: [{ personGroupId, ownerId: targetOwnerId }],
    });

    if (!userIdOverride && hasSharedProperties) {
      await this.personRepository.updateForWritableOwners({ userId: auth.user.id, personGroupId }, { name, birthDate });
    }

    let faceId: string | undefined;

    if (assetId) {
      await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [assetId] });
      const face = await this.personRepository.getForFeatureFaceUpdate({ personGroupId, assetId });
      if (!face) {
        throw new BadRequestException('Invalid assetId for feature face or asset is offline');
      }

      faceId = face.id;
    }

    if (species !== undefined) {
      await this.updateSpecies(auth, personGroupId, species);
    }

    const person = await this.personRepository.update({
      ownerId: targetOwnerId,
      personGroupId,
      faceAssetId: faceId,
      name,
      birthDate,
      isHidden,
      isFavorite,
      color,
    });

    if (assetId) {
      await this.jobRepository.queue({
        name: JobName.PersonGenerateThumbnail,
        data: { ownerId: targetOwnerId, personGroupId },
      });
    }

    if (!hasSharedProperties) {
      return { person, userIds: species === undefined ? [person.ownerId] : await this.getOwnerIds([personGroupId]) };
    }

    const writableOwnerIds = userIdOverride
      ? []
      : person.sharedBy.filter(({ role }) => role !== PersonUserRole.Read).map(({ id }) => id);
    const writableOwnerShares = await Promise.all(
      writableOwnerIds.map((ownerId) =>
        this.personUserRepository.searchPeopleUsers(ownerId, {
          personId: personGroupId,
          direction: SharingDirection.SharedBy,
        }),
      ),
    );

    const userIds = [
      person.ownerId,
      ...person.sharedWith.map(({ id }) => id),
      ...writableOwnerIds,
      ...writableOwnerShares.flat().map(({ sharedWithId }) => sharedWithId),
    ];

    return { person, userIds };
  }

  /** The species is the same for everyone who has the person, so it takes more than being shown them */
  private async updateSpecies(auth: AuthDto, personGroupId: string, species: PetSpecies | null) {
    const person = await this.personRepository.getByGroupId({ ownerId: auth.user.id, personGroupId });
    if (person?.sharedBy.some(({ role }) => role === PersonUserRole.Read)) {
      throw new BadRequestException('Only someone who can edit a shared person can change its species');
    }

    if (species) {
      await this.petRepository.setSpecies(personGroupId, species);
      return;
    }

    if (await this.petRepository.hasDetected(personGroupId)) {
      throw new BadRequestException('A pet with detected photos cannot be turned into a person');
    }

    await this.petRepository.removeSpecies(personGroupId);
  }

  @Chunked()
  private async removeAllPersonGroups(groupIds: string[], ownerId?: string) {
    if (groupIds.length === 0) {
      return;
    }

    const people = await this.personRepository.delete(groupIds, ownerId);
    await Promise.all(people.map((person) => this.storageRepository.unlink(person.thumbnailPath)));
    await Promise.all(
      people
        .filter(({ thumbnailPath }) => !!thumbnailPath)
        .map((person) =>
          this.storageRepository.unlinkDir(StorageCore.getPersonFallbackFolder(person), {
            recursive: true,
            force: true,
          }),
        ),
    );
    this.logger.debug(`Deleted ${groupIds.length} people`);
  }

  @OnJob({ name: JobName.PersonCleanup, queue: QueueName.BackgroundTask })
  async handlePersonCleanup(): Promise<JobStatus> {
    // each step can leave the next one something to clean up, so the order matters
    const people = await this.personRepository.getAllWithoutFaces();
    await this.removeAllPersonGroups(people.map((person) => person.personGroupId));

    const personGroups = await this.personRepository.deleteEmptyGroups();
    const clusterGroups = await this.personRepository.deleteOrphanedClusterGroups();

    this.logger.debug(`Deleted ${personGroups} empty person groups and ${clusterGroups} orphaned cluster groups`);

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetDetectFacesQueueAll, queue: QueueName.FaceDetection })
  async handleQueueDetectFaces({ force }: JobOf<JobName.AssetDetectFacesQueueAll>): Promise<JobStatus> {
    const { machineLearning } = await this.getConfig({ withCache: false });
    if (!isFacialRecognitionEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    if (force) {
      await this.personRepository.deleteFaces({ sourceType: SourceType.MachineLearning });
      await this.handlePersonCleanup();
      await this.vacuum('asset_face', 'person', 'face_search');
    }

    const { rotationRetry } = machineLearning.facialRecognition;
    for await (const assets of batched(this.assetJobRepository.streamForDetectFacesJob(force, rotationRetry.enabled))) {
      await this.jobRepository.queueAll(
        assets.map((asset) => ({ name: JobName.AssetDetectFaces, data: { id: asset.id } })),
      );
    }

    if (force === undefined) {
      await this.jobRepository.queue({ name: JobName.PersonCleanup });
    }

    if (force && isVideoFrameAnalysisEnabled(machineLearning) && machineLearning.videoFrameAnalysis.detectFaces) {
      // removing all machine learning faces also removed the faces found in video frames
      await this.jobRepository.queue({ name: JobName.AssetAnalyzeVideoFramesQueueAll, data: { force: true } });
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetDetectFaces, queue: QueueName.FaceDetection })
  async handleDetectFaces({ id }: JobOf<JobName.AssetDetectFaces>): Promise<JobStatus> {
    const { machineLearning } = await this.getConfig({ withCache: true });
    if (!isFacialRecognitionEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    const asset = await this.assetJobRepository.getForDetectFacesJob(id);
    const previewFile = asset?.previewFile;
    if (!asset || !previewFile) {
      return JobStatus.Failed;
    }

    if (asset.visibility === AssetVisibility.Hidden) {
      return JobStatus.Skipped;
    }

    const { imageHeight, imageWidth, faces, candidates } = await this.machineLearningRepository.detectFaces(
      previewFile.path,
      machineLearning.facialRecognition,
    );
    this.logger.debug(`${faces.length} faces detected in ${previewFile.path}`);

    const edits = previewFile.isEdited ? asset.edits : [];
    const originalDimensions = getDimensions(asset.exifInfo);
    const editedDimensions = getOutputDimensions(edits, originalDimensions);

    const facesToAdd: (Insertable<AssetFaceTable> & { id: string })[] = [];
    const embeddings: FaceSearchTable[] = [];
    const mlFaceIds = new Set<string>();
    // faces found in other frames of a video are managed by the video frame analysis, never matched or removed here
    // a whole-asset mark has no box to match a detected face to (its box is the whole picture)
    const previewFaces = asset.faces.filter((face) => face.frameTimestamp === null && !face.isWholeAsset);

    for (const face of previewFaces) {
      if (face.sourceType === SourceType.MachineLearning) {
        mlFaceIds.add(face.id);
      }
    }

    for (const { boundingBox, embedding } of faces) {
      const box = inverseTransformFaceBoundingBox(
        {
          boundingBoxX1: boundingBox.x1,
          boundingBoxY1: boundingBox.y1,
          boundingBoxX2: boundingBox.x2,
          boundingBoxY2: boundingBox.y2,
          imageWidth,
          imageHeight,
        },
        edits,
        { editedDimensions, originalDimensions },
      );
      const matches = previewFaces.filter((face) => getBoxOverlap(face, box) > 0.5);
      // prefer metadata faces over machine learning duplicates
      const match = matches.find((face) => face.sourceType !== SourceType.MachineLearning) ?? matches[0];

      if (match && !mlFaceIds.delete(match.id)) {
        embeddings.push({ faceId: match.id, embedding });
      } else if (!match) {
        const faceId = this.cryptoRepository.randomUUID();
        facesToAdd.push({ ...box, id: faceId, assetId: asset.id });
        embeddings.push({ faceId, embedding });
      }
    }
    const faceIdsToRemove = [...mlFaceIds];

    if (facesToAdd.length > 0 || faceIdsToRemove.length > 0 || embeddings.length > 0) {
      await this.personRepository.refreshFaces(facesToAdd, faceIdsToRemove, embeddings);
    }

    if (faceIdsToRemove.length > 0) {
      this.logger.log(`Removed ${faceIdsToRemove.length} faces below detection threshold in asset ${id}`);
    }

    if (facesToAdd.length > 0) {
      this.logger.log(`Detected ${facesToAdd.length} new faces in asset ${id}`);
      const jobs = facesToAdd.map((face) => ({ name: JobName.FacialRecognition, data: { id: face.id } }) as const);
      await this.jobRepository.queueAll([{ name: JobName.FacialRecognitionQueueAll, data: { force: false } }, ...jobs]);
    } else if (embeddings.length > 0) {
      this.logger.log(`Added ${embeddings.length} face embeddings for asset ${id}`);
    }

    // only a machine learning service that turns the image for faces that are not upright answers candidates
    // a candidate is kept in the coordinates of the image it was seen in, which an edit does not share with the asset
    const kept = candidates && edits.length === 0 ? candidates : [];
    await this.personRepository.replaceFaceCandidates(
      asset.id,
      kept.map(({ boundingBox, score, landmarks, angle }) => ({
        assetId: asset.id,
        imageWidth,
        imageHeight,
        boundingBoxX1: Math.round(boundingBox.x1),
        boundingBoxY1: Math.round(boundingBox.y1),
        boundingBoxX2: Math.round(boundingBox.x2),
        boundingBoxY2: Math.round(boundingBox.y2),
        score,
        landmarks: landmarks.flat(),
        angle,
      })),
    );

    // a detection that did not look for turned faces has removed the ones an earlier detection found by turning
    const now = new Date();
    await this.assetRepository.upsertJobStatus({
      assetId: asset.id,
      facesRecognizedAt: now,
      facesRotationCheckedAt: candidates ? now : null,
    });

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.FacialRecognitionQueueAll, queue: QueueName.FacialRecognition })
  async handleQueueRecognizeFaces({
    force,
    nightly,
    clusterGroupId,
  }: JobOf<JobName.FacialRecognitionQueueAll>): Promise<JobStatus> {
    const status = await this.queueRecognizeFaces({ force, nightly, clusterGroupId });

    // the queue runs one job at a time in order, so the suggestions are worked out once these faces are recognized
    // people named or merged during the day open up new questions even on a night without faces to recognize
    // they are queued here and not beside the nightly run, which would see them waiting and take itself for a repeat
    if (nightly || status === JobStatus.Success) {
      await this.jobRepository.queue({
        name: JobName.PersonSuggestionsQueueAll,
        data: { force: nightly ? true : force },
      });
    }

    return status;
  }

  private queueRecognizeFaces({
    force,
    nightly,
    clusterGroupId,
  }: JobOf<JobName.FacialRecognitionQueueAll>): Promise<JobStatus> {
    return this.databaseRepository.withLock(DatabaseLock.FacialRecognition, async () => {
      const { machineLearning } = await this.getConfig({ withCache: false });
      if (!isFacialRecognitionEnabled(machineLearning)) {
        return JobStatus.Skipped;
      }

      await this.jobRepository.waitForQueueCompletion(QueueName.ThumbnailGeneration, QueueName.FaceDetection);

      if (nightly) {
        const [state, latestFaceDate] = await Promise.all([
          this.systemMetadataRepository.get(SystemMetadataKey.FacialRecognitionState),
          this.personRepository.getLatestFaceDate(),
        ]);

        // compared as dates: the database writes its date in another format than the one the last run is stored in
        const lastRun = state?.lastRun ? new Date(state.lastRun) : undefined;
        const hasUnassignedFaces =
          !!lastRun && !!state?.facesUnassignedAt && new Date(state.facesUnassignedAt) >= lastRun;
        if (lastRun && latestFaceDate && lastRun > new Date(latestFaceDate) && !hasUnassignedFaces) {
          this.logger.debug(
            'Skipping facial recognition nightly since no face has been added or unassigned since the last run',
          );
          return JobStatus.Skipped;
        }
      }

      const { waiting } = await this.jobRepository.getJobCounts(QueueName.FacialRecognition);

      if (force) {
        await this.personRepository.unassignFaces({ clusterGroupId, sourceType: SourceType.MachineLearning });
        await this.handlePersonCleanup();
        await this.vacuum('asset_face', 'person');
      } else if (waiting) {
        this.logger.debug(
          `Skipping facial recognition queueing because ${waiting} job${waiting > 1 ? 's are' : ' is'} already queued`,
        );
        return JobStatus.Skipped;
      }

      await this.databaseRepository.prewarm(VectorIndex.Face);

      const lastRun = new Date().toISOString();

      const faces = this.personRepository.getAllFaces(
        force
          ? { clusterGroupId, sourceType: clusterGroupId ? SourceType.MachineLearning : undefined }
          : { personGroupId: null, clusterGroupId, sourceType: SourceType.MachineLearning },
      );
      for await (const batch of batched(faces)) {
        await this.jobRepository.queueAll(
          batch.map((face) => ({ name: JobName.FacialRecognition, data: { id: face.id, deferred: false } })),
        );
      }

      // faces can be unassigned while this one queues, so that date is read again and kept
      const state = await this.systemMetadataRepository.get(SystemMetadataKey.FacialRecognitionState);
      await this.systemMetadataRepository.set(SystemMetadataKey.FacialRecognitionState, { ...state, lastRun });

      return JobStatus.Success;
    });
  }

  @OnJob({ name: JobName.FacialRecognition, queue: QueueName.FacialRecognition })
  async handleRecognizeFaces({ id, deferred }: JobOf<JobName.FacialRecognition>): Promise<JobStatus> {
    return this.databaseRepository.withLock(DatabaseLock.FacialRecognition, async () => {
      const { machineLearning } = await this.getConfig({ withCache: true });
      if (!isFacialRecognitionEnabled(machineLearning)) {
        return JobStatus.Skipped;
      }

      const face = await this.personRepository.getFaceForFacialRecognitionJob(id);
      if (!face || !face.asset) {
        this.logger.warn(`Face ${id} not found`);
        return JobStatus.Failed;
      }

      if (face.sourceType !== SourceType.MachineLearning) {
        this.logger.warn(`Skipping face ${id} due to source ${face.sourceType}`);
        return JobStatus.Skipped;
      }

      if (!face.faceSearch?.embedding) {
        this.logger.warn(`Face ${id} does not have an embedding`);
        return JobStatus.Failed;
      }

      if (face.personGroupId) {
        this.logger.debug(`Face ${id} already has a person assigned`);
        return JobStatus.Skipped;
      }

      const { ownerId, clusterGroupId } = face.asset;
      const minBirthDate = new Date(face.asset.fileCreatedAt);
      const matches = await this.searchRepository.searchFaces({
        clusterGroupId,
        embedding: face.faceSearch.embedding,
        maxDistance: machineLearning.facialRecognition.maxDistance,
        numResults: machineLearning.facialRecognition.minFaces,
        minBirthDate,
      });

      // `matches` also includes the face itself
      if (machineLearning.facialRecognition.minFaces > 1 && matches.length <= 1) {
        this.logger.debug(`Face ${id} only matched the face itself, skipping`);
        return JobStatus.Skipped;
      }

      this.logger.debug(`Face ${id} has ${matches.length} matches`);

      const isCore =
        matches.length >= machineLearning.facialRecognition.minFaces &&
        face.asset.visibility === AssetVisibility.Timeline;
      if (!isCore && !deferred) {
        this.logger.debug(`Deferring non-core face ${id} for later processing`);
        await this.jobRepository.queue({ name: JobName.FacialRecognition, data: { id, deferred: true } });
        return JobStatus.Skipped;
      }

      // a face answered to be someone else is never matched to that person
      const different = new Set(await this.personSuggestionRepository.getDifferentPersonGroupIds(id));
      const isAllowed = (groupId: string | null): groupId is string => !!groupId && !different.has(groupId);

      let personGroupId = matches.find((match) => isAllowed(match.personGroupId))?.personGroupId ?? undefined;
      if (!personGroupId) {
        const [matchWithPerson] = await this.searchRepository.searchFaces({
          clusterGroupId,
          embedding: face.faceSearch.embedding,
          maxDistance: machineLearning.facialRecognition.maxDistance,
          numResults: 1,
          hasPerson: true,
          minBirthDate,
        });

        personGroupId = isAllowed(matchWithPerson?.personGroupId ?? null) ? matchWithPerson.personGroupId! : undefined;
      }

      const search = { clusterGroupId, embedding: face.faceSearch.embedding, minBirthDate };
      if (!personGroupId && isCore && (await this.canCreatePerson(face, matches, search, machineLearning))) {
        const group = await this.personRepository.createGroup(ownerId);
        personGroupId = group.id;
        this.logger.log(`Created person group ${personGroupId} for face ${id}`);
      }

      if (personGroupId) {
        const person = await this.personRepository.getByGroupId({ ownerId, personGroupId });
        if (person) {
          this.logger.debug(`Face ${id} matched person ${person.personGroupId}`);
        } else {
          await this.personRepository.create({ ownerId, faceAssetId: face.id, personGroupId });
          this.logger.log(`Created person for face ${id} in group ${personGroupId}`);
          await this.jobRepository.queue({
            name: JobName.PersonGenerateThumbnail,
            data: { ownerId, personGroupId },
          });
        }

        this.logger.debug(`Assigning face ${id} to person group ${personGroupId}`);
        await this.personRepository.reassignFaces({ faceIds: [id], newPersonGroupId: personGroupId });
      }

      return JobStatus.Success;
    });
  }

  /**
  A face of the preview image may always start a person. A face found only in a video frame may when that is allowed
  and the faces it matches are spread over enough assets: one video seen many times is no reason for a new person.
  */
  private async canCreatePerson(
    face: { frameTimestamp: number | null },
    matches: FaceSearchResult[],
    search: Pick<FaceEmbeddingSearch, 'clusterGroupId' | 'embedding' | 'minBirthDate'>,
    { facialRecognition, videoFrameAnalysis }: SystemConfig['machineLearning'],
  ): Promise<boolean> {
    if (face.frameTimestamp === null) {
      return true;
    }

    if (!videoFrameAnalysis.createPeople) {
      return false;
    }

    const { minFaces, maxDistance } = facialRecognition;
    const countAssets = (faces: FaceSearchResult[]) => new Set(faces.map(({ assetId }) => assetId)).size;
    if (countAssets(matches) >= minFaces) {
      return true;
    }

    // the closest faces can share an asset, so more of them are looked at before giving up
    const more = await this.searchRepository.searchFaces({
      ...search,
      maxDistance,
      numResults: minFaces * FRAME_PERSON_SEARCH_FACTOR,
    });

    return countAssets(more) >= minFaces;
  }

  @OnJob({ name: JobName.PersonFileMigration, queue: QueueName.Migration })
  async handlePersonMigration({ ownerId, personGroupId }: JobOf<JobName.PersonFileMigration>): Promise<JobStatus> {
    const person = await this.personRepository.getByGroupId({ ownerId, personGroupId });
    if (!person) {
      return JobStatus.Failed;
    }

    await this.storageCore.movePersonFile(person, PersonPathType.Face);

    return JobStatus.Success;
  }

  async mergePeople(auth: AuthDto, { ids }: MergePersonDto): Promise<BulkIdResponseDto[]> {
    if (ids.length < 2) {
      throw new BadRequestException('At least two people are required for merging');
    }

    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Cannot merge a person into themselves');
    }

    const allowed = await this.checkPersonAccess({
      auth,
      permission: Permission.PersonMerge,
      ids: ids.map((id) => ({ personGroupId: id, ownerId: auth.user.id })),
    });
    const allowedIds = new Set(allowed.values().map((item) => item.personGroupId));
    const results = new Map<string, BulkIdResponseDto>(
      ids.map((id) => [
        id,
        {
          id,
          success: false,
          error: allowedIds.has(id) ? BulkIdErrorReason.NOT_FOUND : BulkIdErrorReason.NO_PERMISSION,
        },
      ]),
    );

    const orderedIds = ids.filter((id) => allowedIds.has(id));
    const [targetId, ...sourceIds] = orderedIds;
    const people = targetId ? await this.personRepository.getForMergePerson(orderedIds) : [];
    const lookup = new Map(people.map((person) => [personKey(person), person]));
    const ownerIds = new Set([auth.user.id, ...people.map((person) => person.ownerId)]);
    const targets = new Map(
      people.filter((person) => person.personGroupId === targetId).map((person) => [person.ownerId, person]),
    );
    const merged: { ownerId: string; id: string }[] = [];
    const getSpecies = (id: string) => people.find((person) => person.personGroupId === id)?.species;
    const targetSpecies = targetId ? getSpecies(targetId) : undefined;

    if (targets.has(auth.user.id)) {
      results.set(targetId, { id: targetId, success: true });
    }

    for (const id of sourceIds) {
      const isOwn = lookup.has(personKey({ ownerId: auth.user.id, personGroupId: id }));
      if (isOwn && Boolean(getSpecies(id)) !== Boolean(targetSpecies)) {
        // a pet and a person are never the same one, a person that is a pet has to be marked as one first
        results.set(id, { id, success: false, error: BulkIdErrorReason.VALIDATION });
        continue;
      }

      for (const ownerId of ownerIds) {
        const isAuthUser = ownerId === auth.user.id;
        const source = lookup.get(personKey({ ownerId, personGroupId: id }));
        let target = targets.get(ownerId);
        if (!source) {
          continue;
        }

        // skip other users when there are conflicts
        if (!isAuthUser && target && ((target.name && source.name) || (target.birthDate && source.birthDate))) {
          continue;
        }

        // two people the owner answered to be different are never merged
        const [isDifferent] = await this.personSuggestionRepository.getPeopleDifferentFrom(ownerId, targetId, [id]);
        if (isDifferent) {
          this.logger.log(`Not merging ${source.name || id} for ${ownerId}: it was answered to be a different person`);
          if (isAuthUser) {
            results.set(id, { id, success: false, error: BulkIdErrorReason.VALIDATION });
          }
          continue;
        }

        try {
          if (!target) {
            // user has no person in the target group yet, so this one is updated to it
            targets.set(
              ownerId,
              await this.personRepository.updateGroupId({ ownerId, oldPersonGroupId: id, newPersonGroupId: targetId }),
            );
            await this.personSuggestionRepository.moveToPerson(ownerId, id, targetId);
            merged.push({ ownerId, id });
            continue;
          }

          const changes = omitBy(
            {
              name: source.name && !target.name ? source.name : undefined,
              birthDate: source.birthDate && !target.birthDate ? source.birthDate : undefined,
            },
            isUndefined,
          );
          if (Object.keys(changes).length > 0) {
            target = await this.personRepository.update({ ownerId, personGroupId: targetId, ...changes });
            targets.set(ownerId, target);
          }

          await this.personRepository.reassignFaces({ oldPersonGroupId: id, newPersonGroupId: targetId, ownerId });
          await this.personSuggestionRepository.moveToPerson(ownerId, id, targetId);
          await this.removeAllPersonGroups([id], ownerId);
          merged.push({ ownerId, id });
          this.logger.log(`Merged ${source.name || id} into ${target.name || targetId}`);

          if (isAuthUser) {
            results.set(id, { id, success: true });
          }
        } catch (error: any) {
          this.logger.error(`Unable to merge ${id} into ${targetId}: ${error}`, error?.stack);
          if (isAuthUser) {
            results.set(id, { id, success: false, error: BulkIdErrorReason.UNKNOWN });
          }
        }
      }
    }

    if (merged.length > 0) {
      // the merged people may both have been marked on one asset
      await this.personRepository.deleteDuplicateWholeAssetFaces(targetId);

      if (targetSpecies) {
        await this.petRepository.setSpecies(targetId, targetSpecies);
      }
    }

    for (const { ownerId, id } of merged) {
      // workflow steps set up with a merged person keep working with the person it became
      await this.workflowRepository.replacePersonInSteps(ownerId, id, targetId);
    }

    await this.personRepository.deleteEmptyGroups();

    if (merged.length > 0) {
      this.resourceRepository.send({ userIds: [...ownerIds], changed: [Resource.people(), Resource.searchPerson()] });
      this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.faces()] });
    }

    for (const [ownerId, people] of Map.groupBy(merged, ({ ownerId }) => ownerId)) {
      this.resourceRepository.send({ userIds: [ownerId], deleted: people.map(({ id }) => Resource.person({ id })) });
    }

    return results.values().toArray();
  }

  private findOrFail(auth: AuthDto, personGroupId: string) {
    return findOrFail(() => this.personRepository.getByGroupId({ ownerId: auth.user.id, personGroupId }), 'Person');
  }

  private async getOwnerIds(personGroupIds: string[]) {
    const people = await this.personRepository.getForMergePerson(personGroupIds);
    return people.map(({ ownerId }) => ownerId);
  }

  // TODO return a asset face response
  async createFace(auth: AuthDto, dto: AssetFaceCreateDto): Promise<void> {
    await Promise.all([
      this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [dto.assetId] }),
      this.requirePersonAccess({
        auth,
        permission: Permission.PersonRead,
        ids: [{ personGroupId: dto.personId, ownerId: auth.user.id }],
      }),
    ]);

    const [asset, person] = await Promise.all([
      this.assetRepository.getById(dto.assetId, { edits: true, exifInfo: true }),
      this.findOrFail(auth, dto.personId),
    ]);

    if (!asset) {
      throw new NotFoundException('Asset not found');
    }

    const { frameTimestamp } = dto;
    if (frameTimestamp !== undefined) {
      if (asset.type !== AssetType.Video) {
        throw new BadRequestException('A frame timestamp can only be set for a video');
      }

      if (asset.duration && frameTimestamp > asset.duration) {
        throw new BadRequestException('Frame timestamp is past the end of the video');
      }
    }

    // a frame face is stored in the space of the frame decoded from the original video, like the faces the video
    // frame analysis finds, so edits are not undone for it
    const edits = frameTimestamp === undefined ? asset.edits || [] : [];
    if (
      edits.length > 0 &&
      (!asset.width || !asset.height || !asset.exifInfo?.exifImageWidth || !asset.exifInfo?.exifImageHeight)
    ) {
      throw new BadRequestException('Asset does not have valid dimensions');
    }

    const box = inverseTransformFaceBoundingBox(
      {
        boundingBoxX1: dto.x,
        boundingBoxY1: dto.y,
        boundingBoxX2: dto.x + dto.width,
        boundingBoxY2: dto.y + dto.height,
        imageWidth: dto.imageWidth,
        imageHeight: dto.imageHeight,
      },
      edits,
      {
        editedDimensions: { width: asset.width ?? 0, height: asset.height ?? 0 },
        originalDimensions: asset.exifInfo ? getDimensions(asset.exifInfo) : { width: 0, height: 0 },
      },
    );

    const face = {
      ...box,
      personGroupId: person.personGroupId,
      assetId: dto.assetId,
      sourceType: SourceType.Manual,
      frameTimestamp,
    };

    if (dto.embedding) {
      // with an embedding, other faces of the person can be recognized by this one
      const faceId = this.cryptoRepository.randomUUID();
      await this.personRepository.refreshFaces(
        [{ id: faceId, ...face }],
        [],
        [{ faceId, embedding: JSON.stringify(dto.embedding) }],
      );
    } else {
      await this.personRepository.createAssetFace(face);
    }

    if (!person.faceAssetId) {
      await this.createNewFeaturePhoto([person]);
    }

    this.resourceRepository.send({
      userIds: await this.getOwnerIds([person.personGroupId]),
      changed: [Resource.person({ id: person.personGroupId })],
    });
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.faces()] });
  }

  /**
  Marks assets as having a person in them without a location in the picture: close-ups, backs of heads and videos,
  which have no face box to draw. Each asset gets a manual face covering the whole asset, flagged as a whole-asset
  mark, unless the person is already on it in any way (a detected face, a drawn box or an earlier mark).
  Access as for createFace: the caller's own person (read is enough, like drawing a face box) and owned assets.
  */
  async addToAssets(auth: AuthDto, personGroupId: string, { ids }: BulkIdsDto): Promise<BulkIdResponseDto[]> {
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonRead,
      ids: [{ personGroupId, ownerId: auth.user.id }],
    });
    const person = await this.findOrFail(auth, personGroupId);

    const allowedIds = await this.checkAccess({ auth, permission: Permission.AssetUpdate, ids });
    const found = await this.personRepository.getAssetsForWholeAssetFaces([...allowedIds]);
    const assets = new Map(found.map((asset) => [asset.id, asset]));
    const faces = await this.personRepository.getFacesByIds(
      [...allowedIds].map((assetId) => ({ assetId, personGroupId })),
      { viewingUserId: auth.user.id },
    );
    const present = new Set(faces.map(({ assetId }) => assetId));

    const results: BulkIdResponseDto[] = [];
    const newFaces: Insertable<AssetFaceTable>[] = [];
    for (const id of ids) {
      if (!allowedIds.has(id)) {
        results.push({ id, success: false, error: BulkIdErrorReason.NO_PERMISSION });
        continue;
      }

      const asset = assets.get(id);
      if (!asset) {
        results.push({ id, success: false, error: BulkIdErrorReason.NOT_FOUND });
        continue;
      }

      if (asset.type !== AssetType.Image && asset.type !== AssetType.Video) {
        results.push({ id, success: false, error: BulkIdErrorReason.VALIDATION });
        continue;
      }

      if (present.has(id)) {
        results.push({ id, success: false, error: BulkIdErrorReason.DUPLICATE });
        continue;
      }

      const { width, height } = getWholeAssetDimensions(asset);
      newFaces.push({
        assetId: id,
        personGroupId: person.personGroupId,
        imageWidth: width,
        imageHeight: height,
        boundingBoxX1: 0,
        boundingBoxY1: 0,
        boundingBoxX2: width,
        boundingBoxY2: height,
        sourceType: SourceType.Manual,
        isWholeAsset: true,
      });
      present.add(id);
      results.push({ id, success: true });
    }

    if (newFaces.length === 0) {
      return results;
    }

    await this.personRepository.createAssetFaces(newFaces);

    if (!person.faceAssetId) {
      await this.createNewFeaturePhoto([person]);
    }

    this.resourceRepository.send({
      userIds: await this.getOwnerIds([person.personGroupId]),
      changed: [Resource.person({ id: person.personGroupId })],
    });
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.faces()] });

    return results;
  }

  /**
  Takes a person off assets by removing their whole-asset marks. A face of the person that is located in the picture
  (detected, or drawn in the face editor) stays: that asset is reported as a validation error, and the person has to
  be taken off that face in the face editor. An asset without the person is reported as not found.
  Access as for addToAssets.
  */
  async removeFromAssets(auth: AuthDto, personGroupId: string, { ids }: BulkIdsDto): Promise<BulkIdResponseDto[]> {
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonRead,
      ids: [{ personGroupId, ownerId: auth.user.id }],
    });
    const person = await this.findOrFail(auth, personGroupId);

    const allowedIds = await this.checkAccess({ auth, permission: Permission.AssetUpdate, ids });
    const faces = await this.personRepository.getFacesByIds(
      [...allowedIds].map((assetId) => ({ assetId, personGroupId })),
      { viewingUserId: auth.user.id },
    );
    const facesByAsset = Map.groupBy(faces, ({ assetId }) => assetId);

    const results: BulkIdResponseDto[] = [];
    const markIds: string[] = [];
    const handled = new Set<string>();
    for (const id of ids) {
      if (!allowedIds.has(id)) {
        results.push({ id, success: false, error: BulkIdErrorReason.NO_PERMISSION });
        continue;
      }

      const assetFaces = handled.has(id) ? [] : (facesByAsset.get(id) ?? []);
      handled.add(id);
      if (assetFaces.length === 0) {
        results.push({ id, success: false, error: BulkIdErrorReason.NOT_FOUND });
        continue;
      }

      markIds.push(...assetFaces.filter(({ isWholeAsset }) => isWholeAsset).map((face) => face.id));
      const located = assetFaces.some(({ isWholeAsset }) => !isWholeAsset);
      results.push(located ? { id, success: false, error: BulkIdErrorReason.VALIDATION } : { id, success: true });
    }

    if (markIds.length === 0) {
      return results;
    }

    await this.personRepository.deleteAssetFaces(markIds);

    if (person.faceAssetId && markIds.includes(person.faceAssetId)) {
      await this.createNewFeaturePhoto([person]);
    }

    this.resourceRepository.send({
      userIds: await this.getOwnerIds([person.personGroupId]),
      changed: [Resource.person({ id: person.personGroupId })],
    });
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.faces()] });

    return results;
  }

  /**
  Takes a person off assets without deleting the faces: their faces there (in the picture and in video frames) lose
  the person and wait for the next facial recognition run, their whole-asset marks are deleted. Nothing is remembered
  about who the faces were, so recognition may match them to the same person again. A person left without any face on
  any asset of their owner is deleted. Only the caller's own assets and the caller's own person are changed.
  */
  async unassignFaces(auth: AuthDto, personGroupId: string, { ids }: BulkIdsDto): Promise<PersonUnassignResponseDto> {
    const ownerId = auth.user.id;
    await this.requirePersonAccess({ auth, permission: Permission.PersonUpdate, ids: [{ personGroupId, ownerId }] });
    const person = await this.findOrFail(auth, personGroupId);

    const allowedIds = await this.checkAccess({ auth, permission: Permission.AssetUpdate, ids });
    const faces =
      allowedIds.size === 0
        ? []
        : await this.personRepository.unassignPersonFaces({ ownerId, personGroupId }, [...allowedIds]);

    const pending = new Set(faces.map(({ assetId }) => assetId));
    const results = ids.map((id): BulkIdResponseDto => {
      if (!allowedIds.has(id)) {
        return { id, success: false, error: BulkIdErrorReason.NO_PERMISSION };
      }
      return pending.delete(id) ? { id, success: true } : { id, success: false, error: BulkIdErrorReason.NOT_FOUND };
    });

    if (faces.length === 0) {
      return { results, personDeleted: false, unmatchableFaces: 0 };
    }

    const located = faces.filter(({ isWholeAsset }) => !isWholeAsset);
    const unmatchableFaces = located.filter(({ sourceType }) => sourceType !== SourceType.MachineLearning).length;
    if (located.length > unmatchableFaces) {
      // the nightly run is skipped while there is nothing new, and these faces are not new
      const state = await this.systemMetadataRepository.get(SystemMetadataKey.FacialRecognitionState);
      await this.systemMetadataRepository.set(SystemMetadataKey.FacialRecognitionState, {
        ...state,
        facesUnassignedAt: new Date().toISOString(),
      });
    }

    const personDeleted = !(await this.personRepository.hasFaces({ ownerId, personGroupId }));
    if (personDeleted) {
      // faces hidden by an edit of their asset do not keep a person, and must not come back pointing at a deleted one
      await this.personRepository.unassignPersonFaces({ ownerId, personGroupId });
      await this.deleteAll(auth, { ids: [personGroupId] });
    } else {
      if (person.faceAssetId && faces.some(({ id }) => id === person.faceAssetId)) {
        await this.createNewFeaturePhoto([person]);
      }

      this.resourceRepository.send({
        userIds: await this.getOwnerIds([personGroupId]),
        changed: [Resource.person({ id: personGroupId })],
      });
    }
    this.resourceRepository.send({ userIds: [ownerId], changed: [Resource.faces()] });

    return { results, personDeleted, unmatchableFaces };
  }

  async getAssetCounts(auth: AuthDto, { assetIds }: PersonAssetCountsDto): Promise<PersonAssetCountResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: assetIds });
    const counts = await this.personRepository.getAssetCounts(auth.user.id, assetIds);
    return counts.map(({ personGroupId, count, removableCount }) => ({
      personId: personGroupId,
      count,
      removableCount,
    }));
  }

  async deleteFace(auth: AuthDto, id: string, dto: AssetFaceDeleteDto): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.FaceDelete, ids: [id] });

    const face = await this.personRepository.getFaceForFacialRecognitionJob(id);
    await (dto.force ? this.personRepository.deleteAssetFace(id) : this.personRepository.softDeleteAssetFaces(id));
    if (!face) {
      return;
    }

    if (face.personGroupId) {
      this.resourceRepository.send({
        userIds: await this.getOwnerIds([face.personGroupId]),
        changed: [Resource.person({ id: face.personGroupId })],
      });
    }
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.faces()] });
  }

  async getUsersForPeople(auth: AuthDto, dto: PersonUsersSearchDto): Promise<PersonUsersResponseDto> {
    const sharedUsers = await this.personUserRepository.searchPeopleUsers(auth.user.id, dto);

    return mapPersonUsers(sharedUsers);
  }

  async upsertPeopleUsers(auth: AuthDto, dto: PeopleUsersUpsertDto) {
    if (dto.sharedWithIds.includes(auth.user.id)) {
      throw new BadRequestException('Cannot share a person with yourself');
    }

    if (dto.personIds) {
      await this.requirePersonAccess({
        auth,
        permission: Permission.PersonUpdate,
        ids: dto.personIds.map((item) => ({ personGroupId: item, ownerId: auth.user.id })),
      });
    }

    const user = await findOrFail(() => this.userRepository.get(auth.user.id, {}), 'User');
    const clusterGroupUsers = await this.clusterGroupRepository.getUsers({
      clusterGroupId: user.clusterGroupId,
      userId: user.id,
    });
    const clusterGroupUserIds = new Set(clusterGroupUsers.map(({ id }) => id));

    for (const sharedWithId of dto.sharedWithIds) {
      if (!clusterGroupUserIds.has(sharedWithId)) {
        throw new BadRequestException('All users must be in the same cluster group');
      }
    }

    const sharedById = auth.user.id;

    let shares: { sharedById: string; sharedWithId: string }[];
    if (dto.personIds) {
      const items: Insertable<PersonUserTable>[] = [];
      for (const sharedWithId of dto.sharedWithIds) {
        for (const personGroupId of dto.personIds) {
          items.push({ personGroupId, sharedById, sharedWithId, role: dto.role });
        }
      }

      shares = await this.personUserRepository.createAll(items);
    } else {
      shares = await this.personUserRepository.createAllForOwner({
        ownerId: sharedById,
        sharedWithIds: dto.sharedWithIds,
        role: dto.role,
      });
    }

    if (shares.length > 0) {
      this.resourceRepository.send({
        userIds: shares.flatMap((share) => [share.sharedById, share.sharedWithId]),
        changed: [Resource.people(), Resource.searchPerson()],
      });
    }
  }

  async removeUsersFromPeople(auth: AuthDto, dto: PersonUsersDeleteDto) {
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonUpdate,
      ids: dto.map((item) => ({ personGroupId: item.personId, ownerId: item.sharedById ?? auth.user.id })),
    });

    const removedKeys = new Set(dto.map((item) => shareKey(item)));
    const shares = await this.personUserRepository.searchPeopleUsers(auth.user.id, {
      direction: SharingDirection.SharedBy,
    });
    const removedUserIds = shares
      .filter((share) => removedKeys.has(shareKey(share)))
      .map(({ sharedWithId }) => sharedWithId);

    await this.personUserRepository.deleteAll(auth.user.id, dto);
    if (removedUserIds.length > 0) {
      this.resourceRepository.send({
        userIds: [auth.user.id, ...removedUserIds],
        changed: [Resource.people(), Resource.searchPerson()],
      });
    }
  }

  private vacuum(...tables: (keyof DB)[]): Promise<unknown> {
    return Promise.all(
      tables.map((table) =>
        this.databaseRepository
          .vacuum({ analyze: true, table })
          .then(() => this.databaseRepository.reindex(table, { concurrently: true })),
      ),
    );
  }
}
