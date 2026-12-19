import { Kysely } from 'kysely';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { DownloadRepository } from 'src/repositories/download.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { DownloadService } from 'src/services/download.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = () => {
  return newMediumService(DownloadService, {
    database: defaultDatabase,
    real: [AccessRepository, AssetRepository, DownloadRepository, UserRepository],
    mock: [LoggingRepository],
  });
};

const newSizedAsset = async (ctx: ReturnType<typeof setup>['ctx'], ownerId: string, isPrivate: boolean) => {
  const { asset } = await ctx.newAsset({ ownerId, isPrivate });
  await ctx.newExif({ assetId: asset.id, fileSizeInByte: 1000 });
  return asset;
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(DownloadService.name, () => {
  describe('getDownloadInfo', () => {
    it('should refuse an album download for a private album outside private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const plain = await newSizedAsset(ctx, user.id, false);
      const hidden = await newSizedAsset(ctx, user.id, true);
      const { album } = await ctx.newAlbum({ ownerId: user.id }, [plain.id, hidden.id]);

      await expect(sut.getDownloadInfo(factory.auth({ user }), { albumId: album.id })).rejects.toThrow(
        'Not found or no album.download access',
      );

      const on = await sut.getDownloadInfo(factory.auth({ user, session: { privateMode: true } }), {
        albumId: album.id,
      });
      expect(on.archives.flatMap(({ assetIds }) => assetIds).sort()).toEqual([plain.id, hidden.id].sort());
      expect(on.totalSize).toBe(2000);
    });

    it('should exclude private assets from a user download outside private mode', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const plain = await newSizedAsset(ctx, user.id, false);
      const hidden = await newSizedAsset(ctx, user.id, true);

      const off = await sut.getDownloadInfo(factory.auth({ user }), { userId: user.id });
      expect(off.archives.flatMap(({ assetIds }) => assetIds)).toEqual([plain.id]);

      const on = await sut.getDownloadInfo(factory.auth({ user, session: { privateMode: true } }), {
        userId: user.id,
      });
      expect(on.archives.flatMap(({ assetIds }) => assetIds).sort()).toEqual([plain.id, hidden.id].sort());
    });
  });
});
