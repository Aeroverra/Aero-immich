import { Kysely } from 'kysely';
import { AssetType, AssetVisibility, ViewAccess, ViewPrivateAssets } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { StackRepository } from 'src/repositories/stack.repository.js';
import { TranscriptRepository } from 'src/repositories/transcript.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetService } from 'src/services/asset.service.js';
import { SearchService } from 'src/services/search.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const real = [
  AccessRepository,
  AssetRepository,
  AssetJobRepository,
  DatabaseRepository,
  SearchRepository,
  PartnerRepository,
  PersonRepository,
  StackRepository,
  TranscriptRepository,
];

const setup = () => newMediumService(SearchService, { database: defaultDatabase, real, mock: [LoggingRepository] });

const diary = [
  { startTime: 110, endTime: 4490, text: "I'm going to do the best I can because I'm driving." },
  {
    startTime: 6790,
    endTime: 14_850,
    text: 'But I just went to the last full moon party at St. Thomas at Sapphire Beach here.',
  },
  { startTime: 16_130, endTime: 19_290, text: "And I don't know what to feel." },
  { startTime: 484_000, endTime: 488_000, text: 'The full moon came up over the water, the best night of the trip.' },
];

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

const viewHiding = (ownerId: string, tagId: string) => ({
  id: factory.uuid(),
  ownerId,
  access: ViewAccess.Open,
  includeAll: true,
  includeUntagged: false,
  includeTagIds: [],
  excludeTagIds: [tagId],
  privateAssets: ViewPrivateAssets.Unlocked,
});

describe(TranscriptRepository.name, () => {
  it('should store a transcript and read its lines in order', async () => {
    const { ctx } = setup();
    const sut = ctx.get(TranscriptRepository);
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });

    await sut.replace({ assetId: asset.id, language: 'en', modelName: 'large-v3-turbo' }, diary);

    await expect(sut.getByAssetId(asset.id)).resolves.toEqual({
      assetId: asset.id,
      language: 'en',
      modelName: 'large-v3-turbo',
      segments: diary,
    });
  });

  it('should replace the lines of an earlier transcript', async () => {
    const { ctx } = setup();
    const sut = ctx.get(TranscriptRepository);
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });

    await sut.replace({ assetId: asset.id, language: 'en', modelName: 'small' }, diary);
    await sut.replace({ assetId: asset.id, language: null, modelName: 'large-v3-turbo' }, []);

    await expect(sut.getByAssetId(asset.id)).resolves.toEqual({
      assetId: asset.id,
      language: null,
      modelName: 'large-v3-turbo',
      segments: [],
    });
  });

  it('should be removed with its asset', async () => {
    const { ctx } = setup();
    const sut = ctx.get(TranscriptRepository);
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
    await sut.replace({ assetId: asset.id, language: 'en', modelName: 'large-v3-turbo' }, diary);

    await ctx.database.deleteFrom('asset').where('id', '=', asset.id).execute();

    await expect(sut.getByAssetId(asset.id)).resolves.toBeUndefined();
    await expect(
      ctx.database.selectFrom('asset_transcript_segment').where('assetId', '=', asset.id).execute(),
    ).resolves.toEqual([]);
  });

  it('should pick the line that matches best, the earliest one on a tie', async () => {
    const { ctx } = setup();
    const sut = ctx.get(TranscriptRepository);
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
    const { asset: other } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
    await sut.replace({ assetId: asset.id, language: 'en', modelName: 'large-v3-turbo' }, diary);
    await sut.replace({ assetId: other.id, language: 'en', modelName: 'large-v3-turbo' }, [
      { startTime: 1000, endTime: 2000, text: 'Nothing about the sky here.' },
    ]);

    await expect(sut.getBestMatches([asset.id, other.id], 'full moon')).resolves.toEqual([
      { assetId: asset.id, ...diary[1] },
    ]);
    await expect(sut.getBestMatches([asset.id], 'night of the trip')).resolves.toEqual([
      { assetId: asset.id, ...diary[3] },
    ]);
    await expect(sut.getBestMatches([], 'full moon')).resolves.toEqual([]);
  });
});

describe(AssetJobRepository.name, () => {
  describe('streamForVideoTranscription', () => {
    it('should list the visible videos without a transcript, or every one when forced', async () => {
      const { ctx } = setup();
      const sut = ctx.get(AssetJobRepository);
      const transcripts = ctx.get(TranscriptRepository);
      const { user } = await ctx.newUser();
      const { asset: missing } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      const { asset: done } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      const { asset: photo } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Image });
      const { asset: hidden } = await ctx.newAsset({
        ownerId: user.id,
        type: AssetType.Video,
        visibility: AssetVisibility.Hidden,
      });
      const { asset: trashed } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      await ctx.softDeleteAsset(trashed.id);
      await transcripts.replace({ assetId: done.id, language: null, modelName: 'large-v3-turbo' }, []);

      const ids = new Set([missing.id, done.id, photo.id, hidden.id, trashed.id]);
      const list = async (force: boolean) => {
        const assets = await Array.fromAsync(sut.streamForVideoTranscription(force));
        return assets.map(({ id }) => id).filter((id) => ids.has(id));
      };

      await expect(list(false)).resolves.toEqual([missing.id]);
      await expect(list(true)).resolves.toEqual(expect.arrayContaining([missing.id, done.id]));
      await expect(list(true)).resolves.toHaveLength(2);
    });
  });

  describe('getForVideoTranscription', () => {
    it('should include the audio stream', async () => {
      const { ctx } = setup();
      const sut = ctx.get(AssetJobRepository);
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      const { asset: silent } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
      await ctx.database
        .insertInto('asset_audio')
        .values({ assetId: asset.id, index: 1, codecName: 'aac', bitrate: 128_000, profile: null })
        .execute();

      await expect(sut.getForVideoTranscription(asset.id)).resolves.toEqual(
        expect.objectContaining({
          id: asset.id,
          type: AssetType.Video,
          audioStream: { index: 1, codecName: 'aac', profile: null, bitrate: 128_000 },
        }),
      );
      await expect(sut.getForVideoTranscription(silent.id)).resolves.toEqual(
        expect.objectContaining({ id: silent.id, audioStream: null, videoStreamAssetId: null }),
      );
    });

    it('should say whether the video already has a transcript', async () => {
      const { ctx } = setup();
      const sut = ctx.get(AssetJobRepository);
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });

      await expect(sut.getForVideoTranscription(asset.id)).resolves.toEqual(
        expect.objectContaining({ id: asset.id, transcriptAssetId: null }),
      );

      await ctx.get(TranscriptRepository).replace({ assetId: asset.id, language: 'en', modelName: 'x' }, diary);

      await expect(sut.getForVideoTranscription(asset.id)).resolves.toEqual(
        expect.objectContaining({ id: asset.id, transcriptAssetId: asset.id }),
      );
    });
  });
});

const newLibrary = async () => {
  const { sut, ctx } = setup();
  const { user } = await ctx.newUser();
  const { asset: diaryVideo } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
  const { asset: otherVideo } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
  const { asset: photo } = await ctx.newAsset({ ownerId: user.id });
  for (const { id } of [diaryVideo, otherVideo, photo]) {
    await ctx.newExif({ assetId: id, make: 'Canon' });
  }
  const transcripts = ctx.get(TranscriptRepository);
  await transcripts.replace({ assetId: diaryVideo.id, language: 'en', modelName: 'large-v3-turbo' }, diary);
  await transcripts.replace({ assetId: otherVideo.id, language: 'en', modelName: 'large-v3-turbo' }, [
    { startTime: 3000, endTime: 5000, text: 'Happy birthday to you.' },
  ]);
  const auth = factory.auth({ user: { id: user.id } });
  return { sut, ctx, auth, diaryVideo, otherVideo, photo };
};

describe('spoken words search', () => {
  it('should find the videos where the words were said, with the line that matched', async () => {
    const { sut, auth, diaryVideo } = await newLibrary();

    const { assets } = await sut.searchMetadata(auth, { transcript: 'full moon party', size: 100 });

    expect(assets.items.map(({ id }) => id)).toEqual([diaryVideo.id]);
    expect(assets.matchedTranscripts).toEqual([{ assetId: diaryVideo.id, ...diary[1] }]);
  });

  it('should ignore case and accents and find words that are close', async () => {
    const { sut, auth, otherVideo } = await newLibrary();

    const { assets } = await sut.searchMetadata(auth, { transcript: 'BIRTHDAYS', size: 100 });

    expect(assets.items.map(({ id }) => id)).toEqual([otherVideo.id]);
    expect(assets.matchedTranscripts).toEqual([
      { assetId: otherVideo.id, startTime: 3000, endTime: 5000, text: 'Happy birthday to you.' },
    ]);
  });

  it('should combine with the other filters', async () => {
    const { sut, auth } = await newLibrary();

    const { assets } = await sut.searchMetadata(auth, { transcript: 'full moon', make: 'Nikon', size: 100 });

    expect(assets.items).toEqual([]);
    expect(assets.matchedTranscripts).toEqual([]);
  });

  it('should find nothing for words nobody said', async () => {
    const { sut, auth } = await newLibrary();

    const { assets } = await sut.searchMetadata(auth, { transcript: 'quantum chromodynamics', size: 100 });

    expect(assets.items).toEqual([]);
  });

  it('should leave the matches out of searches without spoken words', async () => {
    const { sut, auth } = await newLibrary();

    const { assets } = await sut.searchMetadata(auth, { make: 'Canon', size: 100 });

    expect(assets.items).toHaveLength(3);
    expect(assets.matchedTranscripts).toBeUndefined();
  });

  it('should support the structured filter', async () => {
    const { sut, auth, diaryVideo } = await newLibrary();

    const { assets } = await sut.searchMetadata(auth, {
      filter: { transcript: { matches: 'full moon party' } },
      size: 100,
    });

    expect(assets.items.map(({ id }) => id)).toEqual([diaryVideo.id]);
    expect(assets.matchedTranscripts).toEqual([{ assetId: diaryVideo.id, ...diary[1] }]);
  });

  it('should only search the videos the user can see', async () => {
    const { sut, ctx } = await newLibrary();
    const { user: stranger } = await ctx.newUser();

    const { assets } = await sut.searchMetadata(factory.auth({ user: { id: stranger.id } }), {
      transcript: 'full moon party',
      size: 100,
    });

    expect(assets.items).toEqual([]);
  });

  it('should only find private videos in private mode, with either search shape', async () => {
    const { sut, ctx, auth } = await newLibrary();
    const { asset: privateVideo } = await ctx.newAsset({
      ownerId: auth.user.id,
      type: AssetType.Video,
      isPrivate: true,
    });
    await ctx
      .get(TranscriptRepository)
      .replace({ assetId: privateVideo.id, language: 'en', modelName: 'large-v3-turbo' }, [
        { startTime: 0, endTime: 1000, text: 'A secret about the lighthouse.' },
      ]);
    const search = async (privateMode: boolean) => {
      const session = factory.auth({ user: { id: auth.user.id }, session: { privateMode } });
      const legacy = await sut.searchMetadata(session, { transcript: 'secret lighthouse', size: 100 });
      const structured = await sut.searchMetadata(session, {
        filter: { transcript: { matches: 'secret lighthouse' } },
        size: 100,
      });
      return [legacy.assets, structured.assets].map(({ items, matchedTranscripts }) => ({
        ids: items.map(({ id }) => id),
        matched: matchedTranscripts?.map(({ assetId }) => assetId),
      }));
    };

    await expect(search(false)).resolves.toEqual([
      { ids: [], matched: [] },
      { ids: [], matched: [] },
    ]);
    await expect(search(true)).resolves.toEqual([
      { ids: [privateVideo.id], matched: [privateVideo.id] },
      { ids: [privateVideo.id], matched: [privateVideo.id] },
    ]);
  });

  it("should never find a partner's private video", async () => {
    const { sut, ctx, auth } = await newLibrary();
    const { user: viewer } = await ctx.newUser();
    await ctx.newPartner({ sharedById: auth.user.id, sharedWithId: viewer.id });
    const { asset: privateVideo } = await ctx.newAsset({
      ownerId: auth.user.id,
      type: AssetType.Video,
      isPrivate: true,
    });
    await ctx
      .get(TranscriptRepository)
      .replace({ assetId: privateVideo.id, language: 'en', modelName: 'large-v3-turbo' }, [
        { startTime: 0, endTime: 1000, text: 'A secret about the lighthouse.' },
      ]);

    for (const privateMode of [false, true]) {
      const session = factory.auth({ user: { id: viewer.id }, session: { privateMode } });
      const { assets } = await sut.searchMetadata(session, { transcript: 'secret lighthouse', size: 100 });
      expect(assets.items).toEqual([]);
    }
  });
  it('should leave out the videos the active view hides, with either search shape', async () => {
    const { sut, ctx, auth, diaryVideo } = await newLibrary();
    const { tag } = await ctx.newTag({ userId: auth.user.id, value: 'hidden-by-view' });
    await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [diaryVideo.id] });
    const search = async (session: typeof auth) => {
      const legacy = await sut.searchMetadata(session, { transcript: 'full moon party', size: 100 });
      const structured = await sut.searchMetadata(session, {
        filter: { transcript: { matches: 'full moon party' } },
        size: 100,
      });
      return [legacy.assets, structured.assets].map(({ items, matchedTranscripts }) => ({
        ids: items.map(({ id }) => id),
        matched: matchedTranscripts?.map(({ assetId }) => assetId),
      }));
    };
    const viewAuth = factory.auth({ user: { id: auth.user.id }, session: {} });
    viewAuth.session!.view = viewHiding(auth.user.id, tag.id);

    await expect(search(auth)).resolves.toEqual([
      { ids: [diaryVideo.id], matched: [diaryVideo.id] },
      { ids: [diaryVideo.id], matched: [diaryVideo.id] },
    ]);
    await expect(search(viewAuth)).resolves.toEqual([
      { ids: [], matched: [] },
      { ids: [], matched: [] },
    ]);
  });
});

describe('asset transcript endpoint', () => {
  it('should return the transcript to someone who can see the video', async () => {
    const { sut, ctx } = newMediumService(AssetService, {
      database: defaultDatabase,
      real,
      mock: [LoggingRepository],
    });
    const { user } = await ctx.newUser();
    const { user: stranger } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
    await ctx.get(TranscriptRepository).replace({ assetId: asset.id, language: 'en', modelName: 'x' }, diary);

    await expect(sut.getTranscript(factory.auth({ user: { id: user.id } }), asset.id)).resolves.toEqual({
      assetId: asset.id,
      language: 'en',
      segments: diary,
    });
    await expect(sut.getTranscript(factory.auth({ user: { id: stranger.id } }), asset.id)).rejects.toThrow();
  });

  it('should only return the transcript of a private video in private mode', async () => {
    const { sut, ctx } = newMediumService(AssetService, {
      database: defaultDatabase,
      real,
      mock: [LoggingRepository],
    });
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video, isPrivate: true });
    await ctx.get(TranscriptRepository).replace({ assetId: asset.id, language: 'en', modelName: 'x' }, diary);

    await expect(
      sut.getTranscript(factory.auth({ user: { id: user.id }, session: { privateMode: false } }), asset.id),
    ).rejects.toThrow();
    await expect(
      sut.getTranscript(factory.auth({ user: { id: user.id }, session: { privateMode: true } }), asset.id),
    ).resolves.toEqual({ assetId: asset.id, language: 'en', segments: diary });
  });

  it('should not return the transcript of a video the active view hides', async () => {
    const { sut, ctx } = newMediumService(AssetService, {
      database: defaultDatabase,
      real,
      mock: [LoggingRepository],
    });
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
    await ctx.get(TranscriptRepository).replace({ assetId: asset.id, language: 'en', modelName: 'x' }, diary);
    const { tag } = await ctx.newTag({ userId: user.id, value: 'hidden-by-view' });
    await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });
    const auth = factory.auth({ user: { id: user.id }, session: {} });
    auth.session!.view = viewHiding(user.id, tag.id);

    await expect(sut.getTranscript(auth, asset.id)).rejects.toThrow();
  });
});
