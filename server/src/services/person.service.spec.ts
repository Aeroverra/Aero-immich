import { BadRequestException, NotFoundException } from '@nestjs/common';
import { BulkIdErrorReason } from 'src/dtos/asset-ids.response.dto.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetEditAction } from 'src/dtos/editing.dto.js';
import { PeopleUsersUpsertType, PersonUserRole, mapFaces, mapPerson } from 'src/dtos/person.dto.js';
import {
  AssetFileType,
  AssetType,
  CacheControl,
  ImageFormat,
  JobName,
  JobStatus,
  SharingDirection,
  SourceType,
  SystemMetadataKey,
  ViewAccess,
  ViewPrivateAssets,
} from 'src/enum.js';
import { Resource } from 'src/resource-paths.js';
import { PersonService } from 'src/services/person.service.js';
import type { Bitmap } from 'src/types.js';
import { ImmichFileResponse } from 'src/utils/file.js';
import { AssetFaceFactory } from 'test/factories/asset-face.factory.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { PartnerFactory } from 'test/factories/partner.factory.js';
import { PersonGroupFactory } from 'test/factories/person-group.factory.js';
import { PersonFactory } from 'test/factories/person.factory.js';
import { UserFactory } from 'test/factories/user.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { systemConfigStub } from 'test/fixtures/system-config.stub.js';
import {
  getAsDetectedFace,
  getDehydrated,
  getForAsset,
  getForAssetFace,
  getForDetectedFaces,
  getForFaceSearch,
  getForFacialRecognitionJob,
  getForPartner,
} from 'test/mappers.js';
import { newDate, newUuid, newUuidV7 } from 'test/small.factory.js';
import { ServiceMocks, expectResourceEvents, makeStream, newTestService } from 'test/utils.js';

const PERSON_READ_ROLES = [PersonUserRole.Read, PersonUserRole.Write, PersonUserRole.Admin];
const PERSON_WRITE_ROLES = [PersonUserRole.Write, PersonUserRole.Admin];

const newPersonUser = (role = PersonUserRole.Read, user = UserFactory.create()) => ({ ...user, role });

const newPersonShare = (dto: { personId: string; sharedById: string; sharedWithId: string }) => ({
  ...dto,
  role: PersonUserRole.Read,
  sharedBy: getDehydrated(UserFactory.create({ id: dto.sharedById })),
  sharedWith: getDehydrated(UserFactory.create({ id: dto.sharedWithId })),
});

/** The asset columns a whole-asset face is sized from */
const forFaces = (
  asset: { id: string; type: AssetType; width?: number | null; height?: number | null },
  exif: { exifImageWidth?: number | null; exifImageHeight?: number | null; orientation?: string | null } = {},
) => ({
  id: asset.id,
  type: asset.type,
  width: asset.width ?? null,
  height: asset.height ?? null,
  exifImageWidth: exif.exifImageWidth ?? null,
  exifImageHeight: exif.exifImageHeight ?? null,
  orientation: exif.orientation ?? null,
});

const wholeFace = (assetId: string, personGroupId: string, width: number, height: number) => ({
  assetId,
  personGroupId,
  imageWidth: width,
  imageHeight: height,
  boundingBoxX1: 0,
  boundingBoxY1: 0,
  boundingBoxX2: width,
  boundingBoxY2: height,
  sourceType: SourceType.Manual,
  isWholeAsset: true,
});

/** a person of the caller with a feature photo (and maybe one shared with them) for the hidden feature photo tests */
const setupHiddenThumbnail = (mocks: ServiceMocks, auth: AuthDto, sharedThumbnailPath: string | null = null) => {
  const personGroupId = 'person-group-1';
  mocks.access.person.checkAccess.mockResolvedValue(new Set([{ personGroupId, ownerId: auth.user.id }]));
  mocks.person.getForThumbnail.mockResolvedValue({ thumbnailPath: '/data/thumbs/person.webp', sharedThumbnailPath });
  return personGroupId;
};

const unassignedFace = (assetId: string, sourceType = SourceType.MachineLearning, isWholeAsset = false) => ({
  id: newUuid(),
  assetId,
  sourceType,
  isWholeAsset,
});

describe(PersonService.name, () => {
  let sut: PersonService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(PersonService));
    mocks.workflow.replacePersonInSteps.mockResolvedValue();
  });

  it('should be defined', () => {
    expect(sut).toBeDefined();
  });

  describe('getAll', () => {
    it('should get all hidden and visible people with thumbnails', async () => {
      const auth = AuthFactory.create();
      const [person, hiddenPerson] = [PersonFactory.create(), PersonFactory.create({ isHidden: true })];

      mocks.person.getAllForUser.mockResolvedValue({
        items: [getDehydrated({ ...person, faceCount: 3 }), getDehydrated({ ...hiddenPerson, faceCount: 3 })],
        hasNextPage: false,
        total: 2,
        hidden: 1,
      });
      mocks.partner.getAll.mockResolvedValue([]);
      await expect(sut.getAll(auth, { withHidden: true, page: 1, size: 10 })).resolves.toEqual({
        hasNextPage: false,
        total: 2,
        hidden: 1,
        people: [
          expect.objectContaining({ id: person.personGroupId, isHidden: false }),
          expect.objectContaining({
            id: hiddenPerson.personGroupId,
            isHidden: true,
          }),
        ],
      });
      expect(mocks.person.getAllForUser).toHaveBeenCalledWith(
        { skip: 0, take: 10 },
        auth.user.id,
        { privateMode: false, userId: auth.user.id },
        {
          withHidden: true,
          partnerIds: [],
        },
      );
    });

    it('should get all visible people and favorites should be first in the array', async () => {
      const auth = AuthFactory.create();
      const [isFavorite, person] = [PersonFactory.create({ isFavorite: true }), PersonFactory.create()];

      mocks.person.getAllForUser.mockResolvedValue({
        items: [getDehydrated({ ...isFavorite, faceCount: 3 }), getDehydrated({ ...person, faceCount: 3 })],
        hasNextPage: false,
        total: 2,
        hidden: 1,
      });
      mocks.partner.getAll.mockResolvedValue([]);
      await expect(sut.getAll(auth, { withHidden: false, page: 1, size: 10 })).resolves.toEqual({
        hasNextPage: false,
        total: 2,
        hidden: 1,
        people: [
          expect.objectContaining({
            id: isFavorite.personGroupId,
            isFavorite: true,
          }),
          expect.objectContaining({ id: person.personGroupId, isFavorite: false }),
        ],
      });
      expect(mocks.person.getAllForUser).toHaveBeenCalledWith(
        { skip: 0, take: 10 },
        auth.user.id,
        { privateMode: false, userId: auth.user.id },
        {
          withHidden: false,
          partnerIds: [],
        },
      );
    });

    it('should pass the closest person to the query', async () => {
      const auth = AuthFactory.create();
      const closestPersonId = newUuid();

      mocks.person.getAllForUser.mockResolvedValue({ items: [], hasNextPage: false, total: 0, hidden: 0 });
      mocks.partner.getAll.mockResolvedValue([]);
      await expect(sut.getAll(auth, { closestPersonId, page: 1, size: 10 })).resolves.toEqual({
        people: [],
        hasNextPage: false,
        total: 0,
        hidden: 0,
      });
      expect(mocks.person.getAllForUser).toHaveBeenCalledWith(
        { skip: 0, take: 10 },
        auth.user.id,
        { privateMode: false, userId: auth.user.id },
        {
          withHidden: false,
          partnerIds: [],
          closestPersonId,
        },
      );
    });
  });

  describe('getById', () => {
    it('should require person.read permission', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      mocks.person.getByGroupId.mockResolvedValue(person);
      await expect(sut.getById(auth, person.personGroupId)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(
        auth.user.id,
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
        PERSON_READ_ROLES,
      );
    });

    it('should throw a bad request when person is not found', async () => {
      const auth = AuthFactory.create();
      const ids = [{ personGroupId: 'unknown', ownerId: auth.user.id }];

      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));
      await expect(sut.getById(auth, 'unknown')).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_READ_ROLES);
    });

    it('should get a person by id', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));
      mocks.person.getByGroupId.mockResolvedValue(person);
      await expect(sut.getById(auth, person.personGroupId)).resolves.toEqual(
        expect.objectContaining({ id: person.personGroupId }),
      );
      expect(mocks.person.getByGroupId).toHaveBeenCalledWith({
        ownerId: auth.user.id,
        personGroupId: person.personGroupId,
      });
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_READ_ROLES);
    });
  });

  describe('getThumbnail', () => {
    it('should require person.read permission', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      mocks.person.getForThumbnail.mockResolvedValue({
        thumbnailPath: person.thumbnailPath,
        sharedThumbnailPath: null,
      });
      await expect(sut.getThumbnail(auth, person.personGroupId)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.storage.createReadStream).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(
        auth.user.id,
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
        PERSON_READ_ROLES,
      );
    });

    it('should throw an error when personId is invalid', async () => {
      const auth = AuthFactory.create();
      const ids = [{ personGroupId: 'unknown', ownerId: auth.user.id }];

      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));
      mocks.person.getForThumbnail.mockResolvedValue(undefined);
      await expect(sut.getThumbnail(auth, 'unknown')).rejects.toBeInstanceOf(NotFoundException);
      expect(mocks.storage.createReadStream).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_READ_ROLES);
    });

    it('should serve a placeholder when person has no thumbnail', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ thumbnailPath: '' });
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.person.getForThumbnail.mockResolvedValue({ thumbnailPath: '', sharedThumbnailPath: null });
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));
      const bitmap = { width: 250, height: 250, isTransparent: false, [Symbol.dispose]: () => {} } as Bitmap;
      mocks.media.decodeImage.mockResolvedValue(bitmap);
      const response = await sut.getThumbnail(auth, person.personGroupId);

      expect(response.path).toMatch(/[/\\]\.person-placeholder[/\\]placeholder\.webp$/);
      expect(response.contentType).toBe('image/webp');
      expect(response.cacheControl).toBe(CacheControl.PrivateWithoutCache);
      expect(mocks.media.decodeImage).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.objectContaining({ strict: true }),
      );
      expect(mocks.media.generateThumbnail).toHaveBeenCalledWith(
        bitmap,
        expect.objectContaining({ format: ImageFormat.Webp, size: 250 }),
        `${response.path}.random-uuid.tmp`,
      );
      expect(mocks.storage.rename).toHaveBeenCalledWith(`${response.path}.random-uuid.tmp`, response.path);
      expect(mocks.person.getVisibleFaceForThumbnail).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_READ_ROLES);
    });

    it('should serve the thumbnail', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.person.getForThumbnail.mockResolvedValue({
        thumbnailPath: person.thumbnailPath,
        sharedThumbnailPath: null,
      });
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));
      await expect(sut.getThumbnail(auth, person.personGroupId)).resolves.toEqual(
        new ImmichFileResponse({
          path: person.thumbnailPath,
          contentType: 'image/jpeg',
          cacheControl: CacheControl.PrivateWithoutCache,
        }),
      );
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_READ_ROLES);
    });

    it('should fall back to a shared thumbnail', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.person.getForThumbnail.mockResolvedValue({
        thumbnailPath: '',
        sharedThumbnailPath: person.thumbnailPath,
      });
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));
      await expect(sut.getThumbnail(auth, person.personGroupId)).resolves.toEqual(
        new ImmichFileResponse({
          path: person.thumbnailPath,
          contentType: 'image/jpeg',
          cacheControl: CacheControl.PrivateWithoutCache,
        }),
      );
    });

    describe('when the feature photo is hidden', () => {
      const visibleFace = {
        id: 'face-1',
        updatedAt: new Date('2026-10-01T00:00:00.000Z'),
        x1: 100,
        y1: 100,
        x2: 200,
        y2: 200,
        oldWidth: 1000,
        oldHeight: 1000,
        type: AssetType.Image,
        originalPath: '/data/library/photo.jpg',
        previewPath: '/data/thumbs/photo-preview.jpeg',
        exifOrientation: null,
        frameTimestamp: null,
        videoStream: null,
        edits: [],
      };

      const hiddenView = {
        id: 'view-1',
        ownerId: 'user-1',
        access: ViewAccess.Open,
        includeAll: true,
        includeUntagged: false,
        includeTagIds: [],
        excludeTagIds: ['tag-nsfw'],
        privateAssets: ViewPrivateAssets.Unlocked,
      };

      const bitmap = { width: 1000, height: 1000, isTransparent: false, [Symbol.dispose]: () => {} } as Bitmap;

      beforeEach(() => {
        mocks.media.decodeImage.mockResolvedValue(bitmap);
      });

      it('should cut the best visible face outside private mode', async () => {
        const auth = AuthFactory.from().session().build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);

        mocks.person.isCoverAssetPrivate.mockResolvedValue(true);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue(visibleFace);
        mocks.storage.readdir.mockResolvedValue(['face-1-1.webp', 'face-2-5.webp', 'face-1-1.webp.x.tmp']);

        const response = await sut.getThumbnail(auth, personGroupId);

        expect(response.path).toMatch(
          new RegExp(String.raw`[/\\]\.${personGroupId}[/\\]face-1-${visibleFace.updatedAt.getTime()}\.webp$`),
        );
        expect(response.contentType).toBe('image/webp');
        expect(mocks.person.getForThumbnail).toHaveBeenCalledWith({ ownerId: auth.user.id, personGroupId }, null);
        expect(mocks.person.getVisibleFaceForThumbnail).toHaveBeenCalledWith(
          { ownerId: auth.user.id, personGroupId },
          { privateMode: false, userId: auth.user.id },
        );
        expect(mocks.media.decodeImage).toHaveBeenCalledWith(visibleFace.originalPath, expect.any(Object));
        expect(mocks.media.generateThumbnail).toHaveBeenCalledWith(
          bitmap,
          expect.objectContaining({
            format: ImageFormat.Webp,
            size: 250,
            edits: [{ action: AssetEditAction.Crop, parameters: { x: 95, y: 95, width: 110, height: 110 } }],
          }),
          `${response.path}.random-uuid.tmp`,
        );
        expect(mocks.storage.rename).toHaveBeenCalledWith(`${response.path}.random-uuid.tmp`, response.path);
        // the earlier cut of the same face goes; other faces and cuts in progress stay
        expect(mocks.storage.unlink).toHaveBeenCalledTimes(1);
        expect(mocks.storage.unlink).toHaveBeenCalledWith(expect.stringMatching(/face-1-1\.webp$/));
      });

      it('should cut the face from its frame for a video frame face', async () => {
        const auth = AuthFactory.from().session().build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);
        const videoStream = {
          index: 0,
          height: 1080,
          width: 1920,
          rotation: 0,
          codecName: 'h264',
          profile: null,
          level: null,
          frameCount: 100,
          frameRate: 30,
          timeBase: 1 / 30,
          bitrate: 0,
          pixelFormat: 'yuv420p',
          colorPrimaries: null,
          colorSpace: null,
          colorTransfer: null,
          dvProfile: null,
          dvLevel: null,
          dvBlSignalCompatibilityId: null,
          bitsPerSample: null,
        } as any;

        mocks.person.isCoverAssetPrivate.mockResolvedValue(true);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue({
          ...visibleFace,
          type: AssetType.Video,
          frameTimestamp: 12.5,
          videoStream,
        });
        mocks.media.extractVideoFrame.mockResolvedValue(Buffer.from('frame'));
        mocks.storage.readdir.mockResolvedValue([]);

        await sut.getThumbnail(auth, personGroupId);

        expect(mocks.media.extractVideoFrame).toHaveBeenCalledWith(visibleFace.originalPath, expect.any(Object));
        expect(mocks.media.decodeImage).toHaveBeenCalledWith(Buffer.from('frame'), expect.any(Object));
      });

      it('should apply the rotate and mirror edits of the asset after the crop', async () => {
        const auth = AuthFactory.from().session().build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);
        const rotate = { action: AssetEditAction.Rotate, parameters: { angle: 90 } };

        mocks.person.isCoverAssetPrivate.mockResolvedValue(true);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue({
          ...visibleFace,
          edits: [{ action: AssetEditAction.Crop, parameters: { x: 0, y: 0, width: 10, height: 10 } }, rotate] as any,
        });
        mocks.storage.readdir.mockResolvedValue([]);

        await sut.getThumbnail(auth, personGroupId);

        expect(mocks.media.generateThumbnail).toHaveBeenCalledWith(
          bitmap,
          expect.objectContaining({
            edits: [{ action: AssetEditAction.Crop, parameters: { x: 95, y: 95, width: 110, height: 110 } }, rotate],
          }),
          expect.any(String),
        );
      });

      it('should cut the middle square of a whole-asset mark when the person is only marked', async () => {
        const auth = AuthFactory.from().session().build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);
        const wide = { width: 2000, height: 1000, isTransparent: false, [Symbol.dispose]: () => {} } as Bitmap;

        // a mark covers its whole picture, so the cut is the biggest square in the middle (as for a mark feature photo)
        mocks.person.isCoverAssetPrivate.mockResolvedValue(true);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue({
          ...visibleFace,
          x1: 0,
          y1: 0,
          x2: 1000,
          y2: 500,
          oldWidth: 1000,
          oldHeight: 500,
        });
        mocks.media.decodeImage.mockResolvedValue(wide);
        mocks.storage.readdir.mockResolvedValue([]);

        await sut.getThumbnail(auth, personGroupId);

        expect(mocks.media.generateThumbnail).toHaveBeenCalledWith(
          wide,
          expect.objectContaining({
            edits: [{ action: AssetEditAction.Crop, parameters: { x: 501, y: 1, width: 998, height: 998 } }],
          }),
          expect.any(String),
        );
      });

      it('should use the face on the asset it is shown with', async () => {
        const auth = AuthFactory.from().session({ view: hiddenView }).build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);

        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
        mocks.person.isCoverAssetPrivate.mockResolvedValue(false);
        mocks.person.isCoverAssetInView.mockResolvedValue(false);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue(visibleFace);
        mocks.storage.readdir.mockResolvedValue([]);

        const response = await sut.getThumbnail(auth, personGroupId, { assetId: 'asset-1' });

        expect(response.path).toMatch(/face-1-\d+\.webp$/);
        expect(mocks.person.getForThumbnail).toHaveBeenCalledWith({ ownerId: auth.user.id, personGroupId }, hiddenView);
        expect(mocks.person.getVisibleFaceForThumbnail).toHaveBeenCalledTimes(1);
        expect(mocks.person.getVisibleFaceForThumbnail).toHaveBeenCalledWith(
          { ownerId: auth.user.id, personGroupId },
          { privateMode: false, userId: auth.user.id, view: hiddenView },
          'asset-1',
        );
      });

      it('should fall back to any visible face when the person is not visible on the asset', async () => {
        const auth = AuthFactory.from().session({ view: hiddenView }).build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);

        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
        mocks.person.isCoverAssetInView.mockResolvedValue(false);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValueOnce(undefined).mockResolvedValueOnce(visibleFace);
        mocks.storage.readdir.mockResolvedValue([]);

        const response = await sut.getThumbnail(auth, personGroupId, { assetId: 'asset-1' });

        expect(response.path).toMatch(/face-1-\d+\.webp$/);
        expect(mocks.person.getVisibleFaceForThumbnail).toHaveBeenCalledTimes(2);
      });

      it('should ignore an asset the caller may not read', async () => {
        const auth = AuthFactory.from().session({ view: hiddenView }).build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);

        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
        mocks.person.isCoverAssetInView.mockResolvedValue(false);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue(visibleFace);
        mocks.storage.readdir.mockResolvedValue([]);

        const response = await sut.getThumbnail(auth, personGroupId, { assetId: 'asset-1' });

        expect(response.path).toMatch(/face-1-\d+\.webp$/);
        expect(mocks.person.getVisibleFaceForThumbnail).toHaveBeenCalledTimes(1);
        expect(mocks.person.getVisibleFaceForThumbnail).toHaveBeenCalledWith(
          { ownerId: auth.user.id, personGroupId },
          { privateMode: false, userId: auth.user.id, view: hiddenView },
        );
      });

      it('should serve a cut from the cache without cutting again', async () => {
        const auth = AuthFactory.from().session().build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);

        mocks.person.isCoverAssetPrivate.mockResolvedValue(true);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue(visibleFace);
        mocks.storage.checkFileExists.mockResolvedValue(true);

        const response = await sut.getThumbnail(auth, personGroupId);

        expect(response.path).toMatch(/face-1-\d+\.webp$/);
        expect(mocks.media.generateThumbnail).not.toHaveBeenCalled();
        expect(mocks.storage.rename).not.toHaveBeenCalled();
      });

      it('should prefer a visible face over a shared thumbnail', async () => {
        const auth = AuthFactory.from().session().build();
        const personGroupId = setupHiddenThumbnail(mocks, auth, '/data/thumbs/shared.webp');

        mocks.person.isCoverAssetPrivate.mockResolvedValue(true);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue(visibleFace);
        mocks.storage.readdir.mockResolvedValue([]);

        const response = await sut.getThumbnail(auth, personGroupId);

        expect(response.path).toMatch(/face-1-\d+\.webp$/);
      });

      it('should serve the shared thumbnail when no face is visible', async () => {
        const auth = AuthFactory.from().session({ view: hiddenView }).build();
        const personGroupId = setupHiddenThumbnail(mocks, auth, '/data/thumbs/shared.webp');

        mocks.person.isCoverAssetInView.mockResolvedValue(false);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue(undefined);

        const response = await sut.getThumbnail(auth, personGroupId);

        expect(response.path).toBe('/data/thumbs/shared.webp');
        expect(mocks.media.generateThumbnail).not.toHaveBeenCalled();
      });

      it('should serve a placeholder when no face is visible', async () => {
        const auth = AuthFactory.from().session().build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);

        mocks.person.isCoverAssetPrivate.mockResolvedValue(true);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue(undefined);

        const response = await sut.getThumbnail(auth, personGroupId);

        expect(response.path).toMatch(/placeholder\.webp$/);
        expect(response.path).not.toBe('/data/thumbs/person.webp');
      });

      it('should serve the feature photo in private mode', async () => {
        const auth = AuthFactory.from().session({ privateMode: true }).build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);

        mocks.person.isCoverAssetPrivate.mockResolvedValue(true);

        const response = await sut.getThumbnail(auth, personGroupId, { assetId: 'asset-1' });

        expect(response.path).toBe('/data/thumbs/person.webp');
        expect(mocks.person.getVisibleFaceForThumbnail).not.toHaveBeenCalled();
        expect(mocks.access.asset.checkOwnerAccess).not.toHaveBeenCalled();
      });

      it('should not cut the same face twice at once', async () => {
        const auth = AuthFactory.from().session().build();
        const personGroupId = setupHiddenThumbnail(mocks, auth);

        mocks.person.isCoverAssetPrivate.mockResolvedValue(true);
        mocks.person.getVisibleFaceForThumbnail.mockResolvedValue(visibleFace);
        mocks.storage.readdir.mockResolvedValue([]);

        const [first, second] = await Promise.all([
          sut.getThumbnail(auth, personGroupId),
          sut.getThumbnail(auth, personGroupId),
        ]);

        expect(first.path).toBe(second.path);
        expect(mocks.media.generateThumbnail).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('update', () => {
    it('should require person.write permission', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id });

      await expect(sut.update(auth, person.personGroupId, { isHidden: true })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.person.update).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(
        auth.user.id,
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
        PERSON_WRITE_ROLES,
      );
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should throw an error when personId is invalid', async () => {
      const auth = AuthFactory.create();

      mocks.access.person.checkAccess.mockResolvedValue(new Set());
      await expect(sut.update(auth, 'person-1', { name: 'Person 1' })).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(
        auth.user.id,
        new Set([{ personGroupId: 'person-1', ownerId: auth.user.id }]),
        PERSON_WRITE_ROLES,
      );
      expect(mocks.person.updateForWritableOwners).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should throw an error when personal properties are updated for another user', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      await expect(
        sut.update(auth, person.personGroupId, { userId: person.ownerId, name: 'Person 1', isFavorite: true }),
      ).rejects.toThrow('Only name and birthDate can be updated for other users');
      expect(mocks.access.person.checkAccess).not.toHaveBeenCalled();
      expect(mocks.person.update).not.toHaveBeenCalled();
      expect(mocks.person.updateForWritableOwners).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it("should update a person's name for every user with write access", async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, name: 'Person 1' });
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));
      mocks.person.update.mockResolvedValue(person);

      await expect(sut.update(auth, person.personGroupId, { name: 'Person 1' })).resolves.toEqual(
        expect.objectContaining({ id: person.personGroupId, name: 'Person 1' }),
      );

      expect(mocks.person.updateForWritableOwners).toHaveBeenCalledWith(
        { userId: auth.user.id, personGroupId: person.personGroupId },
        {
          name: 'Person 1',
        },
      );
      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: auth.user.id,
        personGroupId: person.personGroupId,
        name: 'Person 1',
      });
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_WRITE_ROLES);
    });

    it("should update another user's person when userId is provided", async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ name: 'Person 1' });
      const ids = [{ personGroupId: person.personGroupId, ownerId: person.ownerId }];

      mocks.person.update.mockResolvedValue(person);
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));

      await expect(
        sut.update(auth, person.personGroupId, { name: 'Person 1', userId: person.ownerId }),
      ).resolves.toEqual(expect.objectContaining({ id: person.personGroupId, name: 'Person 1' }));

      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: person.ownerId,
        personGroupId: person.personGroupId,
        name: 'Person 1',
      });
      expect(mocks.person.updateForWritableOwners).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_WRITE_ROLES);
    });

    it("should only update the user's own person when userId is the current user", async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, name: 'Person 1' });
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.person.update.mockResolvedValue(person);
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));

      await expect(
        sut.update(auth, person.personGroupId, { name: 'Person 1', isFavorite: true, userId: auth.user.id }),
      ).resolves.toEqual(expect.objectContaining({ id: person.personGroupId, name: 'Person 1' }));

      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: auth.user.id,
        personGroupId: person.personGroupId,
        name: 'Person 1',
        isFavorite: true,
      });
      expect(mocks.person.updateForWritableOwners).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_WRITE_ROLES);
    });

    it("should update a person's date of birth for every user with write access", async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, birthDate: new Date('1976-06-30') });

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.person.update.mockResolvedValue(person);

      await expect(sut.update(auth, person.personGroupId, { birthDate: '1976-06-30' })).resolves.toEqual({
        id: person.personGroupId,
        name: person.name,
        birthDate: '1976-06-30',
        thumbnailPath: person.thumbnailPath,
        isHidden: false,
        isFavorite: false,
        otherPeople: [],
        sharedBy: [],
        sharedWith: [],
        updatedAt: expect.any(String),
      });
      expect(mocks.person.updateForWritableOwners).toHaveBeenCalledWith(
        { userId: auth.user.id, personGroupId: person.personGroupId },
        {
          birthDate: '1976-06-30',
        },
      );
      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: auth.user.id,
        personGroupId: person.personGroupId,
        birthDate: '1976-06-30',
      });
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    it('should update a person visibility', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, isHidden: true });
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.person.update.mockResolvedValue(person);
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));

      await expect(sut.update(auth, person.personGroupId, { isHidden: true })).resolves.toEqual(
        expect.objectContaining({ isHidden: true }),
      );

      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: person.ownerId,
        personGroupId: person.personGroupId,
        isHidden: true,
      });
      expect(mocks.person.updateForWritableOwners).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_WRITE_ROLES);
    });

    it('should update a person favorite status', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, isFavorite: true });
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.person.update.mockResolvedValue(person);
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));

      await expect(sut.update(auth, person.personGroupId, { isFavorite: true })).resolves.toEqual(
        expect.objectContaining({ isFavorite: true }),
      );

      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: person.ownerId,
        personGroupId: person.personGroupId,
        isFavorite: true,
      });
      expect(mocks.person.updateForWritableOwners).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_WRITE_ROLES);
    });

    it('should update shared and personal properties together', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, name: 'Person 1', isFavorite: true });

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.person.update.mockResolvedValue(person);

      await expect(sut.update(auth, person.personGroupId, { name: 'Person 1', isFavorite: true })).resolves.toEqual(
        expect.objectContaining({ name: 'Person 1', isFavorite: true }),
      );

      expect(mocks.person.updateForWritableOwners).toHaveBeenCalledWith(
        { userId: auth.user.id, personGroupId: person.personGroupId },
        {
          name: 'Person 1',
        },
      );
      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: auth.user.id,
        personGroupId: person.personGroupId,
        name: 'Person 1',
        isFavorite: true,
      });
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(
        auth.user.id,
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
        PERSON_WRITE_ROLES,
      );
    });

    it("should update a person's thumbnailPath", async () => {
      const face = AssetFaceFactory.create();
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id });
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.person.update.mockResolvedValue(person);
      mocks.person.getForFeatureFaceUpdate.mockResolvedValue(face);
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([face.assetId]));
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));

      await expect(sut.update(auth, person.personGroupId, { featureFaceAssetId: face.assetId })).resolves.toEqual(
        expect.objectContaining({ id: person.personGroupId }),
      );

      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: person.ownerId,
        personGroupId: person.personGroupId,
        faceAssetId: face.id,
      });
      expect(mocks.person.getForFeatureFaceUpdate).toHaveBeenCalledWith({
        assetId: face.assetId,
        personGroupId: person.personGroupId,
      });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.PersonGenerateThumbnail,
        data: { ownerId: person.ownerId, personGroupId: person.personGroupId },
      });
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_WRITE_ROLES);
    });

    it('should throw an error when the face feature assetId is invalid', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id });

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['-1']));
      mocks.person.getForFeatureFaceUpdate.mockResolvedValue(undefined);

      await expect(sut.update(auth, person.personGroupId, { featureFaceAssetId: '-1' })).rejects.toThrow(
        BadRequestException,
      );
      expect(mocks.person.update).not.toHaveBeenCalled();
      expect(mocks.person.updateForWritableOwners).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should only tell the owner about personal changes', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, isHidden: true, sharedWith: [newPersonUser()] });
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.person.update.mockResolvedValue(person);

      await sut.update(auth, person.personGroupId, { isHidden: true });

      expectResourceEvents(mocks, {
        userIds: [auth.user.id],
        changed: [Resource.person({ id: person.personGroupId }), Resource.searchPerson()],
      });
    });

    it('should tell the sharees and the writable owners about a new name', async () => {
      const auth = AuthFactory.create();
      const [sharee, writer, reader, writerSharee] = [
        newPersonUser(),
        newPersonUser(PersonUserRole.Write),
        newPersonUser(PersonUserRole.Read),
        UserFactory.create(),
      ];
      const person = PersonFactory.create({ ownerId: auth.user.id, sharedWith: [sharee], sharedBy: [writer, reader] });
      const { personGroupId } = person;
      mocks.access.person.checkAccess.mockResolvedValue(new Set([{ personGroupId, ownerId: auth.user.id }]));
      mocks.person.updateForWritableOwners.mockResolvedValue();
      mocks.person.update.mockResolvedValue(person);
      mocks.personUser.searchPeopleUsers.mockResolvedValue([
        newPersonShare({ personId: personGroupId, sharedById: writer.id, sharedWithId: writerSharee.id }),
      ]);

      await sut.update(auth, personGroupId, { name: 'Person 1' });

      expect(mocks.personUser.searchPeopleUsers).toHaveBeenCalledWith(writer.id, {
        personId: personGroupId,
        direction: SharingDirection.SharedBy,
      });
      expectResourceEvents(mocks, {
        userIds: [auth.user.id, sharee.id, writer.id, writerSharee.id],
        changed: [Resource.person({ id: personGroupId }), Resource.searchPerson()],
      });
    });

    it("should tell the owner and their sharees about a change to another user's person", async () => {
      const auth = AuthFactory.create();
      const sharee = newPersonUser();
      const person = PersonFactory.create({
        sharedWith: [newPersonUser(PersonUserRole.Write, UserFactory.create({ id: auth.user.id })), sharee],
      });
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: person.ownerId }]),
      );
      mocks.person.update.mockResolvedValue(person);

      await sut.update(auth, person.personGroupId, { name: 'Person 1', userId: person.ownerId });

      expectResourceEvents(mocks, {
        userIds: [person.ownerId, auth.user.id, sharee.id],
        changed: [Resource.person({ id: person.personGroupId }), Resource.searchPerson()],
      });
    });
  });

  describe('updateAll', () => {
    it('should throw an error when personId is invalid', async () => {
      mocks.access.person.checkAccess.mockResolvedValue(new Set());

      await expect(sut.updateAll(authStub.admin, { people: [{ id: 'person-1', name: 'Person 1' }] })).resolves.toEqual([
        { error: BulkIdErrorReason.UNKNOWN, id: 'person-1', success: false },
      ]);
      expect(mocks.person.update).not.toHaveBeenCalled();
      expect(mocks.person.updateForWritableOwners).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(
        authStub.admin.user.id,
        new Set([{ personGroupId: 'person-1', ownerId: authStub.admin.user.id }]),
        PERSON_WRITE_ROLES,
      );
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should tell everyone once about all updated people', async () => {
      const auth = AuthFactory.create();
      const sharee = newPersonUser();
      const [person1, person2] = [
        PersonFactory.create({ ownerId: auth.user.id, sharedWith: [sharee] }),
        PersonFactory.create({ ownerId: auth.user.id }),
      ];
      for (const { personGroupId } of [person1, person2]) {
        mocks.access.person.checkAccess.mockResolvedValueOnce(new Set([{ personGroupId, ownerId: auth.user.id }]));
      }
      mocks.person.updateForWritableOwners.mockResolvedValue();
      mocks.person.update.mockResolvedValueOnce(person1).mockResolvedValueOnce(person2);

      await sut.updateAll(auth, {
        people: [
          { id: person1.personGroupId, name: 'Person 1' },
          { id: person2.personGroupId, isHidden: true },
        ],
      });

      expectResourceEvents(mocks, {
        userIds: [auth.user.id, sharee.id],
        changed: [Resource.people(), Resource.searchPerson()],
      });
    });
  });

  describe('delete', () => {
    it('should not tell anyone without delete access', async () => {
      await expect(sut.delete(AuthFactory.create(), newUuid(), {})).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.person.delete).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should tell the owner and the users it was shared with', async () => {
      const auth = AuthFactory.create();
      const [sharee, otherSharee] = [UserFactory.create(), UserFactory.create()];
      const person = PersonFactory.create({ ownerId: auth.user.id });
      const { personGroupId } = person;
      mocks.access.person.checkAccess.mockResolvedValue(new Set([{ personGroupId, ownerId: auth.user.id }]));
      mocks.personUser.searchPeopleUsers.mockResolvedValue([
        newPersonShare({ personId: personGroupId, sharedById: auth.user.id, sharedWithId: sharee.id }),
        newPersonShare({ personId: newUuid(), sharedById: auth.user.id, sharedWithId: otherSharee.id }),
      ]);
      mocks.person.delete.mockResolvedValue([person]);

      await sut.delete(auth, personGroupId, {});

      expect(mocks.personUser.searchPeopleUsers).toHaveBeenCalledWith(auth.user.id, {
        direction: SharingDirection.SharedBy,
      });
      expectResourceEvents(mocks, {
        userIds: [auth.user.id, sharee.id],
        changed: [Resource.searchPerson()],
        deleted: [Resource.person({ id: personGroupId })],
      });
    });
  });

  describe('deleteAll', () => {
    it('should tell the owner once about all deleted people', async () => {
      const auth = AuthFactory.create();
      const people = [PersonFactory.create({ ownerId: auth.user.id }), PersonFactory.create({ ownerId: auth.user.id })];
      const ids = people.map(({ personGroupId }) => personGroupId);
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set(ids.map((personGroupId) => ({ personGroupId, ownerId: auth.user.id }))),
      );
      mocks.personUser.searchPeopleUsers.mockResolvedValue([]);
      mocks.person.delete.mockResolvedValue(people);

      await sut.deleteAll(auth, { ids });

      expectResourceEvents(mocks, {
        userIds: [auth.user.id],
        changed: [Resource.searchPerson()],
        deleted: ids.map((id) => Resource.person({ id })),
      });
    });
  });

  describe('mergePeople', () => {
    it('should not tell anyone when merging fewer than two people', async () => {
      await expect(sut.mergePeople(AuthFactory.create(), { ids: [newUuid()] })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should not tell anyone when no person can be merged', async () => {
      const ids = [newUuid(), newUuid()];
      mocks.access.person.checkAccess.mockResolvedValue(new Set());

      await sut.mergePeople(AuthFactory.create(), { ids });

      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should tell every owner of the merged people', async () => {
      const auth = AuthFactory.create();
      const other = UserFactory.create();
      const target = PersonFactory.create({ ownerId: auth.user.id });
      const source = PersonFactory.create({ ownerId: auth.user.id });
      const otherSource = PersonFactory.create({ ownerId: other.id, personGroupId: source.personGroupId });
      const ids = [target.personGroupId, source.personGroupId];
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set(ids.map((personGroupId) => ({ personGroupId, ownerId: auth.user.id }))),
      );
      mocks.person.getForMergePerson.mockResolvedValue([target, source, otherSource]);
      mocks.person.updateGroupId.mockResolvedValue({ ...otherSource, personGroupId: target.personGroupId });
      mocks.person.reassignFaces.mockResolvedValue(1);
      mocks.person.delete.mockResolvedValue([source]);

      await sut.mergePeople(auth, { ids });

      expectResourceEvents(
        mocks,
        { userIds: [auth.user.id, other.id], changed: [Resource.people(), Resource.searchPerson()] },
        { userIds: [auth.user.id], changed: [Resource.faces()] },
        { userIds: [auth.user.id], deleted: [Resource.person({ id: source.personGroupId })] },
        { userIds: [other.id], deleted: [Resource.person({ id: source.personGroupId })] },
      );
    });

    it('should not tell an owner whose person was skipped', async () => {
      const auth = AuthFactory.create();
      const other = UserFactory.create();
      const target = PersonFactory.create({ ownerId: auth.user.id });
      const source = PersonFactory.create({ ownerId: auth.user.id });
      const otherTarget = PersonFactory.create({
        ownerId: other.id,
        personGroupId: target.personGroupId,
        name: 'Target',
      });
      const otherSource = PersonFactory.create({
        ownerId: other.id,
        personGroupId: source.personGroupId,
        name: 'Source',
      });
      const ids = [target.personGroupId, source.personGroupId];
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set(ids.map((personGroupId) => ({ personGroupId, ownerId: auth.user.id }))),
      );
      mocks.person.getForMergePerson.mockResolvedValue([target, source, otherTarget, otherSource]);
      mocks.person.reassignFaces.mockResolvedValue(1);
      mocks.person.delete.mockResolvedValue([source]);

      await sut.mergePeople(auth, { ids });

      expectResourceEvents(
        mocks,
        { userIds: [auth.user.id, other.id], changed: [Resource.people(), Resource.searchPerson()] },
        { userIds: [auth.user.id], changed: [Resource.faces()] },
        { userIds: [auth.user.id], deleted: [Resource.person({ id: source.personGroupId })] },
      );
    });
  });

  describe('reassignFaces', () => {
    it('should throw an error if user has no access to the person', async () => {
      mocks.access.person.checkAccess.mockResolvedValue(new Set());

      await expect(
        sut.reassignFaces(AuthFactory.create(), 'person-id', {
          data: [{ personId: 'asset-face-1', assetId: '' }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.job.queue).not.toHaveBeenCalledWith();
      expect(mocks.job.queueAll).not.toHaveBeenCalledWith();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should tell the owners of both people', async () => {
      const auth = AuthFactory.create();
      const other = UserFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, faceAssetId: newUuid() });
      const source = PersonFactory.create({ ownerId: other.id });
      const face = AssetFaceFactory.create({ personGroupId: source.personGroupId });
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([person, source].map(({ personGroupId }) => ({ personGroupId, ownerId: auth.user.id }))),
      );
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([face.id]));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getFacesByIds.mockResolvedValue([getForAssetFace(face)]);
      mocks.person.reassignFace.mockResolvedValue(1);
      mocks.person.getForMergePerson.mockResolvedValue([person, source]);

      await sut.reassignFaces(auth, person.personGroupId, {
        data: [{ personId: source.personGroupId, assetId: face.assetId }],
      });

      expect(mocks.person.getForMergePerson).toHaveBeenCalledWith([person.personGroupId, source.personGroupId]);
      expectResourceEvents(
        mocks,
        { userIds: [auth.user.id, other.id], changed: [Resource.people()] },
        { userIds: [auth.user.id], changed: [Resource.faces()] },
      );
    });

    it('should reassign a face', async () => {
      const face = AssetFaceFactory.create();
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([face.id]));
      mocks.person.getFacesByIds.mockResolvedValue([getForAssetFace(face)]);
      mocks.person.reassignFace.mockResolvedValue(1);
      mocks.person.getRandomFace.mockResolvedValue(AssetFaceFactory.create());
      mocks.person.refreshFaces.mockResolvedValue();
      mocks.person.reassignFace.mockResolvedValue(5);
      mocks.person.update.mockResolvedValue(person);
      mocks.person.getForMergePerson.mockResolvedValue([person]);

      await expect(
        sut.reassignFaces(auth, person.personGroupId, {
          data: [{ personId: person.personGroupId, assetId: face.assetId }],
        }),
      ).resolves.toBeDefined();

      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.PersonGenerateThumbnail,
          data: { ownerId: person.ownerId, personGroupId: person.personGroupId },
        },
      ]);
    });
  });

  describe('handlePersonMigration', () => {
    it('should not move person files', async () => {
      await expect(sut.handlePersonMigration(PersonFactory.create())).resolves.toBe(JobStatus.Failed);
    });
  });

  describe('getFacesById', () => {
    it('should get the bounding boxes for an asset', async () => {
      const auth = AuthFactory.create();
      const face = AssetFaceFactory.create();
      const asset = AssetFactory.from({ id: face.assetId }).exif().build();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.person.getFaces.mockResolvedValue([getForAssetFace(face)]);
      mocks.asset.getForFaces.mockResolvedValue({ edits: [], ...asset.exifInfo });
      await expect(sut.getFacesById(auth, { id: face.assetId })).resolves.toStrictEqual([
        mapFaces(getForAssetFace(face)),
      ]);
    });

    it('should reject if the user has not access to the asset', async () => {
      const face = AssetFaceFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      mocks.person.getFaces.mockResolvedValue([getForAssetFace(face)]);
      await expect(sut.getFacesById(AuthFactory.create(), { id: face.assetId })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('createFace', () => {
    it('should create a manual face and initialize the person feature photo creation', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.create();
      const person = PersonFactory.create({ faceAssetId: null });
      const featureFace = AssetFaceFactory.create({
        assetId: asset.id,
        personGroupId: person.personGroupId,
        sourceType: SourceType.Manual,
      });

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getRandomFace.mockResolvedValue(featureFace);
      mocks.person.update.mockResolvedValue({ ...person, faceAssetId: featureFace.id });
      mocks.person.getForMergePerson.mockResolvedValue([person]);

      await expect(
        sut.createFace(auth, {
          assetId: asset.id,
          personId: person.personGroupId,
          imageHeight: 500,
          imageWidth: 400,
          x: 10,
          y: 20,
          width: 100,
          height: 110,
        }),
      ).resolves.toBeUndefined();

      expect(mocks.asset.getById).toHaveBeenCalledWith(asset.id, { edits: true, exifInfo: true });
      expect(mocks.person.createAssetFace).toHaveBeenCalledWith({
        assetId: asset.id,
        personGroupId: person.personGroupId,
        imageHeight: 500,
        imageWidth: 400,
        boundingBoxX1: 10,
        boundingBoxX2: 110,
        boundingBoxY1: 20,
        boundingBoxY2: 130,
        sourceType: SourceType.Manual,
      });
      expect(mocks.person.getRandomFace).toHaveBeenCalledWith(person.personGroupId);
      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: person.ownerId,
        personGroupId: person.personGroupId,
        faceAssetId: featureFace.id,
      });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.PersonGenerateThumbnail,
          data: { ownerId: person.ownerId, personGroupId: person.personGroupId },
        },
      ]);
    });

    it('should not update the person feature photo if one already exists', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.create();
      const person = PersonFactory.create({ faceAssetId: newUuid() });

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getForMergePerson.mockResolvedValue([person]);

      await expect(
        sut.createFace(auth, {
          assetId: asset.id,
          personId: person.personGroupId,
          imageHeight: 500,
          imageWidth: 400,
          x: 10,
          y: 20,
          width: 100,
          height: 110,
        }),
      ).resolves.toBeUndefined();

      expect(mocks.person.createAssetFace).toHaveBeenCalledOnce();
      expect(mocks.person.getRandomFace).not.toHaveBeenCalled();
      expect(mocks.person.update).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    it('should reject creating a face on an asset the user does not own', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.create();
      const person = PersonFactory.create({ faceAssetId: null });

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );

      await expect(
        sut.createFace(auth, {
          assetId: asset.id,
          personId: person.personGroupId,
          imageHeight: 500,
          imageWidth: 400,
          x: 10,
          y: 20,
          width: 100,
          height: 110,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.person.createAssetFace).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should tell every owner of the person', async () => {
      const auth = AuthFactory.create();
      const other = UserFactory.create();
      const asset = AssetFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, faceAssetId: newUuid() });
      const otherPerson = PersonFactory.create({ ownerId: other.id, personGroupId: person.personGroupId });
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getForMergePerson.mockResolvedValue([person, otherPerson]);

      await sut.createFace(auth, {
        assetId: asset.id,
        personId: person.personGroupId,
        imageHeight: 500,
        imageWidth: 400,
        x: 10,
        y: 20,
        width: 100,
        height: 110,
      });

      expectResourceEvents(
        mocks,
        { userIds: [auth.user.id, other.id], changed: [Resource.person({ id: person.personGroupId })] },
        { userIds: [auth.user.id], changed: [Resource.faces()] },
      );
    });

    describe('in a video frame', () => {
      const frameFace = { imageWidth: 1280, imageHeight: 720, x: 600, y: 100, width: 80, height: 90 };

      it('should store the frame timestamp and keep the box in the frame space of a rotated video', async () => {
        const auth = AuthFactory.create();
        const asset = AssetFactory.from({ type: AssetType.Video, width: 1080, height: 1920, duration: 30_000 })
          .exif({ exifImageWidth: 1920, exifImageHeight: 1080 })
          .edit({ action: AssetEditAction.Rotate, parameters: { angle: 90 }, sequence: 0 })
          .build();
        const person = PersonFactory.create({ faceAssetId: newUuid() });

        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
        mocks.access.person.checkAccess.mockResolvedValue(
          new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
        );
        mocks.asset.getById.mockResolvedValue(getForAsset(asset));
        mocks.person.getByGroupId.mockResolvedValue(person);
        mocks.person.getForMergePerson.mockResolvedValue([person]);

        await expect(
          sut.createFace(auth, {
            assetId: asset.id,
            personId: person.personGroupId,
            ...frameFace,
            frameTimestamp: 12_345,
          }),
        ).resolves.toBeUndefined();

        expect(mocks.person.createAssetFace).toHaveBeenCalledWith({
          assetId: asset.id,
          personGroupId: person.personGroupId,
          imageWidth: 1280,
          imageHeight: 720,
          boundingBoxX1: 600,
          boundingBoxY1: 100,
          boundingBoxX2: 680,
          boundingBoxY2: 190,
          sourceType: SourceType.Manual,
          frameTimestamp: 12_345,
        });
        expect(mocks.person.refreshFaces).not.toHaveBeenCalled();
      });

      it('should accept the last moment of a video and a video without a known duration', async () => {
        const auth = AuthFactory.create();
        const timed = AssetFactory.create({ type: AssetType.Video, duration: 30_000 });
        const untimed = AssetFactory.create({ type: AssetType.Video, duration: null });
        const person = PersonFactory.create({ faceAssetId: newUuid() });

        mocks.access.asset.checkOwnerAccess
          .mockResolvedValueOnce(new Set([timed.id]))
          .mockResolvedValueOnce(new Set([untimed.id]));
        mocks.access.person.checkAccess.mockResolvedValue(
          new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
        );
        mocks.asset.getById.mockResolvedValueOnce(getForAsset(timed)).mockResolvedValueOnce(getForAsset(untimed));
        mocks.person.getByGroupId.mockResolvedValue(person);
        mocks.person.getForMergePerson.mockResolvedValue([person]);

        await sut.createFace(auth, {
          assetId: timed.id,
          personId: person.personGroupId,
          ...frameFace,
          frameTimestamp: 30_000,
        });
        await sut.createFace(auth, {
          assetId: untimed.id,
          personId: person.personGroupId,
          ...frameFace,
          frameTimestamp: 90_000,
        });

        expect(mocks.person.createAssetFace).toHaveBeenCalledTimes(2);
      });

      it('should refuse a frame timestamp on a photo', async () => {
        const auth = AuthFactory.create();
        const asset = AssetFactory.create({ type: AssetType.Image });
        const person = PersonFactory.create({ faceAssetId: newUuid() });

        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
        mocks.access.person.checkAccess.mockResolvedValue(
          new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
        );
        mocks.asset.getById.mockResolvedValue(getForAsset(asset));
        mocks.person.getByGroupId.mockResolvedValue(person);
        mocks.person.getForMergePerson.mockResolvedValue([person]);

        await expect(
          sut.createFace(auth, { assetId: asset.id, personId: person.personGroupId, ...frameFace, frameTimestamp: 0 }),
        ).rejects.toThrow('A frame timestamp can only be set for a video');

        expect(mocks.person.createAssetFace).not.toHaveBeenCalled();
      });

      it('should refuse a frame timestamp past the end of the video', async () => {
        const auth = AuthFactory.create();
        const asset = AssetFactory.create({ type: AssetType.Video, duration: 30_000 });
        const person = PersonFactory.create({ faceAssetId: newUuid() });

        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
        mocks.access.person.checkAccess.mockResolvedValue(
          new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
        );
        mocks.asset.getById.mockResolvedValue(getForAsset(asset));
        mocks.person.getByGroupId.mockResolvedValue(person);
        mocks.person.getForMergePerson.mockResolvedValue([person]);

        await expect(
          sut.createFace(auth, {
            assetId: asset.id,
            personId: person.personGroupId,
            ...frameFace,
            frameTimestamp: 30_001,
          }),
        ).rejects.toThrow('Frame timestamp is past the end of the video');

        expect(mocks.person.createAssetFace).not.toHaveBeenCalled();
      });
    });

    it('should store a given embedding with the face', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.create({ type: AssetType.Video, duration: 30_000 });
      const person = PersonFactory.create({ faceAssetId: newUuid() });
      const embedding = Array.from({ length: 512 }, (_, index) => index / 512);

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getForMergePerson.mockResolvedValue([person]);
      mocks.crypto.randomUUID.mockReturnValue('face-id');

      await sut.createFace(auth, {
        assetId: asset.id,
        personId: person.personGroupId,
        imageWidth: 1280,
        imageHeight: 720,
        x: 600,
        y: 100,
        width: 80,
        height: 90,
        frameTimestamp: 2000,
        embedding,
      });

      expect(mocks.person.createAssetFace).not.toHaveBeenCalled();
      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: 'face-id', assetId: asset.id, frameTimestamp: 2000 })],
        [],
        [{ faceId: 'face-id', embedding: `[${embedding.join(',')}]` }],
      );
    });
  });

  describe('deleteFace', () => {
    it('should not tell anyone without delete access', async () => {
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set());

      await expect(sut.deleteFace(AuthFactory.create(), newUuid(), { force: false })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.person.softDeleteAssetFaces).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should tell every owner of the person', async () => {
      const auth = AuthFactory.create();
      const other = UserFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id });
      const otherPerson = PersonFactory.create({ ownerId: other.id, personGroupId: person.personGroupId });
      const face = AssetFaceFactory.create({ personGroupId: person.personGroupId });
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([face.id]));
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(face, null));
      mocks.person.getForMergePerson.mockResolvedValue([person, otherPerson]);

      await sut.deleteFace(auth, face.id, { force: false });

      expectResourceEvents(
        mocks,
        { userIds: [auth.user.id, other.id], changed: [Resource.person({ id: person.personGroupId })] },
        { userIds: [auth.user.id], changed: [Resource.faces()] },
      );
    });

    it('should only tell the asset owner about a face without a person', async () => {
      const auth = AuthFactory.create();
      const face = AssetFaceFactory.create({ personGroupId: null });
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([face.id]));
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(face, null));

      await sut.deleteFace(auth, face.id, { force: true });

      expect(mocks.person.getForMergePerson).not.toHaveBeenCalled();
      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.faces()] });
    });

    it('should not tell anyone when the face was already deleted', async () => {
      const face = AssetFaceFactory.create();
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([face.id]));
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(undefined);

      await sut.deleteFace(AuthFactory.create(), face.id, { force: true });

      expect(mocks.person.deleteAssetFace).toHaveBeenCalledWith(face.id);
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });
  });

  describe('addToAssets', () => {
    beforeEach(() => {
      mocks.person.getForMergePerson.mockResolvedValue([]);
    });

    it('should require access to the person', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      await expect(sut.addToAssets(auth, person.personGroupId, { ids: [newUuid()] })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.person.createAssetFaces).not.toHaveBeenCalled();
    });

    it('should add a whole-asset mark to videos and photos', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ faceAssetId: newUuid() });
      const video = forFaces({ id: newUuid(), type: AssetType.Video, width: 1920, height: 1080 });
      const photo = forFaces(
        { id: newUuid(), type: AssetType.Image, width: 400, height: 300 },
        { exifImageWidth: 4000, exifImageHeight: 3000, orientation: '6' },
      );

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([video.id, photo.id]));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getAssetsForWholeAssetFaces.mockResolvedValue([video, photo]);
      mocks.person.getFacesByIds.mockResolvedValue([]);

      mocks.person.getForMergePerson.mockResolvedValue([person]);

      await expect(sut.addToAssets(auth, person.personGroupId, { ids: [video.id, photo.id] })).resolves.toEqual([
        { id: video.id, success: true },
        { id: photo.id, success: true },
      ]);

      expect(mocks.person.getFacesByIds).toHaveBeenCalledWith(
        [
          { assetId: video.id, personGroupId: person.personGroupId },
          { assetId: photo.id, personGroupId: person.personGroupId },
        ],
        { viewingUserId: auth.user.id },
      );
      // a photo's mark uses the oriented original, the space faces on edited photos are stored in
      expect(mocks.person.createAssetFaces).toHaveBeenCalledWith([
        wholeFace(video.id, person.personGroupId, 1920, 1080),
        wholeFace(photo.id, person.personGroupId, 3000, 4000),
      ]);
      expect(mocks.person.getRandomFace).not.toHaveBeenCalled();
      expect(mocks.resource.send).toHaveBeenCalledWith({
        userIds: [person.ownerId],
        changed: [Resource.person({ id: person.personGroupId })],
      });
      expect(mocks.resource.send).toHaveBeenCalledWith({ userIds: [auth.user.id], changed: [Resource.faces()] });
    });

    it('should report assets it cannot or does not need to mark', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ faceAssetId: newUuid() });
      const other = forFaces({ id: newUuid(), type: AssetType.Other });
      const detected = forFaces({ id: newUuid(), type: AssetType.Image, width: 640, height: 480 });
      const missing = newUuid();
      const forbidden = newUuid();

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([other.id, detected.id, missing]));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getAssetsForWholeAssetFaces.mockResolvedValue([other, detected]);
      mocks.person.getFacesByIds.mockResolvedValue([
        getForAssetFace(AssetFaceFactory.create({ assetId: detected.id, personGroupId: person.personGroupId })),
      ]);

      await expect(
        sut.addToAssets(auth, person.personGroupId, { ids: [other.id, detected.id, missing, forbidden] }),
      ).resolves.toEqual([
        { id: other.id, success: false, error: BulkIdErrorReason.VALIDATION },
        { id: detected.id, success: false, error: BulkIdErrorReason.DUPLICATE },
        { id: missing, success: false, error: BulkIdErrorReason.NOT_FOUND },
        { id: forbidden, success: false, error: BulkIdErrorReason.NO_PERMISSION },
      ]);

      expect(mocks.person.createAssetFaces).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should mark an asset only once when it is listed twice', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ faceAssetId: newUuid() });
      const video = forFaces({ id: newUuid(), type: AssetType.Video, width: 1920, height: 1080 });

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([video.id]));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getAssetsForWholeAssetFaces.mockResolvedValue([video]);
      mocks.person.getFacesByIds.mockResolvedValue([]);

      await expect(sut.addToAssets(auth, person.personGroupId, { ids: [video.id, video.id] })).resolves.toEqual([
        { id: video.id, success: true },
        { id: video.id, success: false, error: BulkIdErrorReason.DUPLICATE },
      ]);

      expect(mocks.person.createAssetFaces).toHaveBeenCalledWith([expect.objectContaining({ assetId: video.id })]);
    });

    it('should fall back to the asset size and then to a unit frame', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ faceAssetId: newUuid() });
      const photo = forFaces({ id: newUuid(), type: AssetType.Image, width: 800, height: 600 });
      const video = forFaces({ id: newUuid(), type: AssetType.Video });

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([photo.id, video.id]));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getAssetsForWholeAssetFaces.mockResolvedValue([photo, video]);
      mocks.person.getFacesByIds.mockResolvedValue([]);

      await sut.addToAssets(auth, person.personGroupId, { ids: [photo.id, video.id] });

      expect(mocks.person.createAssetFaces).toHaveBeenCalledWith([
        wholeFace(photo.id, person.personGroupId, 800, 600),
        wholeFace(video.id, person.personGroupId, 1, 1),
      ]);
    });

    it('should give a person without a feature photo one', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ faceAssetId: null });
      const video = forFaces({ id: newUuid(), type: AssetType.Video, width: 1920, height: 1080 });
      const face = AssetFaceFactory.create({ assetId: video.id, personGroupId: person.personGroupId });

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([video.id]));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getAssetsForWholeAssetFaces.mockResolvedValue([video]);
      mocks.person.getFacesByIds.mockResolvedValue([]);
      mocks.person.getRandomFace.mockResolvedValue(face);
      mocks.person.update.mockResolvedValue({ ...person, faceAssetId: face.id });

      await sut.addToAssets(auth, person.personGroupId, { ids: [video.id] });

      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: person.ownerId,
        personGroupId: person.personGroupId,
        faceAssetId: face.id,
      });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.PersonGenerateThumbnail,
          data: { ownerId: person.ownerId, personGroupId: person.personGroupId },
        },
      ]);
    });
  });

  describe('removeFromAssets', () => {
    beforeEach(() => {
      mocks.person.getForMergePerson.mockResolvedValue([]);
    });

    it('should require access to the person', async () => {
      const auth = AuthFactory.create();

      await expect(sut.removeFromAssets(auth, newUuid(), { ids: [newUuid()] })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.person.deleteAssetFaces).not.toHaveBeenCalled();
    });

    it('should remove marks and keep located faces', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ faceAssetId: newUuid() });
      const [marked, detected, both, without, forbidden] = [newUuid(), newUuid(), newUuid(), newUuid(), newUuid()];
      const mark = (assetId: string) =>
        getForAssetFace(
          AssetFaceFactory.create({
            assetId,
            personGroupId: person.personGroupId,
            sourceType: SourceType.Manual,
            isWholeAsset: true,
          }),
        );
      const located = (assetId: string) =>
        getForAssetFace(AssetFaceFactory.create({ assetId, personGroupId: person.personGroupId }));
      const markedFace = mark(marked);
      const bothMark = mark(both);

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([marked, detected, both, without]));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getFacesByIds.mockResolvedValue([markedFace, located(detected), bothMark, located(both)]);

      await expect(
        sut.removeFromAssets(auth, person.personGroupId, { ids: [marked, detected, both, without, forbidden] }),
      ).resolves.toEqual([
        { id: marked, success: true },
        { id: detected, success: false, error: BulkIdErrorReason.VALIDATION },
        { id: both, success: false, error: BulkIdErrorReason.VALIDATION },
        { id: without, success: false, error: BulkIdErrorReason.NOT_FOUND },
        { id: forbidden, success: false, error: BulkIdErrorReason.NO_PERMISSION },
      ]);

      expect(mocks.person.deleteAssetFaces).toHaveBeenCalledWith([markedFace.id, bothMark.id]);
      expect(mocks.person.getRandomFace).not.toHaveBeenCalled();
      expect(mocks.resource.send).toHaveBeenCalledWith({ userIds: [auth.user.id], changed: [Resource.faces()] });
    });

    it('should leave located faces alone and send nothing when there is no mark to take off', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ faceAssetId: newUuid() });
      const assetId = newUuid();

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([assetId]));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getFacesByIds.mockResolvedValue([
        getForAssetFace(AssetFaceFactory.create({ assetId, personGroupId: person.personGroupId })),
      ]);

      await expect(sut.removeFromAssets(auth, person.personGroupId, { ids: [assetId] })).resolves.toEqual([
        { id: assetId, success: false, error: BulkIdErrorReason.VALIDATION },
      ]);

      expect(mocks.person.deleteAssetFaces).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should pick a new feature photo when the removed mark was it', async () => {
      const auth = AuthFactory.create();
      const assetId = newUuid();
      const person = PersonFactory.create();
      const markFace = getForAssetFace(
        AssetFaceFactory.create({
          assetId,
          personGroupId: person.personGroupId,
          sourceType: SourceType.Manual,
          isWholeAsset: true,
        }),
      );
      const featured = { ...person, faceAssetId: markFace.id };

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([assetId]));
      mocks.person.getByGroupId.mockResolvedValue(featured);
      mocks.person.getFacesByIds.mockResolvedValue([markFace]);
      mocks.person.getRandomFace.mockResolvedValue(undefined);

      await expect(sut.removeFromAssets(auth, person.personGroupId, { ids: [assetId] })).resolves.toEqual([
        { id: assetId, success: true },
      ]);

      expect(mocks.person.getRandomFace).toHaveBeenCalledWith(person.personGroupId);
    });
  });

  const setupUnassign = (overrides: { faceAssetId?: string } = {}) => {
    const auth = AuthFactory.create();
    const person = PersonFactory.create({ ownerId: auth.user.id, ...overrides });
    const { personGroupId } = person;
    const assetIds = [newUuid(), newUuid()];
    mocks.access.person.checkAccess.mockResolvedValue(new Set([{ personGroupId, ownerId: auth.user.id }]));
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(assetIds));
    mocks.person.getByGroupId.mockResolvedValue(person);
    mocks.person.getForMergePerson.mockResolvedValue([person]);
    mocks.person.hasFaces.mockResolvedValue(true);
    mocks.personUser.searchPeopleUsers.mockResolvedValue([]);
    mocks.person.delete.mockResolvedValue([person]);
    mocks.person.deleteEmptyGroups.mockResolvedValue(1);
    return { auth, person, personGroupId, assetIds };
  };

  describe('unassignFaces', () => {
    it('should require access to the person', async () => {
      await expect(sut.unassignFaces(AuthFactory.create(), newUuid(), { ids: [newUuid()] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.person.unassignPersonFaces).not.toHaveBeenCalled();
    });

    it('should report every asset and keep a person that still has faces', async () => {
      const { auth, personGroupId, assetIds } = setupUnassign({ faceAssetId: newUuid() });
      const [first, without] = assetIds;
      const forbidden = newUuid();
      mocks.person.unassignPersonFaces.mockResolvedValue([
        unassignedFace(first),
        unassignedFace(first, SourceType.Manual),
        unassignedFace(first, SourceType.Exif),
        unassignedFace(first, SourceType.Manual, true),
      ]);

      await expect(
        sut.unassignFaces(auth, personGroupId, { ids: [first, without, forbidden, first] }),
      ).resolves.toEqual({
        results: [
          { id: first, success: true },
          { id: without, success: false, error: BulkIdErrorReason.NOT_FOUND },
          { id: forbidden, success: false, error: BulkIdErrorReason.NO_PERMISSION },
          { id: first, success: false, error: BulkIdErrorReason.NOT_FOUND },
        ],
        personDeleted: false,
        // the mark is gone, so only the drawn face and the one from metadata are left without a match
        unmatchableFaces: 2,
      });

      expect(mocks.person.unassignPersonFaces).toHaveBeenCalledExactlyOnceWith(
        { ownerId: auth.user.id, personGroupId },
        assetIds,
      );
      expect(mocks.person.delete).not.toHaveBeenCalled();
      expect(mocks.person.getRandomFace).not.toHaveBeenCalled();
      expect(mocks.resource.send).toHaveBeenCalledWith({
        userIds: [auth.user.id],
        changed: [Resource.person({ id: personGroupId })],
      });
      expect(mocks.resource.send).toHaveBeenCalledWith({ userIds: [auth.user.id], changed: [Resource.faces()] });
    });

    it('should not touch faces on assets of someone else', async () => {
      const { auth, personGroupId } = setupUnassign();
      const id = newUuid();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());

      await expect(sut.unassignFaces(auth, personGroupId, { ids: [id] })).resolves.toEqual({
        results: [{ id, success: false, error: BulkIdErrorReason.NO_PERMISSION }],
        personDeleted: false,
        unmatchableFaces: 0,
      });

      expect(mocks.person.unassignPersonFaces).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should not delete a person when nothing was unassigned', async () => {
      const { auth, personGroupId, assetIds } = setupUnassign();
      mocks.person.unassignPersonFaces.mockResolvedValue([]);
      mocks.person.hasFaces.mockResolvedValue(false);

      await expect(sut.unassignFaces(auth, personGroupId, { ids: assetIds })).resolves.toMatchObject({
        personDeleted: false,
      });

      expect(mocks.person.delete).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.set).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should not delete the person when unassigning fails', async () => {
      const { auth, personGroupId, assetIds } = setupUnassign();
      mocks.person.unassignPersonFaces.mockRejectedValue(new Error('no connection'));

      await expect(sut.unassignFaces(auth, personGroupId, { ids: assetIds })).rejects.toThrow('no connection');

      expect(mocks.person.delete).not.toHaveBeenCalled();
    });

    it('should delete a person without any face left', async () => {
      const { auth, person, personGroupId, assetIds } = setupUnassign();
      mocks.person.unassignPersonFaces.mockResolvedValue(assetIds.map((id) => unassignedFace(id)));
      mocks.person.hasFaces.mockResolvedValue(false);

      await expect(sut.unassignFaces(auth, personGroupId, { ids: assetIds })).resolves.toMatchObject({
        personDeleted: true,
      });

      expect(mocks.person.delete).toHaveBeenCalledWith([personGroupId], auth.user.id);
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
      expect(mocks.person.getRandomFace).not.toHaveBeenCalled();
      expect(mocks.resource.send).toHaveBeenCalledWith({
        userIds: [auth.user.id],
        changed: [Resource.searchPerson()],
        deleted: [Resource.person({ id: personGroupId })],
      });
    });

    it('should pick a new feature photo when its face was unassigned', async () => {
      const { auth, person, personGroupId, assetIds } = setupUnassign({ faceAssetId: newUuid() });
      const other = AssetFaceFactory.create();
      mocks.person.unassignPersonFaces.mockResolvedValue([{ ...unassignedFace(assetIds[0]), id: person.faceAssetId! }]);
      mocks.person.getRandomFace.mockResolvedValue(other);

      await sut.unassignFaces(auth, personGroupId, { ids: assetIds });

      expect(mocks.person.update).toHaveBeenCalledWith({
        ownerId: auth.user.id,
        personGroupId,
        faceAssetId: other.id,
      });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.PersonGenerateThumbnail, data: { ownerId: auth.user.id, personGroupId } },
      ]);
    });

    it('should remember for the nightly run that detected faces were unassigned, and start nothing', async () => {
      const { auth, personGroupId, assetIds } = setupUnassign();
      const lastRun = '2026-12-21T22:09:47.049Z';
      mocks.systemMetadata.get.mockResolvedValue({ lastRun });
      mocks.person.unassignPersonFaces.mockResolvedValue([unassignedFace(assetIds[0])]);

      await sut.unassignFaces(auth, personGroupId, { ids: assetIds });

      expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState, {
        lastRun,
        facesUnassignedAt: expect.any(String),
      });
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    it('should not ask for a nightly run for faces that recognition skips', async () => {
      const { auth, personGroupId, assetIds } = setupUnassign();
      mocks.person.unassignPersonFaces.mockResolvedValue([
        unassignedFace(assetIds[0], SourceType.Manual),
        unassignedFace(assetIds[1], SourceType.Manual, true),
      ]);

      await sut.unassignFaces(auth, personGroupId, { ids: assetIds });

      expect(mocks.systemMetadata.set).not.toHaveBeenCalled();
    });
  });

  describe('getAssetCounts', () => {
    it('should require access to the assets', async () => {
      await expect(sut.getAssetCounts(AuthFactory.create(), { assetIds: [newUuid()] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('should return the counts per person', async () => {
      const auth = AuthFactory.create();
      const assetId = newUuid();
      const personGroupId = newUuid();

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([assetId]));
      mocks.person.getAssetCounts.mockResolvedValue([{ personGroupId, count: 1, removableCount: 1 }]);

      await expect(sut.getAssetCounts(auth, { assetIds: [assetId] })).resolves.toEqual([
        { personId: personGroupId, count: 1, removableCount: 1 },
      ]);
      expect(mocks.person.getAssetCounts).toHaveBeenCalledWith(auth.user.id, [assetId]);
    });
  });

  describe('createNewFeaturePhoto', () => {
    it('should change person feature photo', async () => {
      const person = PersonFactory.create();

      mocks.person.getRandomFace.mockResolvedValue(AssetFaceFactory.create());
      await sut.createNewFeaturePhoto([person]);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.PersonGenerateThumbnail,
          data: { ownerId: person.ownerId, personGroupId: person.personGroupId },
        },
      ]);
    });
  });

  describe('reassignFacesById', () => {
    it('should create a new person', async () => {
      const auth = AuthFactory.create();
      const face = AssetFaceFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, faceAssetId: newUuid() });

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([face.id]));
      mocks.person.getFaceById.mockResolvedValue(getForAssetFace(face));
      mocks.person.reassignFace.mockResolvedValue(1);
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getForMergePerson.mockResolvedValue([person]);
      await expect(sut.reassignFacesById(auth, person.personGroupId, { id: face.id })).resolves.toEqual({
        birthDate: person.birthDate,
        isHidden: person.isHidden,
        isFavorite: person.isFavorite,
        id: person.personGroupId,
        name: person.name,
        otherPeople: [],
        sharedBy: [],
        sharedWith: [],
        thumbnailPath: person.thumbnailPath,
        updatedAt: expect.any(String),
      });

      expect(mocks.job.queue).not.toHaveBeenCalledWith();
      expect(mocks.job.queueAll).not.toHaveBeenCalledWith();
    });

    it('should fail if user has not the correct permissions on the asset', async () => {
      const auth = AuthFactory.create();
      const face = AssetFaceFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id });

      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set());
      mocks.person.getFaceById.mockResolvedValue(getForAssetFace(face));
      mocks.person.reassignFace.mockResolvedValue(1);
      mocks.person.getByGroupId.mockResolvedValue(person);
      await expect(
        sut.reassignFacesById(auth, person.personGroupId, {
          id: face.id,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.job.queue).not.toHaveBeenCalledWith();
      expect(mocks.job.queueAll).not.toHaveBeenCalledWith();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should tell the owners of both people', async () => {
      const auth = AuthFactory.create();
      const other = UserFactory.create();
      const person = PersonFactory.create({ ownerId: auth.user.id, faceAssetId: newUuid() });
      const source = PersonFactory.create({ ownerId: other.id });
      const face = AssetFaceFactory.create({ personGroupId: source.personGroupId });
      mocks.access.person.checkAccess.mockResolvedValue(
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
      );
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([face.id]));
      mocks.person.getFaceById.mockResolvedValue(getForAssetFace(face));
      mocks.person.reassignFace.mockResolvedValue(1);
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.person.getForMergePerson.mockResolvedValue([person, source]);

      await sut.reassignFacesById(auth, person.personGroupId, { id: face.id });

      expectResourceEvents(
        mocks,
        {
          userIds: [auth.user.id, other.id],
          changed: [Resource.person({ id: person.personGroupId }), Resource.person({ id: source.personGroupId })],
        },
        { userIds: [auth.user.id], changed: [Resource.faces()] },
      );
    });
  });

  describe('createPerson', () => {
    it('should create a new person in a new group', async () => {
      const auth = AuthFactory.create();
      const group = PersonGroupFactory.create();

      mocks.person.createGroup.mockResolvedValue(group);
      mocks.person.create.mockResolvedValue(PersonFactory.create({ personGroupId: group.id }));
      await expect(sut.create(auth, {})).resolves.toBeDefined();

      expect(mocks.person.createGroup).toHaveBeenCalledWith(auth.user.id);
      expect(mocks.person.create).toHaveBeenCalledWith({ ownerId: auth.user.id, personGroupId: group.id });
    });

    it('should tell the owner about the new person', async () => {
      const auth = AuthFactory.create();
      const group = PersonGroupFactory.create();
      mocks.person.createGroup.mockResolvedValue(group);
      mocks.person.create.mockResolvedValue(PersonFactory.create({ ownerId: auth.user.id, personGroupId: group.id }));

      await sut.create(auth, {});

      expectResourceEvents(mocks, { userIds: [auth.user.id], changed: [Resource.people(), Resource.searchPerson()] });
    });
  });

  describe('handlePersonCleanup', () => {
    it('should delete people without faces', async () => {
      const person = PersonFactory.create();

      mocks.person.getAllWithoutFaces.mockResolvedValue([person]);
      mocks.person.delete.mockResolvedValue([person]);

      await sut.handlePersonCleanup();

      expect(mocks.person.delete).toHaveBeenCalledWith([person.personGroupId], undefined);
      expect(mocks.person.deleteEmptyGroups).toHaveBeenCalledWith();
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
      expect(mocks.storage.unlinkDir).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(String.raw`[/\\]\.${person.personGroupId}$`)),
        { recursive: true, force: true },
      );
    });
  });

  describe('handleQueueDetectFaces', () => {
    it('should skip if machine learning is disabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue(systemConfigStub.machineLearningDisabled);

      await expect(sut.handleQueueDetectFaces({})).resolves.toBe(JobStatus.Skipped);
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.get).toHaveBeenCalled();
    });

    it('should queue missing assets', async () => {
      const asset = AssetFactory.create();
      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([asset]));

      await sut.handleQueueDetectFaces({ force: false });

      expect(mocks.assetJob.streamForDetectFacesJob).toHaveBeenCalledWith(false, true);
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.AssetDetectFaces,
          data: { id: asset.id },
        },
      ]);
    });

    it('should not queue the assets that were never checked for turned faces when that is off', async () => {
      mocks.systemMetadata.get.mockResolvedValue({
        machineLearning: { facialRecognition: { rotationRetry: { enabled: false } } },
      });
      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([]));

      await sut.handleQueueDetectFaces({ force: false });

      expect(mocks.assetJob.streamForDetectFacesJob).toHaveBeenCalledWith(false, false);
    });

    it('should queue all assets', async () => {
      const asset = AssetFactory.create();
      const person = PersonFactory.create();

      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([asset]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([person]);
      mocks.person.delete.mockResolvedValue([person]);

      await sut.handleQueueDetectFaces({ force: true });

      expect(mocks.person.deleteFaces).toHaveBeenCalledWith({ sourceType: SourceType.MachineLearning });
      expect(mocks.person.delete).toHaveBeenCalledWith([person.personGroupId], undefined);
      expect(mocks.person.deleteEmptyGroups).toHaveBeenCalledWith();
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'asset_face' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'person' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'face_search' });
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
      expect(mocks.assetJob.streamForDetectFacesJob).toHaveBeenCalledWith(true, true);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.AssetDetectFaces,
          data: { id: asset.id },
        },
      ]);
    });

    it('should refresh all assets', async () => {
      const asset = AssetFactory.create();
      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([asset]));

      await sut.handleQueueDetectFaces({ force: undefined });

      expect(mocks.person.deleteGroups).not.toHaveBeenCalled();
      expect(mocks.person.deleteFaces).not.toHaveBeenCalled();
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
      expect(mocks.storage.unlink).not.toHaveBeenCalled();
      expect(mocks.assetJob.streamForDetectFacesJob).toHaveBeenCalledWith(undefined, true);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.AssetDetectFaces,
          data: { id: asset.id },
        },
      ]);
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.PersonCleanup });
    });

    it('should delete existing people and faces if forced', async () => {
      const asset = AssetFactory.create();
      const face = AssetFaceFactory.from().person().build();
      const person = PersonFactory.create();

      mocks.person.getAll.mockReturnValue(makeStream([face.person!, person]));
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([asset]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([person]);
      mocks.person.delete.mockResolvedValue([person]);
      mocks.person.deleteFaces.mockResolvedValue();

      await sut.handleQueueDetectFaces({ force: true });

      expect(mocks.assetJob.streamForDetectFacesJob).toHaveBeenCalledWith(true, true);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.AssetDetectFaces,
          data: { id: asset.id },
        },
      ]);
      expect(mocks.person.delete).toHaveBeenCalledWith([person.personGroupId], undefined);
      expect(mocks.person.deleteEmptyGroups).toHaveBeenCalledWith();
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'asset_face' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'person' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'face_search' });
    });
  });

  describe('handleQueueRecognizeFaces', () => {
    it('should skip if machine learning is disabled', async () => {
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.systemMetadata.get.mockResolvedValue(systemConfigStub.machineLearningDisabled);

      await expect(sut.handleQueueRecognizeFaces({})).resolves.toBe(JobStatus.Skipped);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.get).toHaveBeenCalled();
      expect(mocks.systemMetadata.set).not.toHaveBeenCalled();
    });

    it('should skip if recognition jobs are already queued', async () => {
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 1,
        completed: 0,
        failed: 0,
        delayed: 0,
      });

      await expect(sut.handleQueueRecognizeFaces({})).resolves.toBe(JobStatus.Skipped);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.set).not.toHaveBeenCalled();
    });

    it('should queue missing assets', async () => {
      const face = AssetFaceFactory.create();
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([]);

      await sut.handleQueueRecognizeFaces({});

      expect(mocks.person.getAllFaces).toHaveBeenCalledWith({
        personGroupId: null,
        sourceType: SourceType.MachineLearning,
      });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.FacialRecognition,
          data: { id: face.id, deferred: false },
        },
      ]);
      expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState, {
        lastRun: expect.any(String),
      });
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
    });

    it('should queue all assets', async () => {
      const face = AssetFaceFactory.create();
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.person.getAll.mockReturnValue(makeStream());
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([]);

      await sut.handleQueueRecognizeFaces({ force: true });

      expect(mocks.person.getAllFaces).toHaveBeenCalledWith({});
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.FacialRecognition,
          data: { id: face.id, deferred: false },
        },
      ]);
      expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState, {
        lastRun: expect.any(String),
      });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'asset_face' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'person' });
    });

    it('should run nightly if new face has been added since last run', async () => {
      const face = AssetFaceFactory.create();
      mocks.person.getLatestFaceDate.mockResolvedValue(new Date().toISOString());
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.person.getAll.mockReturnValue(makeStream());
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([]);
      mocks.person.unassignFaces.mockResolvedValue();

      await sut.handleQueueRecognizeFaces({ force: false, nightly: true });

      expect(mocks.systemMetadata.get).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState);
      expect(mocks.person.getLatestFaceDate).toHaveBeenCalledOnce();
      expect(mocks.person.getAllFaces).toHaveBeenCalledWith({
        personGroupId: null,
        sourceType: SourceType.MachineLearning,
      });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.FacialRecognition,
          data: { id: face.id, deferred: false },
        },
      ]);
      expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState, {
        lastRun: expect.any(String),
      });
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
    });

    it('should skip nightly if no new face has been added since last run', async () => {
      const lastRun = new Date();

      mocks.systemMetadata.get.mockResolvedValue({ lastRun: lastRun.toISOString() });
      mocks.person.getLatestFaceDate.mockResolvedValue(new Date(lastRun.getTime() - 1).toISOString());
      mocks.person.getAllFaces.mockReturnValue(makeStream([AssetFaceFactory.create()]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([]);

      await sut.handleQueueRecognizeFaces({ force: true, nightly: true });

      expect(mocks.systemMetadata.get).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState);
      expect(mocks.person.getLatestFaceDate).toHaveBeenCalledOnce();
      expect(mocks.person.getAllFaces).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.set).not.toHaveBeenCalled();
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
    });

    it('should run nightly for a face that was added later on the day of the last run', async () => {
      const face = AssetFaceFactory.create();
      mocks.systemMetadata.get.mockResolvedValue({ lastRun: '2026-12-21T22:09:47.049Z' });
      mocks.person.getLatestFaceDate.mockResolvedValue('2026-12-21 22:11:02.708123+00');
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.job.getJobCounts.mockResolvedValue({ active: 1, waiting: 0, completed: 0, failed: 0, delayed: 0 });

      await expect(sut.handleQueueRecognizeFaces({ force: false, nightly: true })).resolves.toBe(JobStatus.Success);

      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.FacialRecognition, data: { id: face.id, deferred: false } },
      ]);
    });

    it('should skip nightly when the last run is later on the day the last face was added', async () => {
      mocks.systemMetadata.get.mockResolvedValue({ lastRun: '2026-12-21T22:12:00.000Z' });
      mocks.person.getLatestFaceDate.mockResolvedValue('2026-12-21 22:11:02.708123+00');

      await expect(sut.handleQueueRecognizeFaces({ force: false, nightly: true })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.person.getAllFaces).not.toHaveBeenCalled();
    });

    it('should run nightly for faces that were unassigned since the last run', async () => {
      const face = AssetFaceFactory.create();
      const facesUnassignedAt = '2026-12-21T22:15:00.000Z';
      mocks.systemMetadata.get.mockResolvedValue({ lastRun: '2026-12-21T22:12:00.000Z', facesUnassignedAt });
      mocks.person.getLatestFaceDate.mockResolvedValue('2026-12-21 22:11:02.708123+00');
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.job.getJobCounts.mockResolvedValue({ active: 1, waiting: 0, completed: 0, failed: 0, delayed: 0 });

      await expect(sut.handleQueueRecognizeFaces({ force: false, nightly: true })).resolves.toBe(JobStatus.Success);

      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.FacialRecognition, data: { id: face.id, deferred: false } },
      ]);
      // kept: it is older than this run, so the next one is skipped again
      expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState, {
        lastRun: expect.any(String),
        facesUnassignedAt,
      });
    });

    it('should skip nightly when the faces were unassigned before the last run', async () => {
      mocks.systemMetadata.get.mockResolvedValue({
        lastRun: '2026-12-21T22:12:00.000Z',
        facesUnassignedAt: '2026-12-21T22:11:30.000Z',
      });
      mocks.person.getLatestFaceDate.mockResolvedValue('2026-12-21 22:11:02.708123+00');

      await expect(sut.handleQueueRecognizeFaces({ force: false, nightly: true })).resolves.toBe(JobStatus.Skipped);
    });

    it('should queue the person suggestions of a nightly run that had no face to recognize', async () => {
      const lastRun = new Date();
      mocks.systemMetadata.get.mockResolvedValue({ lastRun: lastRun.toISOString() });
      mocks.person.getLatestFaceDate.mockResolvedValue(new Date(lastRun.getTime() - 1).toISOString());

      await expect(sut.handleQueueRecognizeFaces({ force: false, nightly: true })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.PersonSuggestionsQueueAll,
        data: { force: true },
      });
    });

    it('should queue the person suggestions after the faces of a nightly run', async () => {
      const face = AssetFaceFactory.create();
      mocks.person.getLatestFaceDate.mockResolvedValue(new Date().toISOString());
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.job.getJobCounts.mockResolvedValue({ active: 1, waiting: 0, completed: 0, failed: 0, delayed: 0 });

      await expect(sut.handleQueueRecognizeFaces({ force: false, nightly: true })).resolves.toBe(JobStatus.Success);

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.PersonSuggestionsQueueAll,
        data: { force: true },
      });
      expect(mocks.job.queueAll.mock.invocationCallOrder[0]).toBeLessThan(mocks.job.queue.mock.invocationCallOrder[0]);
    });

    it('should queue the person suggestions after the faces of a run that was asked for', async () => {
      mocks.person.getAllFaces.mockReturnValue(makeStream([AssetFaceFactory.create()]));
      mocks.job.getJobCounts.mockResolvedValue({ active: 1, waiting: 0, completed: 0, failed: 0, delayed: 0 });

      await expect(sut.handleQueueRecognizeFaces({ force: false })).resolves.toBe(JobStatus.Success);

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.PersonSuggestionsQueueAll,
        data: { force: false },
      });
    });

    it('should not queue the person suggestions of a run that skipped because faces are waiting', async () => {
      mocks.job.getJobCounts.mockResolvedValue({ active: 1, waiting: 1, completed: 0, failed: 0, delayed: 0 });

      await expect(sut.handleQueueRecognizeFaces({ force: false })).resolves.toBe(JobStatus.Skipped);

      expect(mocks.job.queue).not.toHaveBeenCalled();
    });

    it('should delete existing people if forced', async () => {
      const face = AssetFaceFactory.from().person().build();
      const person = PersonFactory.create();

      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.person.getAll.mockReturnValue(makeStream([face.person!, person]));
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([person]);
      mocks.person.delete.mockResolvedValue([person]);
      mocks.person.unassignFaces.mockResolvedValue();

      await sut.handleQueueRecognizeFaces({ force: true });

      expect(mocks.person.deleteFaces).not.toHaveBeenCalled();
      expect(mocks.person.unassignFaces).toHaveBeenCalledWith({ sourceType: SourceType.MachineLearning });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.FacialRecognition,
          data: { id: face.id, deferred: false },
        },
      ]);
      expect(mocks.person.delete).toHaveBeenCalledWith([person.personGroupId], undefined);
      expect(mocks.person.deleteEmptyGroups).toHaveBeenCalledWith();
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'asset_face' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'person' });
    });
  });

  describe('handleDetectFaces', () => {
    it('should skip if machine learning is disabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue(systemConfigStub.machineLearningDisabled);

      await expect(sut.handleDetectFaces({ id: 'foo' })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.asset.getByIds).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.get).toHaveBeenCalled();
    });

    it('should skip when no resize path', async () => {
      const asset = AssetFactory.from().exif().build();
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      await sut.handleDetectFaces({ id: asset.id });
      expect(mocks.machineLearning.detectFaces).not.toHaveBeenCalled();
    });

    it('should handle no results', async () => {
      const start = Date.now();
      const asset = AssetFactory.from().file({ type: AssetFileType.Preview }).exif().build();

      mocks.machineLearning.detectFaces.mockResolvedValue({ imageHeight: 500, imageWidth: 400, faces: [] });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      await sut.handleDetectFaces({ id: asset.id });
      expect(mocks.machineLearning.detectFaces).toHaveBeenCalledWith(
        asset.files[0].path,
        expect.objectContaining({ minScore: 0.7, modelName: 'buffalo_l' }),
      );
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();

      expect(mocks.asset.upsertJobStatus).toHaveBeenCalledWith({
        assetId: asset.id,
        facesRecognizedAt: expect.any(Date),
        facesRotationCheckedAt: null,
      });
      const facesRecognizedAt = mocks.asset.upsertJobStatus.mock.calls[0][0].facesRecognizedAt as Date;
      expect(facesRecognizedAt.getTime()).toBeGreaterThan(start);
      expect(mocks.person.replaceFaceCandidates).toHaveBeenCalledWith(asset.id, []);
    });

    it('should keep the candidates and note the rotation check when the service turned the image', async () => {
      const asset = AssetFactory.from().file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue({
        imageHeight: 500,
        imageWidth: 400,
        faces: [],
        candidates: [
          {
            boundingBox: { x1: 10.4, y1: 20, x2: 110, y2: 119.6 },
            score: 0.55,
            landmarks: [
              [30, 40],
              [70, 40],
              [50, 60],
              [35, 90],
              [65, 90],
            ],
            angle: 270,
          },
        ],
      });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.person.replaceFaceCandidates.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.machineLearning.detectFaces).toHaveBeenCalledWith(
        asset.files[0].path,
        expect.objectContaining({ rotationRetry: { enabled: true, minScore: 0.6, minCandidateScore: 0.2 } }),
      );
      expect(mocks.person.replaceFaceCandidates).toHaveBeenCalledWith(asset.id, [
        {
          assetId: asset.id,
          imageWidth: 400,
          imageHeight: 500,
          boundingBoxX1: 10,
          boundingBoxY1: 20,
          boundingBoxX2: 110,
          boundingBoxY2: 120,
          score: 0.55,
          landmarks: [30, 40, 70, 40, 50, 60, 35, 90, 65, 90],
          angle: 270,
        },
      ]);
      expect(mocks.person.refreshFaces).not.toHaveBeenCalled();
      const status = mocks.asset.upsertJobStatus.mock.calls[0][0];
      expect(status).toEqual({
        assetId: asset.id,
        facesRecognizedAt: expect.any(Date),
        facesRotationCheckedAt: expect.any(Date),
      });
      expect(status.facesRotationCheckedAt).toBe(status.facesRecognizedAt);
    });

    it('should clear the candidates of an asset the service found none in', async () => {
      const asset = AssetFactory.from().file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue({
        imageHeight: 500,
        imageWidth: 400,
        faces: [],
        candidates: [],
      });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.person.replaceFaceCandidates.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.replaceFaceCandidates).toHaveBeenCalledWith(asset.id, []);
      expect(mocks.asset.upsertJobStatus).toHaveBeenCalledWith(
        expect.objectContaining({ facesRotationCheckedAt: expect.any(Date) }),
      );
    });

    it('should not keep the candidates seen in an edited preview', async () => {
      const asset = AssetFactory.from({ width: 3220, height: 2580 })
        .exif({ exifImageWidth: 2580, exifImageHeight: 3220, orientation: null })
        .edit({ action: AssetEditAction.Rotate, parameters: { angle: 270 }, sequence: 0 })
        .file({ type: AssetFileType.Preview })
        .file({ type: AssetFileType.Preview, isEdited: true })
        .build();
      mocks.machineLearning.detectFaces.mockResolvedValue({
        imageWidth: 1797,
        imageHeight: 1440,
        faces: [],
        candidates: [
          {
            boundingBox: { x1: 1291, y1: 309, x2: 1416, y2: 485 },
            score: 0.5,
            landmarks: [
              [1300, 350],
              [1400, 350],
              [1350, 400],
              [1310, 450],
              [1390, 450],
            ],
            angle: 90,
          },
        ],
      });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.person.replaceFaceCandidates.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.replaceFaceCandidates).toHaveBeenCalledWith(asset.id, []);
      expect(mocks.asset.upsertJobStatus).toHaveBeenCalledWith(
        expect.objectContaining({ facesRotationCheckedAt: expect.any(Date) }),
      );
    });

    it('should add a face the service found in the turned image', async () => {
      const asset = AssetFactory.from().file({ type: AssetFileType.Preview }).exif().build();
      const face = AssetFaceFactory.create({ assetId: asset.id });
      mocks.crypto.randomUUID.mockReturnValue(face.id);
      mocks.machineLearning.detectFaces.mockResolvedValue({ ...getAsDetectedFace(face), candidates: [] });
      mocks.search.searchFaces.mockResolvedValue([getForFaceSearch(face, 0.7)]);
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.person.refreshFaces.mockResolvedValue();
      mocks.person.replaceFaceCandidates.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: face.id, assetId: asset.id })],
        [],
        [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }],
      );
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.FacialRecognitionQueueAll, data: { force: false } },
        { name: JobName.FacialRecognition, data: { id: face.id } },
      ]);
    });

    it('should create a face with no person and queue recognition job', async () => {
      const asset = AssetFactory.from().file({ type: AssetFileType.Preview }).exif().build();
      const face = AssetFaceFactory.create({ assetId: asset.id });
      mocks.crypto.randomUUID.mockReturnValue(face.id);
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(face));
      mocks.search.searchFaces.mockResolvedValue([getForFaceSearch(face, 0.7)]);
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.person.refreshFaces.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: face.id, assetId: asset.id })],
        [],
        [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }],
      );
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.FacialRecognitionQueueAll, data: { force: false } },
        { name: JobName.FacialRecognition, data: { id: face.id } },
      ]);
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should store a face found on the edited preview relative to the unedited image', async () => {
      const asset = AssetFactory.from({ width: 3220, height: 2580 })
        .exif({ exifImageWidth: 2580, exifImageHeight: 3220, orientation: null })
        .edit({ action: AssetEditAction.Rotate, parameters: { angle: 270 }, sequence: 0 })
        .file({ type: AssetFileType.Preview })
        .file({ type: AssetFileType.Preview, isEdited: true })
        .build();
      const faceId = 'new-face-id';
      mocks.crypto.randomUUID.mockReturnValue(faceId);
      mocks.machineLearning.detectFaces.mockResolvedValue({
        imageWidth: 1797,
        imageHeight: 1440,
        faces: [{ boundingBox: { x1: 1291, y1: 309, x2: 1416, y2: 485 }, embedding: '[1, 2, 3, 4]', score: 0.9 }],
      });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.machineLearning.detectFaces).toHaveBeenCalledWith(
        asset.files.find((file) => file.isEdited)!.path,
        expect.anything(),
      );
      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [
          {
            id: faceId,
            assetId: asset.id,
            imageWidth: 2580,
            imageHeight: 3220,
            boundingBoxX1: 1711,
            boundingBoxY1: 2313,
            boundingBoxX2: 2026,
            boundingBoxY2: 2537,
          },
        ],
        [],
        [{ faceId, embedding: '[1, 2, 3, 4]' }],
      );
    });

    it('should match a face found on the edited preview with the stored face', async () => {
      const asset = AssetFactory.from({ width: 3220, height: 2580 })
        .exif({ exifImageWidth: 2580, exifImageHeight: 3220, orientation: null })
        .edit({ action: AssetEditAction.Rotate, parameters: { angle: 270 }, sequence: 0 })
        .file({ type: AssetFileType.Preview })
        .file({ type: AssetFileType.Preview, isEdited: true })
        .face({
          imageWidth: 1440,
          imageHeight: 1797,
          boundingBoxX1: 955,
          boundingBoxY1: 1291,
          boundingBoxX2: 1131,
          boundingBoxY2: 1416,
          sourceType: SourceType.MachineLearning,
        })
        .build();
      mocks.machineLearning.detectFaces.mockResolvedValue({
        imageWidth: 1797,
        imageHeight: 1440,
        faces: [{ boundingBox: { x1: 1291, y1: 309, x2: 1416, y2: 485 }, embedding: '[1, 2, 3, 4]', score: 0.9 }],
      });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));

      await sut.handleDetectFaces({ id: asset.id });

      // the stored face is kept as is, not removed and added again
      expect(mocks.person.refreshFaces).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    it('should keep faces found in other frames of a video', async () => {
      const asset = AssetFactory.from().file({ type: AssetFileType.Preview }).exif().build();
      const frameFace = AssetFaceFactory.create({ assetId: asset.id, frameTimestamp: 5000 });
      mocks.machineLearning.detectFaces.mockResolvedValue({ faces: [], imageHeight: 500, imageWidth: 400 });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue({
        ...getForDetectedFaces(asset),
        faces: [getDehydrated(frameFace)],
      });

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).not.toHaveBeenCalled();
    });

    it('should not match a detected face to a face found in another frame', async () => {
      const asset = AssetFactory.from().file({ type: AssetFileType.Preview }).exif().build();
      const frameFace = AssetFaceFactory.create({ assetId: asset.id, frameTimestamp: 5000 });
      const newFace = AssetFaceFactory.create({ assetId: asset.id });
      mocks.crypto.randomUUID.mockReturnValue(newFace.id);
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(frameFace));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue({
        ...getForDetectedFaces(asset),
        faces: [getDehydrated(frameFace)],
      });

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: newFace.id, assetId: asset.id })],
        [],
        [{ faceId: newFace.id, embedding: '[1, 2, 3, 4]' }],
      );
    });

    it('should queue the video frame analysis again after removing all faces', async () => {
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { videoFrameAnalysis: { enabled: true } } });
      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([]);
      mocks.person.deleteEmptyGroups.mockResolvedValue(0);
      mocks.person.deleteOrphanedClusterGroups.mockResolvedValue(0);

      await sut.handleQueueDetectFaces({ force: true });

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetAnalyzeVideoFramesQueueAll,
        data: { force: true },
      });
    });

    it('should delete an existing face not among the new detected faces', async () => {
      const asset = AssetFactory.from().face().file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue({ faces: [], imageHeight: 500, imageWidth: 400 });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith([], [asset.faces[0].id], []);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should add new face and delete an existing face not among the new detected faces', async () => {
      const assetId = newUuid();
      const face = AssetFaceFactory.create({
        assetId,
        boundingBoxX1: 200,
        boundingBoxX2: 300,
        boundingBoxY1: 200,
        boundingBoxY2: 300,
      });
      const asset = AssetFactory.from({ id: assetId }).face().file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(face));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.crypto.randomUUID.mockReturnValue(face.id);
      mocks.person.refreshFaces.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: face.id, assetId: asset.id })],
        [asset.faces[0].id],
        [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }],
      );
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.FacialRecognitionQueueAll, data: { force: false } },
        { name: JobName.FacialRecognition, data: { id: face.id } },
      ]);
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should not match a detected face to a whole-asset mark', async () => {
      const assetId = newUuid();
      const mark = AssetFaceFactory.create({
        assetId,
        sourceType: SourceType.Manual,
        isWholeAsset: true,
        imageWidth: 400,
        imageHeight: 500,
        boundingBoxX1: 0,
        boundingBoxY1: 0,
        boundingBoxX2: 400,
        boundingBoxY2: 500,
      });
      // a close-up: the face fills most of the picture, so it overlaps the mark's whole-picture box
      const detected = AssetFaceFactory.create({
        assetId,
        imageWidth: 400,
        imageHeight: 500,
        boundingBoxX1: 20,
        boundingBoxY1: 20,
        boundingBoxX2: 380,
        boundingBoxY2: 480,
      });
      const asset = AssetFactory.from({ id: assetId }).face(mark).file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(detected));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.crypto.randomUUID.mockReturnValue(detected.id);
      mocks.person.refreshFaces.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: detected.id, assetId })],
        [],
        [{ faceId: detected.id, embedding: '[1, 2, 3, 4]' }],
      );
    });

    it('should add embedding to matching metadata face', async () => {
      const face = AssetFaceFactory.create({ sourceType: SourceType.Exif });
      const asset = AssetFactory.from().face(face).file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(face));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.person.refreshFaces.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith([], [], [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }]);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should match metadata face stored at a different resolution', async () => {
      const face = AssetFaceFactory.create({
        sourceType: SourceType.Exif,
        imageWidth: 2736,
        imageHeight: 3648,
        boundingBoxX1: 1225,
        boundingBoxY1: 1453,
        boundingBoxX2: 1436,
        boundingBoxY2: 1732,
      });
      const asset = AssetFactory.from().face(face).file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue({
        imageWidth: 1440,
        imageHeight: 1920,
        faces: [{ boundingBox: { x1: 645, y1: 765, x2: 756, y2: 912 }, embedding: '[1, 2, 3, 4]', score: 0.9 }],
      });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith([], [], [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }]);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    it('should prefer metadata face over overlapping machine learning face', async () => {
      const mlFace = AssetFaceFactory.create({
        imageWidth: 1440,
        imageHeight: 1920,
        boundingBoxX1: 645,
        boundingBoxY1: 765,
        boundingBoxX2: 756,
        boundingBoxY2: 912,
      });
      const exifFace = AssetFaceFactory.create({
        sourceType: SourceType.Exif,
        imageWidth: 2736,
        imageHeight: 3648,
        boundingBoxX1: 1225,
        boundingBoxY1: 1453,
        boundingBoxX2: 1436,
        boundingBoxY2: 1732,
      });
      const asset = AssetFactory.from()
        .face(mlFace)
        .face(exifFace)
        .file({ type: AssetFileType.Preview })
        .exif()
        .build();
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(mlFace));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [],
        [mlFace.id],
        [{ faceId: exifFace.id, embedding: '[1, 2, 3, 4]' }],
      );
    });

    it('should not add embedding to non-matching metadata face', async () => {
      const assetId = newUuid();
      const face = AssetFaceFactory.create({ assetId, sourceType: SourceType.Exif });
      const asset = AssetFactory.from({ id: assetId }).file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(face));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.crypto.randomUUID.mockReturnValue(face.id);

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: face.id, assetId: asset.id })],
        [],
        [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }],
      );
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.FacialRecognitionQueueAll, data: { force: false } },
        { name: JobName.FacialRecognition, data: { id: face.id } },
      ]);
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });
  });

  describe('handleRecognizeFaces', () => {
    it('should fail if face does not exist', async () => {
      expect(await sut.handleRecognizeFaces({ id: 'unknown-face' })).toBe(JobStatus.Failed);

      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
      expect(mocks.person.create).not.toHaveBeenCalled();
    });

    it('should fail if face does not have asset', async () => {
      const face = AssetFaceFactory.create();
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(face, null));

      expect(await sut.handleRecognizeFaces({ id: face.id })).toBe(JobStatus.Failed);

      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
      expect(mocks.person.create).not.toHaveBeenCalled();
    });

    it('should skip if face already has an assigned person', async () => {
      const asset = AssetFactory.create();
      const face = AssetFaceFactory.from({ assetId: asset.id }).person().build();
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(face, asset));

      expect(await sut.handleRecognizeFaces({ id: face.id })).toBe(JobStatus.Skipped);

      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
      expect(mocks.person.create).not.toHaveBeenCalled();
    });

    it('should match existing person', async () => {
      const asset = AssetFactory.create();

      const [noPerson1, noPerson2, primaryFace, face] = [
        AssetFaceFactory.create({ assetId: asset.id }),
        AssetFaceFactory.create(),
        AssetFaceFactory.from().person({ ownerId: asset.ownerId }).build(),
        AssetFaceFactory.from().person({ ownerId: asset.ownerId }).build(),
      ];

      const faces = [
        getForFaceSearch(noPerson1, 0),
        getForFaceSearch(primaryFace, 0.2),
        getForFaceSearch(noPerson2, 0.3),
        getForFaceSearch(face, 0.4),
      ];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson1, asset));
      mocks.person.getByGroupId.mockResolvedValue(primaryFace.person!);
      mocks.person.create.mockResolvedValue(primaryFace.person!);

      await sut.handleRecognizeFaces({ id: noPerson1.id });

      expect(mocks.person.create).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).toHaveBeenCalledTimes(1);
      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({
        faceIds: expect.arrayContaining([noPerson1.id]),
        newPersonGroupId: primaryFace.person!.personGroupId,
      });
      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({
        faceIds: expect.not.arrayContaining([face.id]),
        newPersonGroupId: primaryFace.person!.personGroupId,
      });
    });

    it('should match existing person if their birth date is unknown', async () => {
      const asset = AssetFactory.create();
      const [noPerson, face, faceWithBirthDate] = [
        AssetFaceFactory.create({ assetId: asset.id }),
        AssetFaceFactory.from().person({ ownerId: asset.ownerId }).build(),
        AssetFaceFactory.from().person({ ownerId: asset.ownerId, birthDate: newDate() }).build(),
      ];

      const faces = [
        getForFaceSearch(noPerson, 0),
        getForFaceSearch(face, 0.2),
        getForFaceSearch(faceWithBirthDate, 0.3),
      ];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson, asset));
      mocks.person.getByGroupId.mockResolvedValue(face.person!);
      mocks.person.create.mockResolvedValue(face.person!);

      await sut.handleRecognizeFaces({ id: noPerson.id });

      expect(mocks.person.create).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).toHaveBeenCalledTimes(1);
      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({
        faceIds: expect.arrayContaining([noPerson.id]),
        newPersonGroupId: face.person!.personGroupId,
      });
      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({
        faceIds: expect.not.arrayContaining([face.id]),
        newPersonGroupId: face.person!.personGroupId,
      });
    });

    it('should match existing person if their birth date is before file creation', async () => {
      const asset = AssetFactory.create();
      const [noPerson, face, faceWithBirthDate] = [
        AssetFaceFactory.create({ assetId: asset.id }),
        AssetFaceFactory.from().person({ ownerId: asset.ownerId }).build(),
        AssetFaceFactory.from().person({ ownerId: asset.ownerId, birthDate: newDate() }).build(),
      ];

      const faces = [
        getForFaceSearch(noPerson, 0),
        getForFaceSearch(faceWithBirthDate, 0.2),
        getForFaceSearch(face, 0.3),
      ];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson, asset));
      mocks.person.getByGroupId.mockResolvedValue(faceWithBirthDate.person!);
      mocks.person.create.mockResolvedValue(face.person!);

      await sut.handleRecognizeFaces({ id: noPerson.id });

      expect(mocks.person.create).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).toHaveBeenCalledTimes(1);
      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({
        faceIds: expect.arrayContaining([noPerson.id]),
        newPersonGroupId: faceWithBirthDate.person!.personGroupId,
      });
      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({
        faceIds: expect.not.arrayContaining([face.id]),
        newPersonGroupId: faceWithBirthDate.person!.personGroupId,
      });
    });

    it('should create a new person if the face is a core point with no person', async () => {
      const asset = AssetFactory.create();
      const [noPerson1, noPerson2] = [AssetFaceFactory.create({ assetId: asset.id }), AssetFaceFactory.create()];
      const person = PersonFactory.create();

      const faces = [getForFaceSearch(noPerson1, 0), getForFaceSearch(noPerson2, 0.3)];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson1, asset));
      mocks.person.createGroup.mockResolvedValue(PersonGroupFactory.create({ id: person.personGroupId }));
      mocks.person.create.mockResolvedValue(person);

      await sut.handleRecognizeFaces({ id: noPerson1.id });

      expect(mocks.person.createGroup).toHaveBeenCalledWith(asset.ownerId);
      expect(mocks.person.create).toHaveBeenCalledWith({
        ownerId: asset.ownerId,
        faceAssetId: noPerson1.id,
        personGroupId: person.personGroupId,
      });
      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({
        faceIds: [noPerson1.id],
        newPersonGroupId: person.personGroupId,
      });
    });

    it('should not create a person for a face found only in video frames', async () => {
      const asset = AssetFactory.create();
      const frameFace = AssetFaceFactory.create({ assetId: asset.id, frameTimestamp: 5000 });
      const other = AssetFaceFactory.create();

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue([getForFaceSearch(frameFace, 0), getForFaceSearch(other, 0.3)]);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(frameFace, asset));

      await sut.handleRecognizeFaces({ id: frameFace.id });

      expect(mocks.person.createGroup).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should create a person for a face found only in video frames when allowed', async () => {
      const asset = AssetFactory.create();
      const frameFace = AssetFaceFactory.create({ assetId: asset.id, frameTimestamp: 5000 });
      const other = AssetFaceFactory.create();
      const person = PersonFactory.create();

      mocks.systemMetadata.get.mockResolvedValue({
        machineLearning: { facialRecognition: { minFaces: 1 }, videoFrameAnalysis: { createPeople: true } },
      });
      mocks.search.searchFaces.mockResolvedValue([getForFaceSearch(frameFace, 0), getForFaceSearch(other, 0.3)]);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(frameFace, asset));
      mocks.person.createGroup.mockResolvedValue(PersonGroupFactory.create({ id: person.personGroupId }));
      mocks.person.create.mockResolvedValue(person);

      await sut.handleRecognizeFaces({ id: frameFace.id });

      expect(mocks.person.createGroup).toHaveBeenCalledWith(asset.ownerId);
    });

    it('should not create a person for a frame face whose matches are in too few assets', async () => {
      const asset = AssetFactory.create();
      const frameFace = AssetFaceFactory.create({ assetId: asset.id, frameTimestamp: 5000 });
      const other = AssetFactory.create();
      const sameAsset = [
        AssetFaceFactory.create({ assetId: other.id }),
        AssetFaceFactory.create({ assetId: other.id }),
      ];
      const matches = [getForFaceSearch(frameFace, 0), ...sameAsset.map((face) => getForFaceSearch(face, 0.3))];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { videoFrameAnalysis: { createPeople: true } } });
      mocks.search.searchFaces.mockResolvedValue(matches);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(frameFace, asset));

      await sut.handleRecognizeFaces({ id: frameFace.id });

      expect(mocks.search.searchFaces).toHaveBeenLastCalledWith(
        expect.objectContaining({ numResults: 12, maxDistance: 0.5, embedding: '[1, 2, 3, 4]' }),
      );
      expect(mocks.person.createGroup).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should create a person for a frame face that further matches show in enough assets', async () => {
      const asset = AssetFactory.create();
      const frameFace = AssetFaceFactory.create({ assetId: asset.id, frameTimestamp: 5000 });
      const other = AssetFactory.create();
      const sameAsset = [
        AssetFaceFactory.create({ assetId: other.id }),
        AssetFaceFactory.create({ assetId: other.id }),
      ];
      const closest = [getForFaceSearch(frameFace, 0), ...sameAsset.map((face) => getForFaceSearch(face, 0.3))];
      const person = PersonFactory.create();

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { videoFrameAnalysis: { createPeople: true } } });
      mocks.search.searchFaces.mockImplementation(({ numResults, hasPerson }) =>
        Promise.resolve(
          hasPerson ? [] : numResults > 3 ? [...closest, getForFaceSearch(AssetFaceFactory.create(), 0.4)] : closest,
        ),
      );
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(frameFace, asset));
      mocks.person.createGroup.mockResolvedValue(PersonGroupFactory.create({ id: person.personGroupId }));
      mocks.person.create.mockResolvedValue(person);

      await sut.handleRecognizeFaces({ id: frameFace.id });

      expect(mocks.person.createGroup).toHaveBeenCalledWith(asset.ownerId);
      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({
        faceIds: [frameFace.id],
        newPersonGroupId: person.personGroupId,
      });
    });

    it('should create a person for a face of the preview image however its matches are spread', async () => {
      const asset = AssetFactory.create();
      const previewFace = AssetFaceFactory.create({ assetId: asset.id });
      const other = AssetFactory.create();
      const sameAsset = [
        AssetFaceFactory.create({ assetId: other.id }),
        AssetFaceFactory.create({ assetId: other.id }),
      ];
      const person = PersonFactory.create();

      mocks.search.searchFaces.mockResolvedValue([
        getForFaceSearch(previewFace, 0),
        ...sameAsset.map((face) => getForFaceSearch(face, 0.3)),
      ]);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(previewFace, asset));
      mocks.person.createGroup.mockResolvedValue(PersonGroupFactory.create({ id: person.personGroupId }));
      mocks.person.create.mockResolvedValue(person);

      await sut.handleRecognizeFaces({ id: previewFace.id });

      expect(mocks.person.createGroup).toHaveBeenCalledWith(asset.ownerId);
    });

    it('should create a person in the matched group when the match belongs to another user', async () => {
      const asset = AssetFactory.create();
      const [noPerson, otherOwnerFace] = [
        AssetFaceFactory.create({ assetId: asset.id }),
        AssetFaceFactory.from().person().build(),
      ];
      const person = PersonFactory.create({
        ownerId: asset.ownerId,
        personGroupId: otherOwnerFace.person!.personGroupId,
      });

      const faces = [getForFaceSearch(noPerson, 0), getForFaceSearch(otherOwnerFace, 0.2)];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson, asset));
      mocks.person.create.mockResolvedValue(person);

      await sut.handleRecognizeFaces({ id: noPerson.id });

      expect(mocks.person.createGroup).not.toHaveBeenCalled();
      expect(mocks.person.create).toHaveBeenCalledWith({
        ownerId: asset.ownerId,
        faceAssetId: noPerson.id,
        personGroupId: otherOwnerFace.person!.personGroupId,
      });
      expect(mocks.person.reassignFaces).toHaveBeenCalledWith({
        faceIds: [noPerson.id],
        newPersonGroupId: otherOwnerFace.person!.personGroupId,
      });
    });

    it('should not queue face with no matches', async () => {
      const asset = AssetFactory.create();
      const face = AssetFaceFactory.create({ assetId: asset.id });
      const faces = [getForFaceSearch(face, 0)];

      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(face, asset));
      mocks.person.create.mockResolvedValue(PersonFactory.create());

      await sut.handleRecognizeFaces({ id: face.id });

      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.search.searchFaces).toHaveBeenCalledTimes(1);
      expect(mocks.person.create).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should defer non-core faces to end of queue', async () => {
      const asset = AssetFactory.create();
      const [noPerson1, noPerson2] = [AssetFaceFactory.create({ assetId: asset.id }), AssetFaceFactory.create()];

      const faces = [getForFaceSearch(noPerson1, 0), getForFaceSearch(noPerson2, 0.4)];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 3 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson1, asset));
      mocks.person.create.mockResolvedValue(PersonFactory.create());

      await sut.handleRecognizeFaces({ id: noPerson1.id });

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.FacialRecognition,
        data: { id: noPerson1.id, deferred: true },
      });
      expect(mocks.search.searchFaces).toHaveBeenCalledTimes(1);
      expect(mocks.person.create).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should not assign person to deferred non-core face with no matching person', async () => {
      const asset = AssetFactory.create();
      const [noPerson1, noPerson2] = [AssetFaceFactory.create({ assetId: asset.id }), AssetFaceFactory.create()];

      const faces = [getForFaceSearch(noPerson1, 0), getForFaceSearch(noPerson2, 0.4)];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 3 } } });
      mocks.search.searchFaces.mockResolvedValueOnce(faces).mockResolvedValueOnce([]);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson1, asset));
      mocks.person.create.mockResolvedValue(PersonFactory.create());

      await sut.handleRecognizeFaces({ id: noPerson1.id, deferred: true });

      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.search.searchFaces).toHaveBeenCalledTimes(2);
      expect(mocks.person.create).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });
  });

  describe('getStatistics', () => {
    it('should get correct number of person', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];

      mocks.person.getStatistics.mockResolvedValue({ assets: 3 });
      mocks.partner.getAll.mockResolvedValue([]);
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));
      await expect(sut.getStatistics(auth, person.personGroupId)).resolves.toEqual({ assets: 3 });
      expect(mocks.person.getStatistics).toHaveBeenCalledWith(
        person.personGroupId,
        { ownerId: auth.user.id, partnerIds: [] },
        { privateMode: false, userId: auth.user.id },
      );
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(auth.user.id, new Set(ids), PERSON_READ_ROLES);
    });

    it('should include all partners that are shown in the timeline', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      const ids = [{ personGroupId: person.personGroupId, ownerId: auth.user.id }];
      const inTimeline = UserFactory.create();
      const notInTimeline = UserFactory.create();

      mocks.person.getStatistics.mockResolvedValue({ assets: 3 });
      mocks.partner.getAll.mockResolvedValue([
        getForPartner(PartnerFactory.from({ inTimeline: true }).sharedBy(inTimeline).sharedWith(auth.user).build()),
        getForPartner(PartnerFactory.from({ inTimeline: false }).sharedBy(notInTimeline).sharedWith(auth.user).build()),
      ]);
      mocks.access.person.checkAccess.mockResolvedValue(new Set(ids));
      await expect(sut.getStatistics(auth, person.personGroupId)).resolves.toEqual({ assets: 3 });
      expect(mocks.person.getStatistics).toHaveBeenCalledWith(
        person.personGroupId,
        { ownerId: auth.user.id, partnerIds: [inTimeline.id, notInTimeline.id] },
        { privateMode: false, userId: auth.user.id },
      );
    });

    it('should require person.read permission', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      await expect(sut.getStatistics(auth, person.personGroupId)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.person.getStatistics).not.toHaveBeenCalled();
      expect(mocks.access.person.checkAccess).toHaveBeenCalledWith(
        auth.user.id,
        new Set([{ personGroupId: person.personGroupId, ownerId: auth.user.id }]),
        PERSON_READ_ROLES,
      );
    });
  });

  describe('upsertPeopleUsers', () => {
    it('should reject sharing a person with yourself', async () => {
      const auth = AuthFactory.create();

      await expect(
        sut.upsertPeopleUsers(auth, {
          personIds: [newUuid()],
          sharedWithIds: [auth.user.id],
          role: PersonUserRole.Read,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.personUser.createAll).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should share the given people', async () => {
      const auth = AuthFactory.create();
      const user = UserFactory.create({ id: auth.user.id });
      const sharedWith = UserFactory.create({ clusterGroupId: user.clusterGroupId });
      const personId = newUuid();

      mocks.access.person.checkAccess.mockResolvedValue(new Set([{ personGroupId: personId, ownerId: auth.user.id }]));
      mocks.user.get.mockResolvedValue(user);
      mocks.clusterGroup.getUsers.mockResolvedValue([user, sharedWith]);
      mocks.personUser.createAll.mockResolvedValue([]);

      await sut.upsertPeopleUsers(auth, {
        personIds: [personId],
        sharedWithIds: [sharedWith.id],
        role: PersonUserRole.Read,
      });

      expect(mocks.personUser.createAllForOwner).not.toHaveBeenCalled();
      expect(mocks.personUser.createAll).toHaveBeenCalledWith([
        { personGroupId: personId, sharedById: auth.user.id, sharedWithId: sharedWith.id, role: PersonUserRole.Read },
      ]);
    });

    it('should share every person owned by the user when type is everyone', async () => {
      const auth = AuthFactory.create();
      const user = UserFactory.create({ id: auth.user.id });
      const sharedWith = UserFactory.create({ clusterGroupId: user.clusterGroupId });

      mocks.user.get.mockResolvedValue(user);
      mocks.clusterGroup.getUsers.mockResolvedValue([user, sharedWith]);
      mocks.personUser.createAllForOwner.mockResolvedValue([]);

      await sut.upsertPeopleUsers(auth, {
        type: PeopleUsersUpsertType.Everyone,
        sharedWithIds: [sharedWith.id],
        role: PersonUserRole.Write,
      });

      expect(mocks.access.person.checkAccess).not.toHaveBeenCalled();
      expect(mocks.personUser.createAll).not.toHaveBeenCalled();
      expect(mocks.personUser.createAllForOwner).toHaveBeenCalledWith({
        ownerId: auth.user.id,
        sharedWithIds: [sharedWith.id],
        role: PersonUserRole.Write,
      });
    });

    it('should tell the owner and the users it was shared with', async () => {
      const auth = AuthFactory.create();
      const user = UserFactory.create({ id: auth.user.id });
      const sharedWith = UserFactory.create({ clusterGroupId: user.clusterGroupId });
      const personGroupId = newUuid();
      const share = { personGroupId, sharedById: auth.user.id, sharedWithId: sharedWith.id, role: PersonUserRole.Read };
      mocks.access.person.checkAccess.mockResolvedValue(new Set([{ personGroupId, ownerId: auth.user.id }]));
      mocks.user.get.mockResolvedValue(user);
      mocks.clusterGroup.getUsers.mockResolvedValue([user, sharedWith]);
      mocks.personUser.createAll.mockResolvedValue([
        { ...share, createdAt: newDate(), updatedAt: newDate(), updateId: newUuidV7() },
      ]);

      await sut.upsertPeopleUsers(auth, {
        personIds: [personGroupId],
        sharedWithIds: [sharedWith.id],
        role: share.role,
      });

      expectResourceEvents(mocks, {
        userIds: [auth.user.id, sharedWith.id],
        changed: [Resource.people(), Resource.searchPerson()],
      });
    });

    it('should not tell anyone when nothing was shared', async () => {
      const auth = AuthFactory.create();
      const user = UserFactory.create({ id: auth.user.id });
      const sharedWith = UserFactory.create({ clusterGroupId: user.clusterGroupId });
      mocks.user.get.mockResolvedValue(user);
      mocks.clusterGroup.getUsers.mockResolvedValue([user, sharedWith]);
      mocks.personUser.createAllForOwner.mockResolvedValue([]);

      await sut.upsertPeopleUsers(auth, {
        type: PeopleUsersUpsertType.Everyone,
        sharedWithIds: [sharedWith.id],
        role: PersonUserRole.Read,
      });

      expect(mocks.resource.send).not.toHaveBeenCalled();
    });
  });

  describe('removeUsersFromPeople', () => {
    it('should not tell anyone without update access', async () => {
      await expect(
        sut.removeUsersFromPeople(AuthFactory.create(), [{ personId: newUuid(), sharedWithId: newUuid() }]),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.personUser.deleteAll).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should tell the owner and the users that lost access', async () => {
      const auth = AuthFactory.create();
      const [removed, kept, neverShared] = [UserFactory.create(), UserFactory.create(), UserFactory.create()];
      const personId = newUuid();
      mocks.access.person.checkAccess.mockResolvedValue(new Set([{ personGroupId: personId, ownerId: auth.user.id }]));
      mocks.personUser.searchPeopleUsers.mockResolvedValue([
        newPersonShare({ personId, sharedById: auth.user.id, sharedWithId: removed.id }),
        newPersonShare({ personId, sharedById: auth.user.id, sharedWithId: kept.id }),
      ]);
      mocks.personUser.deleteAll.mockResolvedValue();

      await sut.removeUsersFromPeople(auth, [
        { personId, sharedWithId: removed.id },
        { personId, sharedWithId: neverShared.id },
      ]);

      expect(mocks.personUser.searchPeopleUsers).toHaveBeenCalledWith(auth.user.id, {
        direction: SharingDirection.SharedBy,
      });
      expectResourceEvents(mocks, {
        userIds: [auth.user.id, removed.id],
        changed: [Resource.people(), Resource.searchPerson()],
      });
    });

    it('should not tell anyone when nothing was shared', async () => {
      const auth = AuthFactory.create();
      const personId = newUuid();
      mocks.access.person.checkAccess.mockResolvedValue(new Set([{ personGroupId: personId, ownerId: auth.user.id }]));
      mocks.personUser.searchPeopleUsers.mockResolvedValue([]);
      mocks.personUser.deleteAll.mockResolvedValue();

      await sut.removeUsersFromPeople(auth, [{ personId, sharedWithId: newUuid() }]);

      expect(mocks.resource.send).not.toHaveBeenCalled();
    });

    it('should reject users outside the cluster group', async () => {
      const auth = AuthFactory.create();
      const user = UserFactory.create({ id: auth.user.id });
      const outsider = UserFactory.create();
      const personId = newUuid();

      mocks.access.person.checkAccess.mockResolvedValue(new Set([{ personGroupId: personId, ownerId: auth.user.id }]));
      mocks.user.get.mockResolvedValue(user);
      mocks.clusterGroup.getUsers.mockResolvedValue([user]);

      await expect(
        sut.upsertPeopleUsers(auth, { personIds: [personId], sharedWithIds: [outsider.id], role: PersonUserRole.Read }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.personUser.createAll).not.toHaveBeenCalled();
      expect(mocks.resource.send).not.toHaveBeenCalled();
    });
  });

  describe('mapFace', () => {
    it('should map a face', () => {
      const user = UserFactory.create();
      const person = PersonFactory.create({ ownerId: user.id });
      const face = AssetFaceFactory.from().person(person).build();

      expect(mapFaces(getForAssetFace(face))).toEqual({
        boundingBoxX1: 100,
        boundingBoxX2: 200,
        boundingBoxY1: 100,
        boundingBoxY2: 200,
        id: face.id,
        imageHeight: 500,
        imageWidth: 400,
        sourceType: SourceType.MachineLearning,
        frameTimestamp: null,
        isWholeAsset: false,
        person: mapPerson(person),
      });
    });

    it('should not map person if person is null', () => {
      expect(mapFaces(getForAssetFace(AssetFaceFactory.create())).person).toBeNull();
    });
  });
});
