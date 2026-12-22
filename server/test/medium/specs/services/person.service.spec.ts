import { Kysely, sql } from 'kysely';
import { DateTime } from 'luxon';
import { StorageCore } from 'src/cores/storage.core.js';
import { BulkIdErrorReason } from 'src/dtos/asset-ids.response.dto.js';
import { AssetEditAction, MirrorAxis } from 'src/dtos/editing.dto.js';
import { AssetFaceCreateDto, PersonSearchDto, PersonUserRole } from 'src/dtos/person.dto.js';
import { AssetFileType, AssetType, AssetVisibility, JobName, SourceType } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MachineLearningRepository } from 'src/repositories/machine-learning.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonSuggestionRepository } from 'src/repositories/person-suggestion.repository.js';
import { PersonUserRepository } from 'src/repositories/person-user.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WorkflowRepository } from 'src/repositories/workflow.repository.js';
import { DB } from 'src/schema/index.js';
import { PersonService } from 'src/services/person.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory, newEmbedding, newUuid } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = (db?: Kysely<DB>) => {
  return newMediumService(PersonService, {
    database: db || defaultDatabase,
    real: [
      AccessRepository,
      AssetJobRepository,
      ConfigRepository,
      CryptoRepository,
      DatabaseRepository,
      PersonRepository,
      PersonUserRepository,
      PersonSuggestionRepository,
      AssetRepository,
      AssetEditRepository,
      SystemMetadataRepository,
      UserRepository,
      ClusterGroupRepository,
      PartnerRepository,
      WorkflowRepository,
    ],
    mock: [ResourceRepository, JobRepository, LoggingRepository, StorageRepository, MachineLearningRepository],
  });
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
  // the placeholder for a person without a visible face lives under the media location
  StorageCore.setMediaLocation('/data');
});

const newPersonWithFace = async (ctx: ReturnType<typeof setup>['ctx'], ownerId: string, assetId: string) => {
  const { person } = await ctx.newPerson({ ownerId, name: 'Someone' });
  const { assetFace } = await ctx.newAssetFace({ assetId, personGroupId: person.personGroupId });
  return { person, assetFace };
};

const setupUnassign = async () => {
  const { sut, ctx } = setup();
  ctx.getMock(JobRepository).queueAll.mockResolvedValue();
  ctx.getMock(StorageRepository).unlink.mockResolvedValue();
  ctx.getMock(StorageRepository).unlinkDir.mockResolvedValue();
  const { user } = await ctx.newUser();
  const auth = factory.auth({ user });
  const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone', thumbnailPath: '/data/someone.jpg' });
  const { personGroupId } = person;
  const personRepo = ctx.get(PersonRepository);
  const newFace = async (
    asset: Parameters<typeof ctx.newAsset>[0] = {},
    face: Partial<Parameters<typeof ctx.newAssetFace>[0]> = {},
  ) => {
    const { asset: created } = await ctx.newAsset({ ownerId: user.id, ...asset });
    const { assetFace } = await ctx.newAssetFace({ assetId: created.id, personGroupId, ...face });
    return { assetId: created.id, faceId: assetFace.id };
  };
  const getFace = (id: string) =>
    ctx.database.selectFrom('asset_face').selectAll().where('id', '=', id).executeTakeFirst();
  const getPerson = () => personRepo.getByGroupId({ ownerId: user.id, personGroupId });
  return { sut, ctx, user, auth, personGroupId, personRepo, newFace, getFace, getPerson };
};

describe(PersonService.name, () => {
  describe('reassignFaces', () => {
    it('should require access to the person the auth user is assigning to', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user2.id });

      await expect(sut.reassignFaces(factory.auth({ user }), person.personGroupId, { data: [] })).rejects.toThrow(
        'Not found or no person.update access',
      );
    });

    it('should allow person owner access', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });

      await expect(sut.reassignFaces(factory.auth({ user }), person.personGroupId, { data: [] })).resolves.toEqual([]);
    });

    it('should not allow shared read only access', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user2.id });
      await ctx.newPersonUser({
        personGroupId: person.personGroupId,
        sharedById: user2.id,
        sharedWithId: user.id,
        role: PersonUserRole.Read,
      });

      await expect(
        sut.reassignFaces(factory.auth({ user }), person.personGroupId, {
          data: [{ personId: person.personGroupId, userId: user2.id, assetId: newUuid() }],
        }),
      ).rejects.toThrow('Not found or no person.update access');
    });

    it('should allow shared write access', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user2.id });
      await ctx.newPersonUser({
        personGroupId: person.personGroupId,
        sharedById: user2.id,
        sharedWithId: user.id,
        role: PersonUserRole.Write,
      });

      await expect(
        sut.reassignFaces(factory.auth({ user }), person.personGroupId, {
          data: [{ personId: person.personGroupId, userId: user2.id, assetId: newUuid() }],
        }),
      ).resolves.toEqual([expect.objectContaining({ id: person.personGroupId })]);
    });
  });

  describe('getAll', () => {
    it('should filter by sharing direction and user', async () => {
      const { ctx, sut } = setup(await getKyselyDB());
      const { user: user1 } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser({ clusterGroupId: user1.clusterGroupId });
      const { user: user3 } = await ctx.newUser({ clusterGroupId: user1.clusterGroupId });
      const { asset } = await ctx.newAsset({ ownerId: user1.id });

      const { person: sharedByMe } = await ctx.newPerson({ ownerId: user1.id, name: 'Shared by me' });
      const { person: notShared } = await ctx.newPerson({ ownerId: user1.id, name: 'Not shared' });
      const { person: sharedWithMe } = await ctx.newPerson({ ownerId: user3.id, name: 'Shared with me' });
      await ctx.newAssetFace({ assetId: asset.id, personGroupId: sharedByMe.personGroupId });
      await ctx.newAssetFace({ assetId: asset.id, personGroupId: notShared.personGroupId });
      await ctx.newAssetFace({ assetId: asset.id, personGroupId: sharedWithMe.personGroupId });
      await ctx.newPersonUser({
        personGroupId: sharedByMe.personGroupId,
        sharedById: user1.id,
        sharedWithId: user2.id,
      });
      await ctx.newPersonUser({
        personGroupId: sharedWithMe.personGroupId,
        sharedById: user3.id,
        sharedWithId: user1.id,
      });

      const auth = factory.auth({ user: user1 });
      const getIds = async (dto: Partial<PersonSearchDto>) => {
        const { people, total } = await sut.getAll(auth, { page: 1, size: 10, ...dto });
        expect(total).toBe(people.length);
        return people.map(({ id }) => id).toSorted();
      };

      await expect(getIds({})).resolves.toEqual(
        [sharedByMe.personGroupId, notShared.personGroupId, sharedWithMe.personGroupId].toSorted(),
      );
      await expect(getIds({ sharedById: user1.id })).resolves.toEqual([sharedByMe.personGroupId]);
      await expect(getIds({ sharedWithId: user2.id })).resolves.toEqual([sharedByMe.personGroupId]);
      await expect(getIds({ sharedWithId: user3.id })).resolves.toEqual([]);
      await expect(getIds({ sharedWithId: user1.id })).resolves.toEqual([sharedWithMe.personGroupId]);
      await expect(getIds({ sharedById: user3.id })).resolves.toEqual([sharedWithMe.personGroupId]);
      await expect(getIds({ sharedById: user2.id })).resolves.toEqual([]);
    });

    it('should filter by favorite and hidden', async () => {
      const { ctx, sut } = setup(await getKyselyDB());
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { person: favorite } = await ctx.newPerson({ ownerId: user.id, isFavorite: true });
      const { person: hidden } = await ctx.newPerson({ ownerId: user.id, isHidden: true });
      const { person: neither } = await ctx.newPerson({ ownerId: user.id });
      for (const person of [favorite, hidden, neither]) {
        await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
      }

      const auth = factory.auth({ user });
      const getIds = async (dto: Partial<PersonSearchDto>) => {
        const { people, total } = await sut.getAll(auth, { page: 1, size: 10, withHidden: true, ...dto });
        expect(total).toBe(people.length);
        return people.map(({ id }) => id).toSorted();
      };

      await expect(getIds({ isFavorite: true })).resolves.toEqual([favorite.personGroupId]);
      await expect(getIds({ isFavorite: false })).resolves.toEqual(
        [hidden.personGroupId, neither.personGroupId].toSorted(),
      );
      await expect(getIds({ isHidden: true })).resolves.toEqual([hidden.personGroupId]);
      await expect(getIds({ isHidden: false })).resolves.toEqual(
        [favorite.personGroupId, neither.personGroupId].toSorted(),
      );
      await expect(getIds({ isFavorite: true, isHidden: true })).resolves.toEqual([]);
    });

    it('should include hidden people when filtering by isHidden without withHidden', async () => {
      const { ctx, sut } = setup(await getKyselyDB());
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { person: hidden } = await ctx.newPerson({ ownerId: user.id, isHidden: true });
      const { person: visible } = await ctx.newPerson({ ownerId: user.id });
      await ctx.newAssetFace({ assetId: asset.id, personGroupId: hidden.personGroupId });
      await ctx.newAssetFace({ assetId: asset.id, personGroupId: visible.personGroupId });

      const auth = factory.auth({ user });

      await expect(sut.getAll(auth, { page: 1, size: 10, isHidden: true })).resolves.toEqual(
        expect.objectContaining({ people: [expect.objectContaining({ id: hidden.personGroupId })], total: 1 }),
      );
      await expect(sut.getAll(auth, { page: 1, size: 10, isHidden: false })).resolves.toEqual(
        expect.objectContaining({ people: [expect.objectContaining({ id: visible.personGroupId })], total: 1 }),
      );
    });
  });

  describe('getById', () => {
    it('should require person.read access', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });

      await expect(sut.getById(factory.auth(), person.personGroupId)).rejects.toThrow(
        'Not found or no person.read access',
      );
    });

    it('should return own version of shared person but copy over a shared name and birth date', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user2.id, name: "User2's person", birthDate: new Date() });
      await ctx.newPersonUser({ personGroupId: person.personGroupId, sharedById: user2.id, sharedWithId: user.id });

      await expect(sut.getById(factory.auth({ user }), person.personGroupId)).resolves.toEqual(
        expect.objectContaining({
          id: person.personGroupId,
          name: person.name,
          birthDate: expect.any(String),
          otherPeople: [expect.objectContaining({ sharedById: user2.id })],
        }),
      );
    });

    it('should include the users the person is shared by and shared with', async () => {
      const { ctx, sut } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: user1 } = await ctx.newUser({ clusterGroupId: owner.clusterGroupId });
      const { person } = await ctx.newPerson({ ownerId: owner.id });
      await ctx.newPersonUser({
        personGroupId: person.personGroupId,
        sharedById: owner.id,
        sharedWithId: user1.id,
        role: PersonUserRole.Write,
      });

      await expect(sut.getById(factory.auth({ user: owner }), person.personGroupId)).resolves.toEqual(
        expect.objectContaining({
          sharedBy: [],
          sharedWith: [expect.objectContaining({ id: user1.id, email: user1.email, role: PersonUserRole.Write })],
        }),
      );
      await expect(sut.getById(factory.auth({ user: user1 }), person.personGroupId)).resolves.toEqual(
        expect.objectContaining({
          sharedBy: [expect.objectContaining({ id: owner.id, email: owner.email, role: PersonUserRole.Write })],
          sharedWith: [],
        }),
      );
    });
  });

  describe('getThumbnail', () => {
    it('should require person.read access', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });

      await expect(sut.getThumbnail(factory.auth(), person.personGroupId)).rejects.toThrow(
        'Not found or no person.read access',
      );
    });

    it('should return own thumbnail path', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });

      await expect(sut.getThumbnail(factory.auth({ user }), person.personGroupId)).resolves.toEqual(
        expect.objectContaining({ path: person.thumbnailPath }),
      );
    });

    it('should fall back to shared thumbnail path', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user2.id });
      await ctx.newPersonUser({ personGroupId: person.personGroupId, sharedById: user2.id, sharedWithId: user.id });

      await expect(sut.getThumbnail(factory.auth({ user }), person.personGroupId)).resolves.toEqual(
        expect.objectContaining({ path: person.thumbnailPath }),
      );
    });

    it('should serve a placeholder if there is no (shared) thumbnail available', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id, thumbnailPath: undefined });
      await ctx.newPerson({ ownerId: user2.id, personGroupId: person.personGroupId });
      // the placeholder was made before
      ctx.getMock(StorageRepository).checkFileExists.mockResolvedValue(true);

      await expect(sut.getThumbnail(factory.auth({ user }), person.personGroupId)).resolves.toMatchObject({
        path: expect.stringMatching(/thumbs[/\\]\.person-placeholder[/\\]placeholder\.webp$/),
        contentType: 'image/webp',
      });
    });
  });

  describe('update', () => {
    it('should throw an error when there is no access', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user2.id });

      await expect(sut.update(factory.auth({ user }), person.personGroupId, { name: 'New name' })).rejects.toThrow(
        'Not found or no person.update access',
      );
    });

    it('should update the name and birth date for every user with write access', async () => {
      const { ctx, sut } = setup();
      const personRepo = ctx.get(PersonRepository);
      const { user } = await ctx.newUser();
      const { user: writer } = await ctx.newUser();
      const { user: reader } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: writer.id, name: 'Old name' });
      const { personGroupId } = person;
      await ctx.newPerson({ ownerId: reader.id, personGroupId, name: 'Old name' });
      await ctx.newPersonUser({
        personGroupId,
        sharedById: writer.id,
        sharedWithId: user.id,
        role: PersonUserRole.Write,
      });
      await ctx.newPersonUser({
        personGroupId,
        sharedById: reader.id,
        sharedWithId: user.id,
        role: PersonUserRole.Read,
      });

      await expect(
        sut.update(factory.auth({ user }), personGroupId, { name: 'New name', birthDate: '2000-01-01' }),
      ).resolves.toEqual(expect.objectContaining({ name: 'New name', birthDate: '2000-01-01' }));

      await expect(personRepo.getByGroupId({ ownerId: user.id, personGroupId })).resolves.toEqual(
        expect.objectContaining({ name: 'New name', birthDate: new Date('2000-01-01') }),
      );
      await expect(personRepo.getByGroupId({ ownerId: writer.id, personGroupId })).resolves.toEqual(
        expect.objectContaining({ name: 'New name', birthDate: new Date('2000-01-01') }),
      );
      await expect(personRepo.getByGroupId({ ownerId: reader.id, personGroupId })).resolves.toEqual(
        expect.objectContaining({ name: 'Old name', birthDate: null }),
      );
    });

    it('should only update the specified user when userId is provided', async () => {
      const { ctx, sut } = setup();
      const personRepo = ctx.get(PersonRepository);
      const { user } = await ctx.newUser();
      const { user: writer } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: writer.id, name: 'Old name' });
      const { personGroupId } = person;
      await ctx.newPersonUser({
        personGroupId,
        sharedById: writer.id,
        sharedWithId: user.id,
        role: PersonUserRole.Write,
      });

      await expect(
        sut.update(factory.auth({ user }), personGroupId, { name: 'New name', userId: writer.id }),
      ).resolves.toEqual(expect.objectContaining({ name: 'New name' }));

      await expect(personRepo.getByGroupId({ ownerId: writer.id, personGroupId })).resolves.toEqual(
        expect.objectContaining({ name: 'New name' }),
      );
      await expect(personRepo.getByGroupId({ ownerId: user.id, personGroupId })).resolves.toEqual(
        expect.objectContaining({ name: 'Old name' }),
      );
    });

    it('should only update personal properties for the current user', async () => {
      const { ctx, sut } = setup();
      const personRepo = ctx.get(PersonRepository);
      const { user } = await ctx.newUser();
      const { user: writer } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: writer.id, name: 'Old name' });
      const { personGroupId } = person;
      await ctx.newPersonUser({
        personGroupId,
        sharedById: writer.id,
        sharedWithId: user.id,
        role: PersonUserRole.Write,
      });

      await expect(
        sut.update(factory.auth({ user }), personGroupId, { name: 'New name', isFavorite: true, isHidden: true }),
      ).resolves.toEqual(expect.objectContaining({ name: 'New name', isFavorite: true, isHidden: true }));

      await expect(personRepo.getByGroupId({ ownerId: writer.id, personGroupId })).resolves.toEqual(
        expect.objectContaining({ name: 'New name', isFavorite: false, isHidden: false }),
      );
    });

    it('should not allow personal properties to be updated for another user', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: writer } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: writer.id });
      const { personGroupId } = person;
      await ctx.newPersonUser({
        personGroupId,
        sharedById: writer.id,
        sharedWithId: user.id,
        role: PersonUserRole.Write,
      });

      await expect(
        sut.update(factory.auth({ user }), personGroupId, { isFavorite: true, userId: writer.id }),
      ).rejects.toThrow('Only name and birthDate can be updated for other users');
    });
  });

  describe('delete', () => {
    it('should throw an error when there is no access', async () => {
      const { sut } = setup();
      const auth = factory.auth();
      const personId = factory.uuid();
      await expect(sut.delete(auth, personId, {})).rejects.toThrow('Not found or no person.delete access');
    });

    it('should delete the person', async () => {
      const { sut, ctx } = setup();
      const personRepo = ctx.get(PersonRepository);
      const storageMock = ctx.getMock(StorageRepository);
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const auth = factory.auth({ user });
      storageMock.unlink.mockResolvedValue();
      storageMock.unlinkDir.mockResolvedValue();

      await expect(personRepo.getByGroupId(person)).resolves.toEqual(
        expect.objectContaining({ personGroupId: person.personGroupId }),
      );
      await expect(sut.delete(auth, person.personGroupId, {})).resolves.toBeUndefined();
      await expect(personRepo.getByGroupId(person)).resolves.toBeUndefined();

      expect(storageMock.unlink).toHaveBeenCalledWith(person.thumbnailPath);
    });
  });

  describe('deleteAll', () => {
    it('should throw an error when there is no access', async () => {
      const { sut } = setup();
      const auth = factory.auth();
      const personId = factory.uuid();
      await expect(sut.deleteAll(auth, { ids: [personId] })).rejects.toThrow('Not found or no person.delete access');
    });

    it('should delete the person', async () => {
      const { sut, ctx } = setup();
      const storageMock = ctx.getMock(StorageRepository);
      const personRepo = ctx.get(PersonRepository);
      const { user } = await ctx.newUser();
      const { person: person1 } = await ctx.newPerson({ ownerId: user.id });
      const { person: person2 } = await ctx.newPerson({ ownerId: user.id });
      const auth = factory.auth({ user });
      storageMock.unlink.mockResolvedValue();
      storageMock.unlinkDir.mockResolvedValue();

      await expect(
        sut.deleteAll(auth, { ids: [person1.personGroupId, person2.personGroupId] }),
      ).resolves.toBeUndefined();
      await expect(personRepo.getByGroupId(person1)).resolves.toBeUndefined();
      await expect(personRepo.getByGroupId(person2)).resolves.toBeUndefined();

      expect(storageMock.unlink).toHaveBeenCalledTimes(2);
      expect(storageMock.unlink).toHaveBeenCalledWith(person1.thumbnailPath);
      expect(storageMock.unlink).toHaveBeenCalledWith(person2.thumbnailPath);
    });
  });

  describe('handleDetectFaces', () => {
    it('should prefer an edited preview file', async () => {
      const { sut, ctx } = setup();
      const config = await ctx.getConfig();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newExif({ assetId: asset.id, description: '' });
      await ctx.newAssetFile({
        assetId: asset.id,
        type: AssetFileType.Preview,
        isEdited: true,
        path: 'edited_file.jpg',
      });
      await ctx.newAssetFile({
        assetId: asset.id,
        type: AssetFileType.Preview,
        isEdited: false,
        path: 'unedited_file.jpg',
      });
      ctx
        .getMock(MachineLearningRepository)
        .detectFaces.mockResolvedValue({ imageHeight: 42, imageWidth: 69, faces: [] });

      await sut.handleDetectFaces({ id: asset.id });

      expect(ctx.getMock(MachineLearningRepository).detectFaces).toHaveBeenCalledWith(
        'edited_file.jpg',
        config.machineLearning.facialRecognition,
      );
    });

    it('should show a face detected on an edited preview where it is in the edited image', async () => {
      const { sut, ctx } = setup(await getKyselyDB());
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, width: 200, height: 400 });
      await ctx.newExif({ assetId: asset.id, exifImageWidth: 400, exifImageHeight: 200 });
      await ctx.newEdits(asset.id, { edits: [{ action: AssetEditAction.Rotate, parameters: { angle: 90 } }] });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, isEdited: true, path: 'edited.jpg' });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      ctx.getMock(MachineLearningRepository).detectFaces.mockResolvedValue({
        imageWidth: 100,
        imageHeight: 200,
        faces: [{ boundingBox: { x1: 10, y1: 20, x2: 30, y2: 60 }, embedding: newEmbedding(), score: 0.9 }],
      });

      await sut.handleDetectFaces({ id: asset.id });

      await expect(sut.getFacesById(factory.auth({ user }), { id: asset.id })).resolves.toEqual([
        expect.objectContaining({
          boundingBoxX1: 20,
          boundingBoxY1: 40,
          boundingBoxX2: 60,
          boundingBoxY2: 120,
          imageWidth: 200,
          imageHeight: 400,
        }),
      ]);
    });

    it('should keep the existing face when detecting again on an edited preview', async () => {
      const { sut, ctx } = setup(await getKyselyDB());
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, width: 200, height: 400 });
      await ctx.newExif({ assetId: asset.id, exifImageWidth: 400, exifImageHeight: 200 });
      await ctx.newEdits(asset.id, { edits: [{ action: AssetEditAction.Rotate, parameters: { angle: 90 } }] });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, isEdited: true, path: 'edited.jpg' });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      ctx.getMock(MachineLearningRepository).detectFaces.mockResolvedValue({
        imageWidth: 100,
        imageHeight: 200,
        faces: [{ boundingBox: { x1: 10, y1: 20, x2: 30, y2: 60 }, embedding: newEmbedding(), score: 0.9 }],
      });
      await sut.handleDetectFaces({ id: asset.id });
      const [face] = await sut.getFacesById(factory.auth({ user }), { id: asset.id });

      await sut.handleDetectFaces({ id: asset.id });

      await expect(sut.getFacesById(factory.auth({ user }), { id: asset.id })).resolves.toEqual([
        expect.objectContaining({ id: face.id }),
      ]);
    });

    it('should keep the candidates and the date of the last detection that looked for turned faces', async () => {
      const { sut, ctx } = setup(await getKyselyDB());
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, width: 400, height: 200 });
      await ctx.newExif({ assetId: asset.id, exifImageWidth: 400, exifImageHeight: 200 });
      await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, path: 'preview.jpg' });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const faces = [{ boundingBox: { x1: 10, y1: 20, x2: 30, y2: 60 }, embedding: newEmbedding(), score: 0.65 }];
      const candidate = {
        boundingBox: { x1: 200, y1: 20, x2: 260, y2: 90 },
        score: 0.5,
        landmarks: [
          [250, 70],
          [210, 70],
          [230, 55],
          [245, 35],
          [215, 35],
        ] as [number, number][],
        angle: 180,
      };
      const detectFaces = ctx.getMock(MachineLearningRepository).detectFaces;
      const candidates = () =>
        ctx.database
          .selectFrom('asset_face_candidate')
          .select(['boundingBoxX1', 'boundingBoxY2', 'imageWidth', 'score', 'angle', 'landmarks'])
          .where('assetId', '=', asset.id)
          .execute();
      const checkedAt = async () => {
        const status = await ctx.database
          .selectFrom('asset_job_status')
          .select('facesRotationCheckedAt')
          .where('assetId', '=', asset.id)
          .executeTakeFirstOrThrow();
        return status.facesRotationCheckedAt;
      };

      detectFaces.mockResolvedValue({ imageWidth: 400, imageHeight: 200, faces, candidates: [candidate] });
      await sut.handleDetectFaces({ id: asset.id });

      await expect(sut.getFacesById(factory.auth({ user }), { id: asset.id })).resolves.toHaveLength(1);
      await expect(candidates()).resolves.toEqual([
        {
          boundingBoxX1: 200,
          boundingBoxY2: 90,
          imageWidth: 400,
          score: 0.5,
          angle: 180,
          landmarks: [250, 70, 210, 70, 230, 55, 245, 35, 215, 35],
        },
      ]);
      const checked = await checkedAt();
      expect(checked).toEqual(expect.any(Date));

      detectFaces.mockResolvedValue({ imageWidth: 400, imageHeight: 200, faces, candidates: [] });
      await sut.handleDetectFaces({ id: asset.id });

      await expect(candidates()).resolves.toEqual([]);
      await expect(checkedAt()).resolves.toEqual(expect.any(Date));

      // a service that does not look for turned faces answers the faces alone
      detectFaces.mockResolvedValue({ imageWidth: 400, imageHeight: 200, faces: [] });
      await sut.handleDetectFaces({ id: asset.id });

      await expect(sut.getFacesById(factory.auth({ user }), { id: asset.id })).resolves.toEqual([]);
      await expect(checkedAt()).resolves.toBeNull();
      const missing = await Array.fromAsync(ctx.get(AssetJobRepository).streamForDetectFacesJob(false, true));
      expect(missing).toContainEqual({ id: asset.id });
    });
  });

  describe('handleQueueRecognizeFaces', () => {
    it('should delete all people and queue faces for recognition', async () => {
      const { sut, ctx } = setup();
      const jobRepo = ctx.getMock(JobRepository);
      ctx.getMock(StorageRepository).unlink.mockResolvedValue();
      ctx.getMock(StorageRepository).unlinkDir.mockResolvedValue();
      jobRepo.waitForQueueCompletion.mockResolvedValue();
      jobRepo.getJobCounts.mockResolvedValue({ active: 0, waiting: 0, completed: 0, delayed: 0, failed: 0 });
      jobRepo.queueAll.mockResolvedValue();
      jobRepo.queue.mockResolvedValue();

      const { user } = await ctx.newUser();
      const { user: user1 } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { asset: assetUser1 } = await ctx.newAsset({ ownerId: user1.id });
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { person: personUser1 } = await ctx.newPerson({ ownerId: user1.id });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
      const { assetFace: assetFaceUser1 } = await ctx.newAssetFace({
        assetId: assetUser1.id,
        personGroupId: personUser1.personGroupId,
      });

      await sut.handleQueueRecognizeFaces({ force: true });

      await expect(ctx.database.selectFrom('person').selectAll().execute()).resolves.toHaveLength(0);
      expect(jobRepo.queueAll).toHaveBeenCalledWith(
        expect.objectContaining([
          { name: JobName.FacialRecognition, data: { id: assetFace.id, deferred: false } },
          { name: JobName.FacialRecognition, data: { id: assetFaceUser1.id, deferred: false } },
        ]),
      );
      // the suggestions are worked out again once these faces are recognized
      expect(jobRepo.queue).toHaveBeenCalledWith({ name: JobName.PersonSuggestionsQueueAll, data: { force: true } });
    });

    it('should only delete all people of a specified cluster group and queue their faces for recognition', async () => {
      const { sut, ctx } = setup();
      const jobRepo = ctx.getMock(JobRepository);
      ctx.getMock(StorageRepository).unlink.mockResolvedValue();
      ctx.getMock(StorageRepository).unlinkDir.mockResolvedValue();
      jobRepo.waitForQueueCompletion.mockResolvedValue();
      jobRepo.getJobCounts.mockResolvedValue({ active: 0, waiting: 0, completed: 0, delayed: 0, failed: 0 });
      jobRepo.queueAll.mockResolvedValue();
      jobRepo.queue.mockResolvedValue();

      const { user } = await ctx.newUser();
      const { user: user1 } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { asset: assetUser1 } = await ctx.newAsset({ ownerId: user1.id });
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { person: personUser1 } = await ctx.newPerson({ ownerId: user1.id });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
      const { assetFace: assetFaceUser1 } = await ctx.newAssetFace({
        assetId: assetUser1.id,
        personGroupId: personUser1.personGroupId,
      });

      await sut.handleQueueRecognizeFaces({ force: true, clusterGroupId: user.clusterGroupId });

      await expect(ctx.database.selectFrom('person').selectAll().execute()).resolves.toHaveLength(1);
      expect(jobRepo.queueAll).toHaveBeenCalledWith(
        expect.objectContaining([{ name: JobName.FacialRecognition, data: { id: assetFace.id, deferred: false } }]),
      );
      expect(jobRepo.queueAll).not.toHaveBeenCalledWith(
        expect.objectContaining([
          { name: JobName.FacialRecognition, data: { id: assetFace.id, deferred: false } },
          { name: JobName.FacialRecognition, data: { id: assetFaceUser1.id, deferred: false } },
        ]),
      );
    });
  });

  describe('mergePeople', () => {
    it('should merge people of multiple users', async () => {
      const { sut, ctx } = setup();
      const storageMock = ctx.getMock(StorageRepository);
      const { user: user1 } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser({ clusterGroupId: user1.clusterGroupId });
      const { person: person1 } = await ctx.newPerson({ ownerId: user1.id, name: undefined });
      const { person: person2 } = await ctx.newPerson({ ownerId: user1.id });
      await ctx.newPerson({
        ownerId: user2.id,
        personGroupId: person1.personGroupId,
      });
      await ctx.newPerson({
        ownerId: user2.id,
        personGroupId: person2.personGroupId,
        name: undefined,
      });
      const { asset } = await ctx.newAsset({ ownerId: user2.id });
      await ctx.newAssetFace({ assetId: asset.id, personGroupId: person2.personGroupId });
      storageMock.unlink.mockResolvedValue();
      storageMock.unlinkDir.mockResolvedValue();

      const auth = factory.auth({ user: user1 });

      await sut.mergePeople(auth, { ids: [person1.personGroupId, person2.personGroupId] });
      const user1People = await Array.fromAsync(ctx.get(PersonRepository).getAll({ ownerId: user1.id }));
      const user2People = await Array.fromAsync(ctx.get(PersonRepository).getAll({ ownerId: user2.id }));
      expect(user1People).toEqual([expect.objectContaining({ personGroupId: person1.personGroupId })]);
      expect(user2People).toEqual([expect.objectContaining({ personGroupId: person1.personGroupId })]);
      await expect(ctx.get(PersonRepository).getFaces(asset.id, { viewingUserId: asset.ownerId })).resolves.toEqual([
        expect.objectContaining({ personGroupId: person1.personGroupId }),
      ]);
    });

    it('should skip people with a different name', async () => {
      const { sut, ctx } = setup();
      const storageMock = ctx.getMock(StorageRepository);
      const { user: user1 } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser({ clusterGroupId: user1.clusterGroupId });
      const { person: person1 } = await ctx.newPerson({ ownerId: user1.id });
      const { person: person2 } = await ctx.newPerson({ ownerId: user1.id });
      await ctx.newPerson({
        ownerId: user2.id,
        personGroupId: person1.personGroupId,
        name: 'Person 1',
      });
      await ctx.newPerson({
        ownerId: user2.id,
        personGroupId: person2.personGroupId,
        name: 'Person 2',
      });
      storageMock.unlink.mockResolvedValue();
      storageMock.unlinkDir.mockResolvedValue();

      const auth = factory.auth({ user: user1 });

      await sut.mergePeople(auth, { ids: [person1.personGroupId, person2.personGroupId] });
      const user1People = await Array.fromAsync(ctx.get(PersonRepository).getAll({ ownerId: user1.id }));
      const user2People = await Array.fromAsync(ctx.get(PersonRepository).getAll({ ownerId: user2.id }));
      expect(user1People).toEqual([expect.objectContaining({ personGroupId: person1.personGroupId })]);
      expect(user2People).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ personGroupId: person1.personGroupId }),
          expect.objectContaining({ personGroupId: person2.personGroupId }),
        ]),
      );
    });

    it('should skip people with a different birth date', async () => {
      const { sut, ctx } = setup();
      const storageMock = ctx.getMock(StorageRepository);
      const { user: user1 } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser({ clusterGroupId: user1.clusterGroupId });
      const { person: person1 } = await ctx.newPerson({ ownerId: user1.id });
      const { person: person2 } = await ctx.newPerson({ ownerId: user1.id });
      await ctx.newPerson({
        ownerId: user2.id,
        personGroupId: person1.personGroupId,
        birthDate: DateTime.now().minus({ years: 1 }).toJSDate(),
      });
      await ctx.newPerson({
        ownerId: user2.id,
        personGroupId: person2.personGroupId,
        birthDate: DateTime.now().minus({ years: 2 }).toJSDate(),
      });
      storageMock.unlink.mockResolvedValue();
      storageMock.unlinkDir.mockResolvedValue();

      const auth = factory.auth({ user: user1 });

      await sut.mergePeople(auth, { ids: [person1.personGroupId, person2.personGroupId] });
      const user1People = await Array.fromAsync(ctx.get(PersonRepository).getAll({ ownerId: user1.id }));
      const user2People = await Array.fromAsync(ctx.get(PersonRepository).getAll({ ownerId: user2.id }));
      expect(user1People).toEqual([expect.objectContaining({ personGroupId: person1.personGroupId })]);
      expect(user2People).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ personGroupId: person1.personGroupId }),
          expect.objectContaining({ personGroupId: person2.personGroupId }),
        ]),
      );
    });
  });

  describe('createFace', () => {
    it('should store and retrieve the face as-is when there are no edits', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 200, height: 200 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 200,
        imageHeight: 200,
        x: 50,
        y: 50,
        width: 150,
        height: 150,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      // retrieve an asset's faces
      const faces = sut.getFacesById(auth, { id: asset.id });

      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 50,
            boundingBoxX2: 200,
            boundingBoxY2: 200,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Crop)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 150, height: 200 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Crop,
            parameters: {
              x: 50,
              y: 50,
              width: 150,
              height: 200,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 150,
        imageHeight: 200,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      // retrieve an asset's faces
      const faces = sut.getFacesById(auth, { id: asset.id });

      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 0,
            boundingBoxY1: 0,
            boundingBoxX2: 100,
            boundingBoxY2: 100,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });

      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toHaveLength(1);
      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 50,
            boundingBoxX2: 150,
            boundingBoxY2: 150,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Rotate 90)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 100, height: 200 });
      await ctx.newExif({ assetId: asset.id, exifImageWidth: 200, exifImageHeight: 100 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Rotate,
            parameters: {
              angle: 90,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 100,
        imageHeight: 200,
        x: 25,
        y: 50,
        width: 10,
        height: 10,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: expect.closeTo(25, 1),
            boundingBoxY1: expect.closeTo(50, 1),
            boundingBoxX2: expect.closeTo(35, 1),
            boundingBoxY2: expect.closeTo(60, 1),
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 65,
            boundingBoxX2: 60,
            boundingBoxY2: 75,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Mirror Horizontal)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 200, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 100, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 200,
        imageHeight: 100,
        x: 50,
        y: 25,
        width: 100,
        height: 50,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 25,
            boundingBoxX2: 150,
            boundingBoxY2: 75,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 25,
            boundingBoxX2: 150,
            boundingBoxY2: 75,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Crop + Rotate)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 200, height: 150 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Crop,
            parameters: {
              x: 50,
              y: 0,
              width: 150,
              height: 200,
            },
          },
          {
            action: AssetEditAction.Rotate,
            parameters: {
              angle: 90,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 200,
        imageHeight: 150,
        x: 50,
        y: 25,
        width: 10,
        height: 20,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: expect.closeTo(50, 1),
            boundingBoxY1: expect.closeTo(25, 1),
            boundingBoxX2: expect.closeTo(60, 1),
            boundingBoxY2: expect.closeTo(45, 1),
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 75,
            boundingBoxY1: 140,
            boundingBoxX2: 95,
            boundingBoxY2: 150,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Crop + Mirror)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 150, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 100, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Crop,
            parameters: {
              x: 50,
              y: 0,
              width: 150,
              height: 100,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 150,
        imageHeight: 100,
        x: 25,
        y: 25,
        width: 75,
        height: 50,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 25,
            boundingBoxY1: 25,
            boundingBoxX2: 100,
            boundingBoxY2: 75,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 100,
            boundingBoxY1: 25,
            boundingBoxX2: 175,
            boundingBoxY2: 75,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Rotate + Mirror)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 200, height: 150 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 150 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Rotate,
            parameters: {
              angle: 90,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 200,
        imageHeight: 150,
        x: 50,
        y: 25,
        width: 15,
        height: 20,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: expect.closeTo(50, 1),
            boundingBoxY1: expect.closeTo(25, 1),
            boundingBoxX2: expect.closeTo(65, 1),
            boundingBoxY2: expect.closeTo(45, 1),
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 25,
            boundingBoxY1: 50,
            boundingBoxX2: 45,
            boundingBoxY2: 65,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Crop + Rotate + Mirror)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 150, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Crop,
            parameters: {
              x: 50,
              y: 25,
              width: 100,
              height: 150,
            },
          },
          {
            action: AssetEditAction.Rotate,
            parameters: {
              angle: 270,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 150,
        imageHeight: 150,
        x: 25,
        y: 50,
        width: 75,
        height: 50,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 25,
            boundingBoxY1: 49,
            boundingBoxX2: 99,
            boundingBoxY2: 100,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 75,
            boundingBoxX2: 100,
            boundingBoxY2: 150,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates with multiple mirrors in sequence', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 100, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 100, exifImageWidth: 100 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Vertical,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 100,
        imageHeight: 100,
        x: 10,
        y: 10,
        width: 80,
        height: 80,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 10,
            boundingBoxY1: 10,
            boundingBoxX2: 90,
            boundingBoxY2: 90,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 10,
            boundingBoxY1: 10,
            boundingBoxX2: 90,
            boundingBoxY2: 90,
          }),
        ]),
      );
    });

    it('should properly handle exif orientation when creating a face on an edited asset', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 100, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 100, orientation: '6' });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Vertical,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 100,
        imageHeight: 100,
        x: 10,
        y: 10,
        width: 80,
        height: 80,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 110,
            boundingBoxY1: 10,
            boundingBoxX2: 190,
            boundingBoxY2: 90,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 10,
            boundingBoxY1: 10,
            boundingBoxX2: 90,
            boundingBoxY2: 90,
          }),
        ]),
      );
    });
  });

  describe('upsertPeopleUsers', () => {
    it('should throw error for sharedWith users that are not in the same cluster group', async () => {
      const { sut, ctx } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: user1 } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: owner.id });
      const auth = factory.auth({ user: owner });

      await expect(
        sut.upsertPeopleUsers(auth, {
          personIds: [person.personGroupId],
          sharedWithIds: [user1.id],
          role: PersonUserRole.Read,
        }),
      ).rejects.toThrow('All users must be in the same cluster group');

      await expect(sut.getUsersForPeople(auth, {})).resolves.toHaveLength(0);
    });

    it('should add user to person', async () => {
      const { sut, ctx } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: user1 } = await ctx.newUser({ clusterGroupId: owner.clusterGroupId });
      const { person } = await ctx.newPerson({ ownerId: owner.id });
      const auth = factory.auth({ user: owner });

      await sut.upsertPeopleUsers(auth, {
        personIds: [person.personGroupId],
        sharedWithIds: [user1.id],
        role: PersonUserRole.Read,
      });

      await expect(sut.getUsersForPeople(auth, {})).resolves.toEqual([
        expect.objectContaining({
          sharedBy: expect.objectContaining({ id: owner.id }),
          sharedWith: expect.objectContaining({ id: user1.id }),
        }),
      ]);
    });

    it('should update the name and birthdate when sharing to an existing copy', async () => {
      const { sut, ctx } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: user1 } = await ctx.newUser({ clusterGroupId: owner.clusterGroupId });
      const { person } = await ctx.newPerson({ ownerId: owner.id, name: 'Owner name', birthDate: '1990-01-01' });
      await ctx.newPerson({ ownerId: user1.id, personGroupId: person.personGroupId, name: '', birthDate: null });

      await sut.upsertPeopleUsers(factory.auth({ user: owner }), {
        personIds: [person.personGroupId],
        sharedWithIds: [user1.id],
        role: PersonUserRole.Read,
      });

      await expect(sut.getById(factory.auth({ user: user1 }), person.personGroupId)).resolves.toEqual(
        expect.objectContaining({ name: 'Owner name', birthDate: '1990-01-01' }),
      );
    });

    it('should skip updating when sharing to an existing copy with values', async () => {
      const { sut, ctx } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: user1 } = await ctx.newUser({ clusterGroupId: owner.clusterGroupId });
      const { person } = await ctx.newPerson({ ownerId: owner.id, name: 'Owner name', birthDate: '1990-01-01' });
      await ctx.newPerson({
        ownerId: user1.id,
        personGroupId: person.personGroupId,
        name: 'User1 name',
        birthDate: '2000-02-02',
      });

      await sut.upsertPeopleUsers(factory.auth({ user: owner }), {
        personIds: [person.personGroupId],
        sharedWithIds: [user1.id],
        role: PersonUserRole.Read,
      });

      await expect(sut.getById(factory.auth({ user: user1 }), person.personGroupId)).resolves.toEqual(
        expect.objectContaining({ name: 'User1 name', birthDate: '2000-02-02' }),
      );
    });
  });

  describe('removeUsersFromPeople', () => {
    it('should work with an empty list', async () => {
      const { sut, ctx } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: sharedWith } = await ctx.newUser({ clusterGroupId: owner.clusterGroupId });
      const { person } = await ctx.newPerson({ ownerId: owner.id });
      const auth = factory.auth({ user: owner });

      await sut.upsertPeopleUsers(auth, {
        personIds: [person.personGroupId],
        sharedWithIds: [sharedWith.id],
        role: PersonUserRole.Read,
      });

      await sut.removeUsersFromPeople(auth, []);

      await expect(sut.getUsersForPeople(auth, {})).resolves.toHaveLength(1);
    });

    it('should throw an error when there is no access', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { user: owner } = await ctx.newUser({ clusterGroupId: user.clusterGroupId });
      const { person } = await ctx.newPerson({ ownerId: owner.id });
      const auth = factory.auth({ user });

      await expect(
        sut.removeUsersFromPeople(auth, [{ personId: person.personGroupId, sharedWithId: user.id }]),
      ).rejects.toThrow('Not found or no person.update access');
    });

    it('should delete only the requested person and user pairs', async () => {
      const { sut, ctx } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: user1 } = await ctx.newUser({ clusterGroupId: owner.clusterGroupId });
      const { user: user2 } = await ctx.newUser({ clusterGroupId: owner.clusterGroupId });
      const { person: person1 } = await ctx.newPerson({ ownerId: owner.id });
      const { person: person2 } = await ctx.newPerson({ ownerId: owner.id });
      const auth = factory.auth({ user: owner });

      await sut.upsertPeopleUsers(auth, {
        personIds: [person1.personGroupId, person2.personGroupId],
        sharedWithIds: [user1.id, user2.id],
        role: PersonUserRole.Read,
      });

      await expect(sut.getUsersForPeople(auth, {})).resolves.toHaveLength(4);

      await sut.removeUsersFromPeople(auth, [
        { personId: person1.personGroupId, sharedWithId: user1.id },
        { personId: person2.personGroupId, sharedWithId: user2.id },
      ]);

      const shares = await sut.getUsersForPeople(auth, {});
      expect(shares).toHaveLength(2);
      expect(shares).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ personId: person1.personGroupId, sharedWithId: user2.id }),
          expect.objectContaining({ personId: person2.personGroupId, sharedWithId: user1.id }),
        ]),
      );
    });

    it('should not delete the same pair shared by another user', async () => {
      const { sut, ctx } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: otherOwner } = await ctx.newUser({ clusterGroupId: owner.clusterGroupId });
      const { user: sharedWith } = await ctx.newUser({ clusterGroupId: owner.clusterGroupId });
      const { person } = await ctx.newPerson({ ownerId: owner.id });
      await ctx.newPerson({ ownerId: otherOwner.id, personGroupId: person.personGroupId });

      const auth = factory.auth({ user: owner });
      const otherAuth = factory.auth({ user: otherOwner });
      const dto = { personIds: [person.personGroupId], sharedWithIds: [sharedWith.id], role: PersonUserRole.Read };

      await sut.upsertPeopleUsers(auth, dto);
      await sut.upsertPeopleUsers(otherAuth, dto);

      await sut.removeUsersFromPeople(auth, [{ personId: person.personGroupId, sharedWithId: sharedWith.id }]);

      await expect(sut.getUsersForPeople(auth, {})).resolves.toEqual([]);
      await expect(sut.getUsersForPeople(otherAuth, {})).resolves.toEqual([
        expect.objectContaining({ personId: person.personGroupId, sharedWithId: sharedWith.id }),
      ]);
    });
  });

  describe('createFace in a video frame', () => {
    it('should store a located face at a moment of the video', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      const { asset: video } = await ctx.newAsset({
        ownerId: user.id,
        type: AssetType.Video,
        width: 1920,
        height: 1080,
        duration: 30_000,
      });
      await ctx.newExif({ assetId: video.id, exifImageWidth: 1920, exifImageHeight: 1080 });

      await sut.createFace(auth, {
        assetId: video.id,
        personId: person.personGroupId,
        imageWidth: 1280,
        imageHeight: 720,
        x: 600,
        y: 100,
        width: 80,
        height: 90,
        frameTimestamp: 12_345,
      });

      const [face] = await sut.getFacesById(auth, { id: video.id });
      expect(face).toEqual(
        expect.objectContaining({
          person: expect.objectContaining({ id: person.personGroupId }),
          imageWidth: 1280,
          imageHeight: 720,
          boundingBoxX1: 600,
          boundingBoxY1: 100,
          boundingBoxX2: 680,
          boundingBoxY2: 190,
          sourceType: SourceType.Manual,
          frameTimestamp: 12_345,
          isWholeAsset: false,
        }),
      );
      await expect(
        ctx.get(PersonRepository).getByGroupId({ ownerId: user.id, personGroupId: person.personGroupId }),
      ).resolves.toMatchObject({ faceAssetId: face.id });

      // a located face, not a whole-asset mark: adding the person again is a duplicate and removal keeps it
      await expect(sut.addToAssets(auth, person.personGroupId, { ids: [video.id] })).resolves.toEqual([
        { id: video.id, success: false, error: BulkIdErrorReason.DUPLICATE },
      ]);
      await expect(sut.removeFromAssets(auth, person.personGroupId, { ids: [video.id] })).resolves.toEqual([
        { id: video.id, success: false, error: BulkIdErrorReason.VALIDATION },
      ]);
      await expect(sut.getFacesById(auth, { id: video.id })).resolves.toEqual([
        expect.objectContaining({ id: face.id, frameTimestamp: 12_345 }),
      ]);
    });

    it('should prefer a frame face over a whole-video mark as the feature photo', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      const { asset: marked } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      await ctx.newExif({ assetId: marked.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { asset: video } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video, duration: 10_000 });
      await ctx.newExif({ assetId: video.id, exifImageWidth: 640, exifImageHeight: 480 });
      await sut.addToAssets(auth, person.personGroupId, { ids: [marked.id] });

      await sut.createFace(auth, {
        assetId: video.id,
        personId: person.personGroupId,
        imageWidth: 640,
        imageHeight: 480,
        x: 10,
        y: 10,
        width: 50,
        height: 50,
        frameTimestamp: 4000,
      });
      await sut.createNewFeaturePhoto([{ ownerId: user.id, personGroupId: person.personGroupId }]);

      const [frameFace] = await sut.getFacesById(auth, { id: video.id });
      await expect(
        ctx.get(PersonRepository).getByGroupId({ ownerId: user.id, personGroupId: person.personGroupId }),
      ).resolves.toMatchObject({ faceAssetId: frameFace.id });
    });

    it('should store a given embedding for facial recognition', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      const { asset: video } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video, duration: 10_000 });
      await ctx.newExif({ assetId: video.id, exifImageWidth: 640, exifImageHeight: 480 });
      const embedding = Array.from({ length: 512 }, (_, index) => Math.sin(index + 1));

      await sut.createFace(auth, {
        assetId: video.id,
        personId: person.personGroupId,
        imageWidth: 640,
        imageHeight: 480,
        x: 10,
        y: 10,
        width: 50,
        height: 50,
        frameTimestamp: 4000,
        embedding,
      });

      const [face] = await sut.getFacesById(auth, { id: video.id });
      expect(face).toMatchObject({ frameTimestamp: 4000, sourceType: SourceType.Manual, isWholeAsset: false });
      const { rows } = await sql<{ distance: number }>`
        select "embedding" <=> ${JSON.stringify(embedding)}::vector as "distance"
        from "face_search" where "faceId" = ${face.id}
      `.execute(ctx.database);
      expect(rows).toHaveLength(1);
      expect(rows[0].distance).toBeCloseTo(0, 5);
    });

    it('should refuse a frame timestamp on a photo or past the end of the video', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      const { asset: photo } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      await ctx.newExif({ assetId: photo.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { asset: video } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video, duration: 10_000 });
      await ctx.newExif({ assetId: video.id, exifImageWidth: 640, exifImageHeight: 480 });
      const box = { imageWidth: 640, imageHeight: 480, x: 10, y: 10, width: 50, height: 50 };

      await expect(
        sut.createFace(auth, { assetId: photo.id, personId: person.personGroupId, ...box, frameTimestamp: 0 }),
      ).rejects.toThrow('A frame timestamp can only be set for a video');
      await expect(
        sut.createFace(auth, { assetId: video.id, personId: person.personGroupId, ...box, frameTimestamp: 10_001 }),
      ).rejects.toThrow('Frame timestamp is past the end of the video');
      await expect(sut.getFacesById(auth, { id: photo.id })).resolves.toEqual([]);
      await expect(sut.getFacesById(auth, { id: video.id })).resolves.toEqual([]);
    });
  });

  describe('addToAssets', () => {
    it('should mark videos and photos with a whole-asset face', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      const { asset: video } = await ctx.newAsset({
        ownerId: user.id,
        type: AssetType.Video,
        width: 1920,
        height: 1080,
      });
      await ctx.newExif({ assetId: video.id, exifImageWidth: 1920, exifImageHeight: 1080 });
      const { asset: photo } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image, width: 400, height: 300 });
      await ctx.newExif({ assetId: photo.id, exifImageWidth: 4000, exifImageHeight: 3000 });
      const auth = factory.auth({ user });

      await expect(sut.addToAssets(auth, person.personGroupId, { ids: [video.id, photo.id] })).resolves.toEqual([
        { id: video.id, success: true },
        { id: photo.id, success: true },
      ]);

      await expect(sut.getFacesById(auth, { id: video.id })).resolves.toEqual([
        expect.objectContaining({
          person: expect.objectContaining({ id: person.personGroupId }),
          imageWidth: 1920,
          imageHeight: 1080,
          boundingBoxX1: 0,
          boundingBoxY1: 0,
          boundingBoxX2: 1920,
          boundingBoxY2: 1080,
          sourceType: SourceType.Manual,
          isWholeAsset: true,
        }),
      ]);
      await expect(sut.getFacesById(auth, { id: photo.id })).resolves.toEqual([
        expect.objectContaining({ boundingBoxX2: 4000, boundingBoxY2: 3000, isWholeAsset: true }),
      ]);
      await expect(sut.getStatistics(auth, person.personGroupId)).resolves.toEqual({ assets: 2 });
      await expect(
        ctx.get(PersonRepository).getByGroupId({ ownerId: user.id, personGroupId: person.personGroupId }),
      ).resolves.toMatchObject({ faceAssetId: expect.any(String) });

      await expect(sut.addToAssets(auth, person.personGroupId, { ids: [video.id] })).resolves.toEqual([
        { id: video.id, success: false, error: BulkIdErrorReason.DUPLICATE },
      ]);
      await expect(sut.getFacesById(auth, { id: video.id })).resolves.toHaveLength(1);
    });

    it('should not mark an asset the person is already detected on', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset: photo } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      await ctx.newExif({ assetId: photo.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { person } = await newPersonWithFace(ctx, user.id, photo.id);

      await expect(sut.addToAssets(factory.auth({ user }), person.personGroupId, { ids: [photo.id] })).resolves.toEqual(
        [{ id: photo.id, success: false, error: BulkIdErrorReason.DUPLICATE }],
      );
    });

    it('should refuse assets of other users and private assets outside private mode', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const { user: other } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      const { asset: foreign } = await ctx.newAsset({ ownerId: other.id, type: AssetType.Video });
      const { asset: hidden } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image, isPrivate: true });
      await ctx.newExif({ assetId: hidden.id, exifImageWidth: 640, exifImageHeight: 480 });

      await expect(
        sut.addToAssets(factory.auth({ user }), person.personGroupId, { ids: [foreign.id, hidden.id] }),
      ).resolves.toEqual([
        { id: foreign.id, success: false, error: BulkIdErrorReason.NO_PERMISSION },
        { id: hidden.id, success: false, error: BulkIdErrorReason.NO_PERMISSION },
      ]);

      await expect(
        sut.addToAssets(factory.auth({ user, session: { privateMode: true } }), person.personGroupId, {
          ids: [hidden.id],
        }),
      ).resolves.toEqual([{ id: hidden.id, success: true }]);
    });

    it('should refuse a person of another user', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { user: other } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: other.id, name: 'Someone' });
      const { asset: video } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      await ctx.newExif({ assetId: video.id, exifImageWidth: 640, exifImageHeight: 480 });

      await expect(sut.addToAssets(factory.auth({ user }), person.personGroupId, { ids: [video.id] })).rejects.toThrow(
        'Not found or no person.read access',
      );
    });
  });

  describe('removeFromAssets', () => {
    it('should remove marks and keep located faces', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { asset: marked } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      await ctx.newExif({ assetId: marked.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { asset: detected } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      await ctx.newExif({ assetId: detected.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { asset: without } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      await ctx.newExif({ assetId: without.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { person, assetFace } = await newPersonWithFace(ctx, user.id, detected.id);
      await sut.addToAssets(auth, person.personGroupId, { ids: [marked.id] });

      await expect(
        sut.removeFromAssets(auth, person.personGroupId, { ids: [marked.id, detected.id, without.id] }),
      ).resolves.toEqual([
        { id: marked.id, success: true },
        { id: detected.id, success: false, error: BulkIdErrorReason.VALIDATION },
        { id: without.id, success: false, error: BulkIdErrorReason.NOT_FOUND },
      ]);

      await expect(sut.getFacesById(auth, { id: marked.id })).resolves.toEqual([]);
      await expect(sut.getFacesById(auth, { id: detected.id })).resolves.toEqual([
        expect.objectContaining({ id: assetFace.id, isWholeAsset: false }),
      ]);
    });
  });

  describe('unassignFaces', () => {
    it('should take the person off every kind of face and keep the rows and embeddings', async () => {
      const { sut, ctx, auth, personGroupId, personRepo, newFace, getFace, getPerson } = await setupUnassign();
      const kept = await newFace();
      const photo = await newFace();
      await ctx.database
        .insertInto('face_search')
        .values({ faceId: photo.faceId, embedding: newEmbedding() })
        .execute();
      const frame = await newFace({ type: AssetType.Video }, { frameTimestamp: 1500 });
      const drawn = await newFace({}, { sourceType: SourceType.Manual });
      const { assetFace: mark } = await ctx.newAssetFace({
        assetId: drawn.assetId,
        personGroupId,
        sourceType: SourceType.Manual,
        isWholeAsset: true,
      });
      const { person: other } = await ctx.newPerson({ ownerId: auth.user.id });
      const { assetFace: otherFace } = await ctx.newAssetFace({
        assetId: photo.assetId,
        personGroupId: other.personGroupId,
      });
      await personRepo.update({ ownerId: auth.user.id, personGroupId, faceAssetId: photo.faceId });

      const ids = [photo.assetId, frame.assetId, drawn.assetId];
      await expect(sut.unassignFaces(auth, personGroupId, { ids })).resolves.toEqual({
        results: ids.map((id) => ({ id, success: true })),
        personDeleted: false,
        unmatchableFaces: 1,
      });

      for (const { faceId } of [photo, frame, drawn]) {
        await expect(getFace(faceId)).resolves.toMatchObject({ personGroupId: null, deletedAt: null });
      }
      await expect(
        ctx.database.selectFrom('face_search').select('faceId').where('faceId', '=', photo.faceId).execute(),
      ).resolves.toHaveLength(1);
      await expect(getFace(mark.id)).resolves.toBeUndefined();
      await expect(getFace(otherFace.id)).resolves.toMatchObject({ personGroupId: other.personGroupId });
      await expect(getFace(kept.faceId)).resolves.toMatchObject({ personGroupId });
      // the feature photo was one of the faces, so the person got another one
      await expect(getPerson()).resolves.toMatchObject({ name: 'Someone', faceAssetId: kept.faceId });
      // nothing is remembered about who the faces were
      await expect(
        ctx.database.selectFrom('person_suggestion').select('id').where('ownerId', '=', auth.user.id).execute(),
      ).resolves.toEqual([]);
    });

    it('should delete the person with the last face', async () => {
      const { sut, ctx, auth, personGroupId, newFace, getFace, getPerson } = await setupUnassign();
      const first = await newFace();
      const second = await newFace();
      // hidden by a crop of its asset, which does not keep a person
      const cropped = await newFace({}, { isVisible: false });

      await expect(sut.unassignFaces(auth, personGroupId, { ids: [first.assetId] })).resolves.toMatchObject({
        personDeleted: false,
      });
      await expect(sut.unassignFaces(auth, personGroupId, { ids: [second.assetId] })).resolves.toMatchObject({
        personDeleted: true,
      });

      await expect(getPerson()).resolves.toBeUndefined();
      expect(ctx.getMock(StorageRepository).unlink).toHaveBeenCalledWith('/data/someone.jpg');
      for (const { faceId } of [first, second, cropped]) {
        await expect(getFace(faceId)).resolves.toMatchObject({ personGroupId: null });
      }
    });

    it.each([
      { name: 'archived', asset: { visibility: AssetVisibility.Archive } },
      { name: 'locked', asset: { visibility: AssetVisibility.Locked } },
      { name: 'private', asset: { isPrivate: true } },
      { name: 'trashed', asset: { deletedAt: new Date() } },
    ])('should keep a person who still has a face on an asset that is $name', async ({ asset }) => {
      const { sut, auth, personGroupId, newFace, getFace, getPerson } = await setupUnassign();
      const shown = await newFace();
      const other = await newFace(asset);

      await expect(sut.unassignFaces(auth, personGroupId, { ids: [shown.assetId] })).resolves.toMatchObject({
        personDeleted: false,
      });

      await expect(getPerson()).resolves.toMatchObject({ name: 'Someone' });
      await expect(getFace(other.faceId)).resolves.toMatchObject({ personGroupId });
    });

    it('should leave the faces and the person of another user in the group alone', async () => {
      const { sut, ctx, user, auth, personGroupId, personRepo, newFace, getFace, getPerson } = await setupUnassign();
      const own = await newFace();
      const { user: partner } = await ctx.newUser({ clusterGroupId: user.clusterGroupId });
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: user.id });
      await personRepo.create({ ownerId: partner.id, personGroupId, name: 'Theirs' });
      const { asset } = await ctx.newAsset({ ownerId: partner.id });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId });

      await expect(sut.unassignFaces(auth, personGroupId, { ids: [own.assetId, asset.id] })).resolves.toEqual({
        results: [
          { id: own.assetId, success: true },
          { id: asset.id, success: false, error: BulkIdErrorReason.NO_PERMISSION },
        ],
        personDeleted: true,
        unmatchableFaces: 0,
      });

      await expect(getPerson()).resolves.toBeUndefined();
      await expect(getFace(own.faceId)).resolves.toMatchObject({ personGroupId: null });
      await expect(getFace(assetFace.id)).resolves.toMatchObject({ personGroupId });
      await expect(personRepo.getByGroupId({ ownerId: partner.id, personGroupId })).resolves.toMatchObject({
        name: 'Theirs',
      });
    });

    it('should need access to the person', async () => {
      const { sut, ctx, personGroupId, newFace, getFace } = await setupUnassign();
      const { assetId, faceId } = await newFace();
      const { user: stranger } = await ctx.newUser();

      await expect(
        sut.unassignFaces(factory.auth({ user: stranger }), personGroupId, { ids: [assetId] }),
      ).rejects.toThrow('Not found or no person.update access');
      await expect(getFace(faceId)).resolves.toMatchObject({ personGroupId });
    });
  });

  describe('getAssetCounts', () => {
    it('should count people and the assets a removal would take them off', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { asset: first } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      await ctx.newExif({ assetId: first.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { asset: second } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      await ctx.newExif({ assetId: second.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { asset: third } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      await ctx.newExif({ assetId: third.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { person: detected } = await newPersonWithFace(ctx, user.id, first.id);
      const { person: marked } = await ctx.newPerson({ ownerId: user.id, name: 'Marked' });
      await sut.addToAssets(auth, detected.personGroupId, { ids: [second.id] });
      await sut.addToAssets(auth, marked.personGroupId, { ids: [first.id, second.id] });

      const counts = await sut.getAssetCounts(auth, { assetIds: [first.id, second.id, third.id] });
      expect(counts).toHaveLength(2);
      expect(counts).toEqual(
        expect.arrayContaining([
          { personId: detected.personGroupId, count: 2, removableCount: 1 },
          { personId: marked.personGroupId, count: 2, removableCount: 2 },
        ]),
      );
    });
  });

  describe('whole-asset marks', () => {
    it('should prefer a located face as the feature photo', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { asset: marked } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      await ctx.newExif({ assetId: marked.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { asset: photo } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      await ctx.newExif({ assetId: photo.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      await sut.addToAssets(auth, person.personGroupId, { ids: [marked.id] });
      const { assetFace } = await ctx.newAssetFace({ assetId: photo.id, personGroupId: person.personGroupId });

      await sut.createNewFeaturePhoto([{ ownerId: user.id, personGroupId: person.personGroupId }]);

      await expect(
        ctx.get(PersonRepository).getByGroupId({ ownerId: user.id, personGroupId: person.personGroupId }),
      ).resolves.toMatchObject({ faceAssetId: assetFace.id });
    });

    it('should delete the marks of a deleted person instead of leaving them without a person', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      ctx.getMock(StorageRepository).unlink.mockResolvedValue();
      ctx.getMock(StorageRepository).unlinkDir.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { asset: marked } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      await ctx.newExif({ assetId: marked.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { asset: detected } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      await ctx.newExif({ assetId: detected.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { person, assetFace } = await newPersonWithFace(ctx, user.id, detected.id);
      await sut.addToAssets(auth, person.personGroupId, { ids: [marked.id] });

      await sut.delete(auth, person.personGroupId, {});

      await expect(sut.getFacesById(auth, { id: marked.id })).resolves.toEqual([]);
      await expect(sut.getFacesById(auth, { id: detected.id })).resolves.toEqual([
        expect.objectContaining({ id: assetFace.id, person: null }),
      ]);
    });

    it('should keep one mark per asset when people are merged', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      ctx.getMock(StorageRepository).unlink.mockResolvedValue();
      ctx.getMock(StorageRepository).unlinkDir.mockResolvedValue();
      const { user } = await ctx.newUser();
      const auth = factory.auth({ user });
      const { asset: video } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      await ctx.newExif({ assetId: video.id, exifImageWidth: 640, exifImageHeight: 480 });
      const { person: target } = await ctx.newPerson({ ownerId: user.id, name: 'Target' });
      const { person: source } = await ctx.newPerson({ ownerId: user.id });
      await sut.addToAssets(auth, target.personGroupId, { ids: [video.id] });
      await sut.addToAssets(auth, source.personGroupId, { ids: [video.id] });

      await sut.mergePeople(auth, { ids: [target.personGroupId, source.personGroupId] });

      await expect(sut.getFacesById(auth, { id: video.id })).resolves.toEqual([
        expect.objectContaining({ person: expect.objectContaining({ id: target.personGroupId }), isWholeAsset: true }),
      ]);
    });
  });

  describe('private mode', () => {
    it('should hide people whose faces are only on private assets outside private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset: plain } = await ctx.newAsset({ ownerId: user.id });
      const { asset: hidden } = await ctx.newAsset({ ownerId: user.id, isPrivate: true });
      const { person: visible } = await newPersonWithFace(ctx, user.id, plain.id);
      const { person: secret } = await newPersonWithFace(ctx, user.id, hidden.id);

      const off = await sut.getAll(factory.auth({ user }), { withHidden: false, page: 1, size: 10 });
      expect(off.total).toBe(1);
      expect(off.people.map(({ id }) => id)).toEqual([visible.personGroupId]);

      const on = await sut.getAll(factory.auth({ user, session: { privateMode: true } }), {
        withHidden: false,
        page: 1,
        size: 10,
      });
      expect(on.total).toBe(2);
      expect(on.people.map(({ id }) => id).sort()).toEqual([visible.personGroupId, secret.personGroupId].sort());
    });

    it('should only count visible assets in the person statistics', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset: plain } = await ctx.newAsset({ ownerId: user.id });
      const { asset: hidden } = await ctx.newAsset({ ownerId: user.id, isPrivate: true });
      const { person } = await newPersonWithFace(ctx, user.id, plain.id);
      await ctx.newAssetFace({ assetId: hidden.id, personGroupId: person.personGroupId });

      await expect(sut.getStatistics(factory.auth({ user }), person.personGroupId)).resolves.toEqual({ assets: 1 });
      await expect(
        sut.getStatistics(factory.auth({ user, session: { privateMode: true } }), person.personGroupId),
      ).resolves.toEqual({ assets: 2 });
    });

    it('should treat a private feature photo as a missing thumbnail outside private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { asset: hidden } = await ctx.newAsset({ ownerId: user.id, isPrivate: true });
      const { person } = await ctx.newPerson({
        ownerId: user.id,
        name: 'Someone',
        thumbnailPath: '/data/thumbs/person.jpeg',
      });
      const { assetFace } = await ctx.newAssetFace({ assetId: hidden.id, personGroupId: person.personGroupId });
      await ctx
        .get(PersonRepository)
        .update({ ownerId: user.id, personGroupId: person.personGroupId, faceAssetId: assetFace.id });

      // the placeholder was made before
      ctx.getMock(StorageRepository).checkFileExists.mockResolvedValue(true);

      // outside private mode the cut is never served: no other face is visible, so the placeholder is
      await expect(sut.getThumbnail(factory.auth({ user }), person.personGroupId)).resolves.toMatchObject({
        path: expect.stringMatching(/thumbs[/\\]\.person-placeholder[/\\]placeholder\.webp$/),
      });
      await expect(
        sut.getThumbnail(factory.auth({ user, session: { privateMode: true } }), person.personGroupId),
      ).resolves.toMatchObject({ path: '/data/thumbs/person.jpeg' });
    });

    it('should prefer a shared thumbnail over the placeholder when the own one is hidden', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser();
      const { asset: hidden } = await ctx.newAsset({ ownerId: user.id, isPrivate: true });
      const { person } = await ctx.newPerson({ ownerId: user.id, thumbnailPath: '/data/thumbs/own.webp' });
      const { assetFace } = await ctx.newAssetFace({ assetId: hidden.id, personGroupId: person.personGroupId });
      await ctx
        .get(PersonRepository)
        .update({ ownerId: user.id, personGroupId: person.personGroupId, faceAssetId: assetFace.id });
      const { person: shared } = await ctx.newPerson({
        ownerId: user2.id,
        personGroupId: person.personGroupId,
        thumbnailPath: '/data/thumbs/shared.webp',
      });
      await ctx.newPersonUser({ personGroupId: person.personGroupId, sharedById: user2.id, sharedWithId: user.id });

      // no face of the person is on an asset the caller may see outside private mode
      await expect(sut.getThumbnail(factory.auth({ user }), person.personGroupId)).resolves.toMatchObject({
        path: shared.thumbnailPath,
      });
      await expect(
        sut.getThumbnail(factory.auth({ user, session: { privateMode: true } }), person.personGroupId),
      ).resolves.toMatchObject({ path: '/data/thumbs/own.webp' });
    });

    it('should prefer a non-private face when choosing a new feature photo', async () => {
      const { sut, ctx } = setup();
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();
      const { user } = await ctx.newUser();
      const { asset: hidden } = await ctx.newAsset({ ownerId: user.id, isPrivate: true });
      const { asset: plain } = await ctx.newAsset({ ownerId: user.id });
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      await ctx.newAssetFace({ assetId: hidden.id, personGroupId: person.personGroupId });
      const { assetFace: plainFace } = await ctx.newAssetFace({
        assetId: plain.id,
        personGroupId: person.personGroupId,
      });

      await sut.createNewFeaturePhoto([{ ownerId: user.id, personGroupId: person.personGroupId }]);

      await expect(
        ctx.get(PersonRepository).getByGroupId({ ownerId: user.id, personGroupId: person.personGroupId }),
      ).resolves.toMatchObject({ faceAssetId: plainFace.id });
    });
  });
});
