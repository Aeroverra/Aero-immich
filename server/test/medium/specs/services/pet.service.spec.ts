import { Kysely } from 'kysely';
import { BulkIdErrorReason } from 'src/dtos/asset-ids.response.dto.js';
import { PersonUserRole } from 'src/dtos/person.dto.js';
import {
  AssetFileType,
  AssetVisibility,
  JobName,
  JobStatus,
  PersonSuggestionStatus,
  PetSpecies,
  SourceType,
} from 'src/enum.js';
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
import { DetectedPet, MachineLearningRepository } from 'src/repositories/machine-learning.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonSuggestionRepository } from 'src/repositories/person-suggestion.repository.js';
import { PersonUserRepository } from 'src/repositories/person-user.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { PetRepository } from 'src/repositories/pet.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WorkflowRepository } from 'src/repositories/workflow.repository.js';
import { DB } from 'src/schema/index.js';
import { PersonSuggestionService } from 'src/services/person-suggestion.service.js';
import { PersonService } from 'src/services/person.service.js';
import { PetService } from 'src/services/pet.service.js';
import { clearConfigCache } from 'src/utils/config.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory, newEmbedding } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const options = {
  real: [
    AccessRepository,
    AssetEditRepository,
    AssetJobRepository,
    AssetRepository,
    ClusterGroupRepository,
    ConfigRepository,
    CryptoRepository,
    DatabaseRepository,
    PartnerRepository,
    PersonRepository,
    PersonSuggestionRepository,
    PersonUserRepository,
    PetRepository,
    SystemMetadataRepository,
    UserRepository,
    WorkflowRepository,
  ],
  mock: [JobRepository, LoggingRepository, MachineLearningRepository, ResourceRepository, StorageRepository],
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

/** a unit vector close to the axis of an animal: the same animal is about 0.1 apart, others are 1 apart */
const embed = (animal: number, photo: number) => {
  const values = Array.from({ length: 512 }, () => 0);
  values[animal] = 1;
  values[100 + photo] = 0.3;
  const norm = Math.hypot(...values);
  return `[${values.map((value) => value / norm)}]`;
};

const left = { x1: 0, y1: 0, x2: 400, y2: 400 };
const right = { x1: 500, y1: 0, x2: 900, y2: 400 };

const newPet = (animal: number, photo: number, dto: Partial<DetectedPet> = {}): DetectedPet => ({
  boundingBox: left,
  embedding: embed(animal, photo),
  score: 0.9,
  species: PetSpecies.Dog,
  ...dto,
});

const setup = async () => {
  const { sut, ctx } = newMediumService(PetService, { database: defaultDatabase, ...options });
  const { sut: personService, ctx: personCtx } = newMediumService(PersonService, {
    database: defaultDatabase,
    ...options,
  });
  personCtx.getMock(JobRepository).queueAll.mockResolvedValue();
  personCtx.getMock(StorageRepository).unlink.mockResolvedValue();
  const setConfig = async (config: Record<string, unknown>) => {
    clearConfigCache();
    await ctx
      .get(SystemMetadataRepository)
      .set('system-config' as never, { machineLearning: { petRecognition: { enabled: true, ...config } } } as never);
  };
  await setConfig({});

  const jobs = ctx.getMock(JobRepository);
  jobs.queue.mockResolvedValue();
  jobs.queueAll.mockResolvedValue();
  jobs.run.mockResolvedValue(JobStatus.Success);
  jobs.waitForQueueCompletion.mockResolvedValue();
  jobs.getJobCounts.mockResolvedValue({ active: 0, completed: 0, failed: 0, delayed: 0, waiting: 0 });

  const { user } = await ctx.newUser();
  const detect = async (assetId: string, pets: DetectedPet[]) => {
    ctx.getMock(MachineLearningRepository).detectPets.mockResolvedValue({ imageHeight: 1000, imageWidth: 1000, pets });
    await expect(sut.handleDetectPets({ id: assetId })).resolves.toBe(JobStatus.Success);
  };
  const getPets = (assetId: string) =>
    ctx.database
      .selectFrom('asset_face')
      .leftJoin('pet_search', 'pet_search.faceId', 'asset_face.id')
      .select(['asset_face.id', 'asset_face.personGroupId', 'pet_search.species', 'pet_search.modelName'])
      .where('asset_face.assetId', '=', assetId)
      .orderBy('asset_face.boundingBoxX1')
      .execute();
  const newPhoto = async (pets?: DetectedPet[], dto: { visibility?: AssetVisibility; ownerId?: string } = {}) => {
    const { asset } = await ctx.newAsset({ ownerId: user.id, ...dto });
    await ctx.newExif({ assetId: asset.id, exifImageHeight: 1000, exifImageWidth: 1000 });
    await ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Preview, path: 'preview.jpg' });
    await ctx.newJobStatus({ assetId: asset.id });
    if (pets) {
      await detect(asset.id, pets);
    }
    return asset.id;
  };
  const recognize = async (...assetIds: string[]) => {
    for (const assetId of assetIds) {
      for (const { id } of await getPets(assetId)) {
        await sut.handleRecognizePet({ id, deferred: true });
      }
    }
  };
  const getMissing = async () => {
    const ids: string[] = [];
    for await (const { id } of ctx.get(AssetJobRepository).streamForDetectPetsJob(false, 'pet-recognition-large')) {
      ids.push(id);
    }
    return ids;
  };
  /** a named dog, recognized in three photos */
  const newRecognizedDog = async (animal = 1) => {
    const photos = [
      await newPhoto([newPet(animal, 1)]),
      await newPhoto([newPet(animal, 2)]),
      await newPhoto([newPet(animal, 3)]),
    ];
    await recognize(...photos);
    await recognize(...photos);
    const [{ personGroupId }] = await getPets(photos[0]);
    await ctx.get(PersonRepository).update({ ownerId: user.id, personGroupId: personGroupId!, name: 'Rex' });
    return { photos, personGroupId: personGroupId! };
  };
  const getPerson = (personGroupId: string) =>
    ctx.get(PersonRepository).getByGroupId({ ownerId: user.id, personGroupId });

  return {
    sut,
    ctx,
    personService,
    user,
    auth: factory.auth({ user }),
    jobs,
    setConfig,
    detect,
    getPets,
    getPerson,
    getMissing,
    newPhoto,
    newRecognizedDog,
    recognize,
  };
};

describe(PetService.name, () => {
  describe('handleDetectPets', () => {
    it('should store the pets of a photo and queue their recognition', async () => {
      const { ctx, getPets, jobs, newPhoto } = await setup();
      const id = await newPhoto([newPet(1, 1), newPet(2, 1, { boundingBox: right, species: PetSpecies.Cat })]);

      const pets = await getPets(id);
      expect(pets).toEqual([
        expect.objectContaining({ species: 'dog', modelName: 'pet-recognition-large', personGroupId: null }),
        expect.objectContaining({ species: 'cat', modelName: 'pet-recognition-large', personGroupId: null }),
      ]);
      expect(jobs.queueAll).toHaveBeenCalledWith([
        { name: JobName.PetRecognitionQueueAll, data: { force: false } },
        ...pets.map(({ id }) => ({ name: JobName.PetRecognition, data: { id } })),
      ]);
      const status = await ctx.database
        .selectFrom('asset_job_status')
        .select('petsDetectedAt')
        .where('assetId', '=', id)
        .executeTakeFirstOrThrow();
      expect(status.petsDetectedAt).toBeInstanceOf(Date);
    });

    it('should keep a pet and its name when the photo is read again, and drop one that is gone', async () => {
      const { detect, getPets, newPhoto, newRecognizedDog } = await setup();
      const { photos, personGroupId } = await newRecognizedDog();
      const [before] = await getPets(photos[0]);

      await detect(photos[0], [newPet(1, 1, { boundingBox: { x1: 20, y1: 10, x2: 410, y2: 400 } })]);
      await expect(getPets(photos[0])).resolves.toEqual([before]);
      expect(before.personGroupId).toBe(personGroupId);

      const stray = await newPhoto([newPet(5, 1)]);
      await detect(stray, []);
      await expect(getPets(stray)).resolves.toEqual([]);
    });

    it('should recognize a box drawn by hand around a pet, and never delete it', async () => {
      const { ctx, detect, getPets, newPhoto, user } = await setup();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Rex' });
      await ctx.get(PetRepository).setSpecies(person.personGroupId, PetSpecies.Dog);
      const id = await newPhoto();
      const { assetFace } = await ctx.newAssetFace({
        assetId: id,
        personGroupId: person.personGroupId,
        sourceType: SourceType.Manual,
        imageHeight: 1000,
        imageWidth: 1000,
        boundingBoxX1: 0,
        boundingBoxY1: 0,
        boundingBoxX2: 390,
        boundingBoxY2: 390,
      });

      await detect(id, [newPet(1, 1)]);
      await expect(getPets(id)).resolves.toEqual([
        expect.objectContaining({ id: assetFace.id, species: 'dog', personGroupId: person.personGroupId }),
      ]);

      await detect(id, []);
      await expect(getPets(id)).resolves.toEqual([expect.objectContaining({ id: assetFace.id, species: null })]);
    });

    it('should not touch the faces of people', async () => {
      const { ctx, detect, newPhoto, user } = await setup();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      const id = await newPhoto();
      const { assetFace } = await ctx.newAssetFace({
        assetId: id,
        personGroupId: person.personGroupId,
        imageHeight: 1000,
        imageWidth: 1000,
        boundingBoxX1: 0,
        boundingBoxY1: 0,
        boundingBoxX2: 400,
        boundingBoxY2: 400,
      });

      await detect(id, [newPet(1, 1)]);
      await detect(id, []);

      const faces = await ctx.database.selectFrom('asset_face').selectAll().where('assetId', '=', id).execute();
      expect(faces).toEqual([expect.objectContaining({ id: assetFace.id, personGroupId: person.personGroupId })]);
    });
  });

  describe('streamForDetectPetsJob', () => {
    it('should list photos that were never read, or have pets another model has read', async () => {
      const { getMissing, newPhoto, setConfig } = await setup();
      const unread = await newPhoto();
      const read = await newPhoto([newPet(1, 1)]);
      const without = await newPhoto([]);
      await setConfig({ modelName: 'pet-recognition-small' });
      const older = await newPhoto([newPet(1, 2)]);

      const missing = await getMissing();
      expect(missing).toEqual(expect.arrayContaining([unread, older]));
      expect(missing).not.toContain(read);
      expect(missing).not.toContain(without);
    });
  });

  describe('handleRecognizePet', () => {
    it('should make a pet of photos of the same animal, with its species', async () => {
      const { getPets, getPerson, jobs, newPhoto, recognize, user } = await setup();
      const photos = [await newPhoto([newPet(1, 1)]), await newPhoto([newPet(1, 2)])];
      await recognize(...photos);
      await expect(getPets(photos[0])).resolves.toEqual([expect.objectContaining({ personGroupId: null })]);

      photos.push(await newPhoto([newPet(1, 3)]));
      await recognize(photos[2], photos[0], photos[1]);

      const groups = await Promise.all(
        photos.map(async (id) => {
          const [pet] = await getPets(id);
          return pet.personGroupId;
        }),
      );
      expect(new Set(groups).size).toBe(1);
      await expect(getPerson(groups[0]!)).resolves.toEqual(expect.objectContaining({ species: 'dog' }));
      expect(jobs.queue).toHaveBeenCalledWith({
        name: JobName.PersonGenerateThumbnail,
        data: { ownerId: user.id, personGroupId: groups[0] },
      });
    });

    it('should never mix species, models or users', async () => {
      const { ctx, getPets, newPhoto, newRecognizedDog, recognize, setConfig } = await setup();
      await newRecognizedDog();
      const { user: stranger } = await ctx.newUser();

      const cat = await newPhoto([newPet(1, 4, { species: PetSpecies.Cat })]);
      const other = await newPhoto([newPet(1, 5)], { ownerId: stranger.id });
      await setConfig({ modelName: 'pet-recognition-small' });
      const model = await newPhoto([newPet(1, 6)]);
      await recognize(model);
      await setConfig({});
      await recognize(cat, other, model);

      for (const id of [cat, other, model]) {
        await expect(getPets(id)).resolves.toEqual([expect.objectContaining({ personGroupId: null })]);
      }
    });

    it('should not put one pet twice on a photo', async () => {
      const { getPets, newPhoto, newRecognizedDog, recognize } = await setup();
      const { personGroupId } = await newRecognizedDog();
      const id = await newPhoto([newPet(1, 4), newPet(1, 5, { boundingBox: right })]);
      await recognize(id);

      const pets = await getPets(id);
      expect(pets.filter((pet) => pet.personGroupId === personGroupId)).toHaveLength(1);
    });
  });

  describe('reset', () => {
    it('should delete the detected pets and leave the faces of people', async () => {
      const { ctx, getMissing, getPets, newPhoto, newRecognizedDog, sut } = await setup();
      const { photos } = await newRecognizedDog();
      const id = await newPhoto();
      await ctx.newAssetFace({ assetId: id });

      await expect(sut.handleQueueDetectPets({ force: true })).resolves.toBe(JobStatus.Success);

      await expect(getPets(photos[0])).resolves.toEqual([]);
      await expect(getPets(id)).resolves.toHaveLength(1);
      await expect(getMissing()).resolves.toEqual(expect.arrayContaining(photos));
    });

    it('should leave the pets another model has read, which cannot be recognized yet', async () => {
      const { getPets, newRecognizedDog, setConfig, sut } = await setup();
      const { photos, personGroupId } = await newRecognizedDog();
      await setConfig({ modelName: 'pet-recognition-small' });

      await sut.handleQueueRecognizePets({ force: true });

      await expect(getPets(photos[0])).resolves.toEqual([expect.objectContaining({ personGroupId })]);
    });

    it('should regroup the pets of one cluster group', async () => {
      const { ctx, getPets, newPhoto, newRecognizedDog, sut, user } = await setup();
      const { photos, personGroupId } = await newRecognizedDog();
      const { user: stranger } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: stranger.id, name: 'Bella' });
      const other = await newPhoto([newPet(3, 1)], { ownerId: stranger.id });
      const [pet] = await getPets(other);
      await ctx.get(PersonRepository).reassignFaces({ faceIds: [pet.id], newPersonGroupId: person.personGroupId });
      const { clusterGroupId } = await ctx.database
        .selectFrom('user')
        .select('clusterGroupId')
        .where('id', '=', stranger.id)
        .executeTakeFirstOrThrow();
      expect(user.id).not.toBe(stranger.id);

      await sut.handleQueueRecognizePets({ force: true, clusterGroupId });

      await expect(getPets(other)).resolves.toEqual([expect.objectContaining({ personGroupId: null })]);
      await expect(getPets(photos[0])).resolves.toEqual([expect.objectContaining({ personGroupId })]);
    });

    it('should take detected pets off their pet and queue them again', async () => {
      const { getPets, jobs, newRecognizedDog, sut } = await setup();
      const { photos } = await newRecognizedDog();
      jobs.queueAll.mockClear();

      await expect(sut.handleQueueRecognizePets({ force: true })).resolves.toBe(JobStatus.Success);

      const [pet] = await getPets(photos[0]);
      expect(pet.personGroupId).toBeNull();
      const queued = jobs.queueAll.mock.calls.flatMap(([items]) => items);
      expect(queued).toContainEqual({ name: JobName.PetRecognition, data: { id: pet.id, deferred: false } });
    });
  });

  describe('people', () => {
    it('should survive a reset of the faces of people', async () => {
      const { ctx, getPets, newRecognizedDog } = await setup();
      const { photos, personGroupId } = await newRecognizedDog();
      const people = ctx.get(PersonRepository);

      await people.unassignFaces({ sourceType: SourceType.MachineLearning });
      await people.deleteFaces({ sourceType: SourceType.MachineLearning });

      await expect(getPets(photos[0])).resolves.toEqual([expect.objectContaining({ personGroupId })]);
      const faces = [];
      for await (const face of people.getAllFaces()) {
        faces.push(face.assetId);
      }
      expect(faces).not.toContain(photos[0]);
    });

    it('should list pets with their species, and filter them', async () => {
      const { auth, ctx, newRecognizedDog, personService, user, newPhoto } = await setup();
      const { personGroupId } = await newRecognizedDog();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      await ctx.newAssetFace({ assetId: await newPhoto(), personGroupId: person.personGroupId });
      const list = (dto: { isPet?: boolean }) => personService.getAll(auth, { page: 1, size: 10, ...dto });

      const all = await list({});
      expect(all.people.map(({ id, species }) => [id, species])).toEqual(
        expect.arrayContaining([
          [personGroupId, 'dog'],
          [person.personGroupId, undefined],
        ]),
      );
      await expect(list({ isPet: true })).resolves.toMatchObject({ total: 1, people: [{ id: personGroupId }] });
      await expect(list({ isPet: false })).resolves.toMatchObject({
        total: 1,
        people: [{ id: person.personGroupId }],
      });
    });

    it('should answer the species of a detected pet with the faces of a photo', async () => {
      const { auth, newPhoto, personService } = await setup();
      const id = await newPhoto([newPet(1, 1, { species: PetSpecies.Cat })]);
      await expect(personService.getFacesById(auth, { id })).resolves.toEqual([
        expect.objectContaining({ species: 'cat', person: null }),
      ]);
    });

    it('should only assign a detected pet to a pet, or to someone new', async () => {
      const { auth, ctx, getPets, getPerson, newPhoto, personService, user } = await setup();
      const id = await newPhoto([newPet(1, 1)]);
      const [pet] = await getPets(id);

      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      await ctx.newAssetFace({ assetId: await newPhoto(), personGroupId: person.personGroupId });
      await expect(personService.reassignFacesById(auth, person.personGroupId, { id: pet.id })).rejects.toThrow(
        'A detected pet can only be assigned to a pet',
      );

      const { person: rex } = await ctx.newPerson({ ownerId: user.id, name: 'Rex' });
      await expect(personService.reassignFacesById(auth, rex.personGroupId, { id: pet.id })).resolves.toMatchObject({
        name: 'Rex',
        species: 'dog',
      });
      await expect(getPerson(rex.personGroupId)).resolves.toMatchObject({ species: 'dog' });
    });

    it('should not merge a pet and a person, and merge two pets', async () => {
      const { auth, ctx, getPets, newPhoto, newRecognizedDog, personService, user } = await setup();
      const rex = await newRecognizedDog(1);
      const again = await newRecognizedDog(2);
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      await ctx.newAssetFace({ assetId: await newPhoto(), personGroupId: person.personGroupId });

      await expect(
        personService.mergePeople(auth, { ids: [rex.personGroupId, person.personGroupId, again.personGroupId] }),
      ).resolves.toEqual([
        { id: rex.personGroupId, success: true },
        { id: person.personGroupId, success: false, error: BulkIdErrorReason.VALIDATION },
        { id: again.personGroupId, success: true },
      ]);
      await expect(getPets(again.photos[0])).resolves.toEqual([
        expect.objectContaining({ personGroupId: rex.personGroupId }),
      ]);
    });

    it('should mark a person as a pet and back, unless it has detected pets', async () => {
      const { auth, ctx, getPets, newRecognizedDog, personService, user } = await setup();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Tom' });
      const id = person.personGroupId;
      await expect(personService.update(auth, id, { species: PetSpecies.Cat })).resolves.toMatchObject({
        name: 'Tom',
        species: 'cat',
      });
      const back = await personService.update(auth, id, { species: null });
      expect(back.species).toBeUndefined();

      const { photos, personGroupId } = await newRecognizedDog();
      await expect(personService.update(auth, personGroupId, { species: null })).rejects.toThrow(
        'A pet with detected photos cannot be turned into a person',
      );
      await personService.update(auth, personGroupId, { species: PetSpecies.Cat });
      await expect(getPets(photos[0])).resolves.toEqual([expect.objectContaining({ species: 'cat' })]);
    });

    it('should make a person a pet no more once its detected pets were deleted', async () => {
      const { auth, ctx, getPets, newRecognizedDog, personService } = await setup();
      const { photos, personGroupId } = await newRecognizedDog();
      for (const id of photos) {
        const [pet] = await getPets(id);
        await ctx.database.updateTable('asset_face').set({ deletedAt: new Date() }).where('id', '=', pet.id).execute();
      }

      const person = await personService.update(auth, personGroupId, { species: null });
      expect(person.species).toBeUndefined();
      await expect(getPets(photos[0])).resolves.toEqual([expect.objectContaining({ personGroupId: null })]);
    });

    it('should make a new pet of photos of a pet, also when the first has a box drawn by hand', async () => {
      const { auth, ctx, getPerson, getPets, newPhoto, newRecognizedDog, personService, user } = await setup();
      const { photos, personGroupId } = await newRecognizedDog();
      const byHand = await newPhoto();
      await ctx.newAssetFace({ assetId: byHand, personGroupId, sourceType: SourceType.Manual });
      const { person } = await ctx.newPerson({ ownerId: user.id });

      await personService.reassignFaces(auth, person.personGroupId, {
        data: [byHand, photos[0]].map((assetId) => ({ assetId, personId: personGroupId })),
      });

      await expect(getPerson(person.personGroupId)).resolves.toMatchObject({ species: 'dog' });
      await expect(getPets(photos[0])).resolves.toEqual([
        expect.objectContaining({ personGroupId: person.personGroupId }),
      ]);
    });

    it('should not let someone who is only shown a person change its species', async () => {
      const { ctx, getPerson, personService, user } = await setup();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Bob' });
      const { user: friend } = await ctx.newUser();
      const share = (role: PersonUserRole) =>
        ctx.newPersonUser({ personGroupId: person.personGroupId, sharedById: user.id, sharedWithId: friend.id, role });
      await share(PersonUserRole.Read);

      await expect(
        personService.update(factory.auth({ user: friend }), person.personGroupId, { species: PetSpecies.Dog }),
      ).rejects.toThrow('Only someone who can edit a shared person can change its species');
      await expect(getPerson(person.personGroupId)).resolves.toMatchObject({ species: null });
    });

    it('should never ask whether a pet and a person are the same, and bring a merged pet back as a pet', async () => {
      const { auth, ctx, getPerson, getPets, newPhoto, newRecognizedDog, user } = await setup();
      const { sut: suggestions, ctx: suggestionCtx } = newMediumService(PersonSuggestionService, {
        database: defaultDatabase,
        ...options,
      });
      suggestionCtx.getMock(JobRepository).queue.mockResolvedValue();
      const rex = await newRecognizedDog(1);
      const again = await newRecognizedDog(2);
      await ctx.get(PersonRepository).update({ ownerId: user.id, personGroupId: again.personGroupId, name: '' });
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Someone' });
      await ctx.newAssetFace({ assetId: await newPhoto(), personGroupId: person.personGroupId });

      await expect(
        suggestions.create(auth, { personId: again.personGroupId, targetPersonId: person.personGroupId }),
      ).rejects.toThrow('A pet and a person cannot be the same');
      const [pet] = await getPets(again.photos[0]);
      await expect(suggestions.create(auth, { faceId: pet.id, targetPersonId: person.personGroupId })).rejects.toThrow(
        'A pet and a person cannot be the same',
      );

      const { id } = await suggestions.create(auth, {
        personId: again.personGroupId,
        targetPersonId: rex.personGroupId,
      });
      await suggestions.answer(auth, id, { answer: PersonSuggestionStatus.Same });
      await expect(getPerson(again.personGroupId)).resolves.toBeUndefined();
      await suggestions.undoAnswer(auth, id);
      await expect(getPerson(again.personGroupId)).resolves.toMatchObject({ species: 'dog' });
    });

    it('should keep the species when a user leaves a cluster group', async () => {
      const { ctx, getPets, newRecognizedDog, user } = await setup();
      const { photos, personGroupId } = await newRecognizedDog();
      const { user: partner } = await ctx.newUser();
      await ctx.newPerson({ ownerId: partner.id, personGroupId, name: 'Rexy' });
      const group = await ctx.get(ClusterGroupRepository).create();

      await ctx.get(PersonRepository).reassignCluster({ userId: user.id, newClusterId: group.id });

      const [pet] = await getPets(photos[0]);
      expect(pet.personGroupId).not.toBe(personGroupId);
      const person = await ctx
        .get(PersonRepository)
        .getByGroupId({ ownerId: user.id, personGroupId: pet.personGroupId! });
      expect(person).toMatchObject({ name: 'Rex', species: 'dog' });
    });

    it('should sort pets by how much they look like a pet', async () => {
      const { ctx, newRecognizedDog, user } = await setup();
      const rex = await newRecognizedDog(1);
      const other = await newRecognizedDog(2);
      const { items } = await ctx.get(PersonRepository).getAllForUser(
        { take: 10 },
        user.id,
        { privateMode: false, userId: user.id },
        {
          withHidden: false,
          partnerIds: [],
          isPet: true,
          closestPersonId: other.personGroupId,
        },
      );
      expect(items.map((item) => item.personGroupId)).toEqual([other.personGroupId, rex.personGroupId]);
    });
  });

  it('should compare faces of people without the pets', async () => {
    const { ctx, newPhoto, sut } = await setup();
    const id = await newPhoto([newPet(1, 1)]);
    const { assetFace } = await ctx.newAssetFace({ assetId: id });
    await ctx.database.insertInto('face_search').values({ faceId: assetFace.id!, embedding: newEmbedding() }).execute();

    const asset = await ctx.get(AssetJobRepository).getForDetectFacesJob(id);
    expect(asset?.faces.map((face) => face.id)).toEqual([assetFace.id]);
    await expect(sut.handleRecognizePet({ id: assetFace.id! })).resolves.toBe(JobStatus.Failed);
  });
});
