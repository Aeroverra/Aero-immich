import { Kysely } from 'kysely';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = () => {
  const { ctx } = newMediumService(BaseService, {
    database: defaultDatabase,
    real: [],
    mock: [LoggingRepository],
  });
  return { ctx, sut: ctx.get(SearchRepository) };
};

const embeddingOf = (y: number) => `[${[1, y, ...Array.from({ length: 510 }, () => 0)]}]`;

// three faces at a growing distance from [1, 0]: of a person, of nobody, of another person
const newFaces = async (ctx: ReturnType<typeof setup>['ctx']) => {
  const { user } = await ctx.newUser();
  const newFace = async (y: number, personGroupId?: string) => {
    const { asset } = await ctx.newAsset({ ownerId: user.id });
    const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId });
    await ctx.database
      .insertInto('face_search')
      .values({ faceId: assetFace.id, embedding: embeddingOf(y) })
      .execute();
    return { id: assetFace.id, assetId: asset.id, personGroupId: personGroupId ?? null };
  };
  const { result: near } = await ctx.newPerson({ ownerId: user.id, name: 'Near' });
  const { result: far } = await ctx.newPerson({ ownerId: user.id, name: 'Far' });
  return {
    user,
    nearFace: await newFace(0.1, near.personGroupId),
    farFace: await newFace(0.5, far.personGroupId),
    unassignedFace: await newFace(0.3),
  };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(SearchRepository.name, () => {
  describe('searchFaces', () => {
    it('should return the asset of every match', async () => {
      const { ctx, sut } = setup();
      const { user, nearFace, farFace, unassignedFace } = await newFaces(ctx);

      const matches = await sut.searchFaces({
        clusterGroupId: user.clusterGroupId,
        embedding: embeddingOf(0),
        numResults: 10,
        maxDistance: 0.5,
      });

      expect(matches).toEqual(
        [nearFace, unassignedFace, farFace].map((face) => ({ ...face, distance: expect.any(Number) })),
      );
    });

    it('should leave out the faces of people who are excluded and keep the faces without a person', async () => {
      const { ctx, sut } = setup();
      const { user, nearFace, farFace, unassignedFace } = await newFaces(ctx);
      const search = {
        clusterGroupId: user.clusterGroupId,
        embedding: embeddingOf(0),
        numResults: 10,
        maxDistance: 0.5,
        excludePersonGroupIds: [nearFace.personGroupId!],
      };

      const matches = await sut.searchFaces(search);
      expect(matches.map(({ id }) => id)).toEqual([unassignedFace.id, farFace.id]);

      const withPerson = await sut.searchFaces({ ...search, numResults: 1, hasPerson: true });
      expect(withPerson.map(({ id }) => id)).toEqual([farFace.id]);
    });
  });
});
