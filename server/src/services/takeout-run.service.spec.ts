import { Settings } from 'luxon';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AssetEditAction, type AssetEditActionItem } from 'src/dtos/editing.dto.js';
import {
  AlbumUserRole,
  AssetMetadataKey,
  AssetStatus,
  AssetType,
  Colorspace,
  DeletedReimportMode,
  ImageEffort,
  ImageFormat,
  JobName,
  StackSource,
  StackUserEditAction,
  TakeoutRunFileAction,
  TakeoutRunFileStatus,
  UserMetadataKey,
} from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { TakeoutRunService } from 'src/services/takeout-run.service.js';
import { computeImageSample, detectRotationFromSamples } from 'src/takeout/image-sample.js';
import { buildPpm, rawRgb } from 'src/takeout/test-fixtures.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { ServiceMocks, automock, newTestService } from 'test/utils.js';

const userId = authStub.admin.user.id;

const sampleOf = async (input: Buffer) => {
  const result = await computeImageSample(input);
  if ('skipped' in result) {
    throw new Error(result.skipped);
  }
  return result;
};

const meanDifference = (a: Buffer, b: Buffer) =>
  a.reduce((sum, value, index) => sum + Math.abs(value - b[index]), 0) / a.length;

const run = () => ({
  id: 'run-1',
  userId,
  templateVars: { date: '2020-06-15', user: 'me', start: '2020-06-15' },
});

const settings = () => ({
  homeTimeZone: 'America/New_York',
  syncAlbums: false,
  googlePhotosFields: false,
  applyRotation: false,
  tagServerDuplicates: false,
  sessionTag: false,
  sessionTagTemplate: '',
  takeoutTag: false,
  customTags: [],
});

// a rotate-only-pair original of the shared asset 'asset-orig' (section 11 D1) and its dropped copy
const sharedOriginal = (id: string, seq: number, copySeq: number) => ({
  id,
  seq,
  assetId: 'asset-orig',
  status: TakeoutRunFileStatus.Done,
  action: seq === 0 ? TakeoutRunFileAction.Upload : TakeoutRunFileAction.AlreadyProcessed,
  rotation: 90,
  plan: { rotateOriginal: true, rotateAngle: 90, rotateCopySeqs: [copySeq], tags: [] },
});

const droppedCopy = (id: string, seq: number, of: number) => ({
  id,
  seq,
  status: TakeoutRunFileStatus.Skipped,
  plan: { rotateCopyOf: of, tags: [] },
});

const uploadRow = (over: Record<string, unknown> = {}) => ({
  id: 'rf-1',
  seq: 0,
  takeoutPath: 'Takeout/Google Photos/photo.jpg',
  originalFileName: 'photo.jpg',
  newAssetId: 'asset-uuid',
  targetPath: '/tmp/does-not-exist/asset-uuid.jpg',
  size: 1234,
  mtime: new Date('2020-06-15T12:00:00Z'),
  checksum: Buffer.from('abcd'),
  captureDate: new Date('2020-06-15T12:00:00Z'),
  rotation: 0,
  fallbacks: [],
  plan: { latitude: 0, longitude: 0, tags: [] },
  ...over,
});

// readTags of PXL_20260930_052338134.VB-01.COVER.mp4 (Pixel 9 Pro XL Video Boost cover, run f934139e): only
// QuickTime dates, stored in UTC as the format says, no OffsetTime, no GPS. Google has no GPS for it either.
const pixelVideoBoostCover = () => ({
  MIMEType: 'video/mp4',
  FileType: 'MP4',
  AndroidMake: 'Google',
  AndroidModel: 'Pixel 9 Pro XL',
  AndroidCaptureFPS: 30,
  zone: 'UTC',
  tz: 'UTC',
  tzSource: 'defaultVideosToUTC',
  CreateDate: {
    year: 2026,
    month: 9,
    day: 30,
    hour: 5,
    minute: 45,
    second: 17,
    tzoffsetMinutes: 0,
    zoneName: 'UTC',
  },
  MediaCreateDate: {
    year: 2026,
    month: 9,
    day: 30,
    hour: 5,
    minute: 45,
    second: 17,
    tzoffsetMinutes: 0,
    zoneName: 'UTC',
  },
});
const coverRow = () =>
  uploadRow({
    takeoutPath: 'Takeout/Google Photos/Photos from 2026/PXL_20260930_052338134.VB-01.COVER.mp4',
    originalFileName: 'PXL_20260930_052338134.VB-01.COVER.mp4',
    targetPath: '/tmp/does-not-exist/asset-uuid.mp4',
    captureDate: new Date('2026-09-30T05:45:17Z'),
  });

// readTags of PXL_20261007_040137078.VB-02.MAIN.mp4 (the boosted clip of a Pixel 9 Pro XL Video Boost pair, run
// 841707f1, taken in Gloucester): GPS, and the QuickTime date (raw 04:11:28) shifted into the zone there like its
// COVER, but no AndroidMake or AndroidModel, so it is no phone to the capture-time rule.
const pixelVideoBoostMain = () => {
  const gloucester = {
    year: 2026,
    month: 10,
    day: 7,
    hour: 5,
    minute: 11,
    second: 28,
    tzoffsetMinutes: 60,
    zoneName: 'Europe/London',
  };
  return {
    MIMEType: 'video/mp4',
    FileType: 'MP4',
    GPSLatitude: 51.8588,
    GPSLongitude: -2.2513,
    zone: 'Europe/London',
    tz: 'Europe/London',
    tzSource: 'GeolocationTimeZone',
    CreateDate: gloucester,
    MediaCreateDate: gloucester,
  };
};
const mainRow = () =>
  uploadRow({
    takeoutPath: 'Takeout/Google Photos/Deletemeasap/PXL_20261007_040137078.VB-02.MAIN.mp4',
    originalFileName: 'PXL_20261007_040137078.VB-02.MAIN.mp4',
    targetPath: '/tmp/does-not-exist/asset-uuid.mp4',
    captureDate: new Date('2026-10-07T04:11:28Z'),
    plan: { latitude: 51.8588, longitude: -2.2513, tags: [] },
  });

// readTags of a downloaded mp4 with no date of its own: zeroed QuickTime dates, no make or model
const datelessMp4 = () => ({
  MIMEType: 'video/mp4',
  FileType: 'MP4',
  zone: 'UTC',
  tz: 'UTC',
  tzSource: 'defaultVideosToUTC',
  CreateDate: '0000:00:00 00:00:00',
  MediaCreateDate: '0000:00:00 00:00:00',
});

const preferences = (mode: DeletedReimportMode, albumId?: string) => [
  { key: UserMetadataKey.Preferences, value: { deletedReimport: { mode, albumId } } },
];

// another copy of the file at seq 0 (alreadyProcessed): it follows the copy that was imported or not
const copyOf = (seq = 0) => ({
  id: 'rf-copy',
  seq: seq + 1,
  action: TakeoutRunFileAction.AlreadyProcessed as string,
  status: TakeoutRunFileStatus.Planned as string,
  dependsOnSeq: seq,
  assetId: null,
  fallbacks: [] as string[],
  plan: {},
});

describe(TakeoutRunService.name, () => {
  let sut: TakeoutRunService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(TakeoutRunService));
    mocks.asset.getByIds.mockResolvedValue([]);
    mocks.asset.create.mockResolvedValue({
      id: 'asset-uuid',
      originalPath: '/tmp/does-not-exist/asset-uuid.jpg',
    } as any);
    mocks.metadata.writeTags.mockResolvedValue(true as any);
  });

  afterEach(() => {
    Settings.defaultZone = 'system';
  });

  // Every upsertExif call whose payload actually carries a capture date (the PUT path), ignoring the fileSize upsert.
  const dateUpserts = () =>
    mocks.asset.upsertExif.mock.calls.filter((call) => (call[0] as any)?.exif?.dateTimeOriginal !== undefined);

  // the fallbacks of the last row update that set them
  const lastFlags = () =>
    (mocks.takeout.updateRunFile.mock.calls.findLast((c) => (c[1] as any).fallbacks)?.[1] as any)?.fallbacks ?? [];

  // the update that records the created asset on its row
  const createdUpdate = () =>
    mocks.takeout.updateRunFile.mock.calls.find((c) => (c[1] as any).status === TakeoutRunFileStatus.Created);

  const sidecarWriteQueued = () =>
    mocks.job.queue.mock.calls.some((call) => (call[0] as any)?.name === JobName.SidecarWrite);

  const extractionQueuedAfterSidecar = () => {
    const extractCall = mocks.job.queue.mock.calls.findIndex(
      (call) => (call[0] as any)?.name === JobName.AssetExtractMetadata,
    );
    expect(extractCall).toBeGreaterThanOrEqual(0);
    const extractOrder = mocks.job.queue.mock.invocationCallOrder[extractCall];
    for (const order of mocks.metadata.writeTags.mock.invocationCallOrder) {
      expect(order).toBeLessThan(extractOrder);
    }
    for (const order of mocks.asset.upsertExif.mock.invocationCallOrder) {
      expect(order).toBeLessThan(extractOrder);
    }
    for (const order of mocks.asset.unlockProperties.mock.invocationCallOrder) {
      expect(order).toBeLessThan(extractOrder);
    }
  };

  describe('processUpload capture date: PUT dateTimeOriginal vs sidecar (section 12)', () => {
    it('a phone whose zone is derived from Google (rule 3) stores dateTimeOriginal with an explicit offset before extraction', async () => {
      // Google/Pixel phone, wall clock 07:00 vs Google 12:00Z => whole -5h offset, no file offset, no GPS.
      mocks.metadata.readTags.mockResolvedValue({
        Make: 'Google',
        Model: 'Pixel 5',
        DateTimeOriginal: '2020:06:15 07:00:00',
      } as any);

      await (sut as any).processUpload(run(), settings(), uploadRow());

      const puts = dateUpserts();
      expect(puts).toHaveLength(1);
      const exif = (puts[0][0] as any).exif;
      // explicit offset, and the date + zone are locked until the sidecar holds them
      expect(exif.dateTimeOriginal).toMatch(/-05:00$/);
      expect(exif.timeZone).toBe('UTC-5');
      expect(exif.lockedProperties).toEqual(expect.arrayContaining(['dateTimeOriginal', 'timeZone']));
      expect((puts[0][0] as any).lockedPropertiesBehavior).toBe('append');
      // the sidecar gets exactly what SidecarWrite would write, then the locks are released, no SidecarWrite job
      expect(mocks.metadata.writeTags).toHaveBeenCalledTimes(1);
      expect((mocks.metadata.writeTags.mock.calls[0][1] as any).DateTimeOriginal).toBe('2020-06-15T07:00:00.000-05:00');
      expect(mocks.asset.unlockProperties).toHaveBeenCalledWith('asset-uuid', ['dateTimeOriginal', 'timeZone']);
      expect(sidecarWriteQueued()).toBe(false);
      extractionQueuedAfterSidecar();
    });

    it('a phone that carries its own offset (rule 1) does NOT store a date and writes nothing to the sidecar', async () => {
      mocks.metadata.readTags.mockResolvedValue({
        Make: 'Apple',
        Model: 'iPhone 12',
        DateTimeOriginal: '2020:06:15 07:00:00',
        zone: 'UTC-5',
        zoneSource: 'offset',
        GPSLatitude: 40,
        GPSLongitude: -73,
      } as any);

      await (sut as any).processUpload(run(), settings(), uploadRow());

      expect(dateUpserts()).toHaveLength(0);
      expect(sidecarWriteQueued()).toBe(false);
      expect(mocks.metadata.writeTags).not.toHaveBeenCalled();
    });

    it('tags a new asset through the sidecar TagsList before extraction, without the AssetTag event', async () => {
      mocks.metadata.readTags.mockResolvedValue({
        Make: 'Apple',
        Model: 'iPhone 12',
        DateTimeOriginal: '2020:06:15 07:00:00',
        zone: 'UTC-5',
        zoneSource: 'offset',
      } as any);
      mocks.tag.upsertValue.mockImplementation(
        ({ value }: any) => Promise.resolve({ id: `tag-${value}`, value }) as any,
      );
      mocks.tag.upsertAssetIds.mockResolvedValue([] as any);

      await (sut as any).processUpload(
        run(),
        settings(),
        uploadRow({ plan: { latitude: 0, longitude: 0, tags: ['People/Ana Lozano ', 'takeout-x'] } }),
      );

      const tags = mocks.metadata.writeTags.mock.calls[0][1] as any;
      // the trailing space of a Google person name is kept, as Go sends it
      expect(tags.TagsList).toEqual(['People/Ana Lozano ', 'takeout-x']);
      expect(tags.DateTimeOriginal).toBeUndefined();
      expect(mocks.asset.unlockProperties).toHaveBeenCalledWith('asset-uuid', ['tags']);
      expect(mocks.event.emit).not.toHaveBeenCalledWith('AssetTag', expect.anything());
      extractionQueuedAfterSidecar();
    });

    it('a phone video whose only clock is the UTC QuickTime CreateDate gets no zone (UTC), not a derived UTC+0', async () => {
      mocks.metadata.readTags.mockResolvedValue(pixelVideoBoostCover() as any);

      await (sut as any).processUpload(run(), settings(), coverRow());

      const created = createdUpdate()![1] as any;
      // no zone evidence: nothing invented (not the home zone either), the moment shows in UTC
      expect(created.zone).toBeNull();
      expect(created.zoneSource).toBe('google');
      expect(created.fallbacks).toContain('zoneAssumed');
      expect((mocks.asset.create.mock.calls[0][0] as any).localDateTime).toEqual(new Date('2026-09-30T05:45:17Z'));
      const exif = (dateUpserts()[0][0] as any).exif;
      expect(exif.dateTimeOriginal).toBe('2026-09-30T05:45:17.000Z');
      expect(exif.timeZone).toBe('UTC');
      expect((mocks.metadata.writeTags.mock.calls[0][1] as any).DateTimeOriginal).toBe('2026-09-30T05:45:17.000Z');
    });

    it('a date with no zone evidence is written as UTC whatever the zone of the server', async () => {
      // family runs with TZ=America/New_York: the sidecar of run 841707f1 said 00:11:28-04:00 for a 04:11:28Z moment,
      // and extraction took that offset as the zone of the capture
      Settings.defaultZone = 'America/New_York';
      mocks.metadata.readTags.mockResolvedValue(pixelVideoBoostCover() as any);

      await (sut as any).processUpload(run(), settings(), coverRow());

      expect((dateUpserts()[0][0] as any).exif.timeZone).toBe('UTC');
      expect((mocks.metadata.writeTags.mock.calls[0][1] as any).DateTimeOriginal).toBe('2026-09-30T05:45:17.000Z');
      expect((mocks.asset.create.mock.calls[0][0] as any).localDateTime).toEqual(new Date('2026-09-30T05:45:17Z'));
    });

    it('a video with GPS but no make (Video Boost MAIN) gets the zone at its position', async () => {
      Settings.defaultZone = 'America/New_York';
      mocks.metadata.readTags.mockResolvedValue(pixelVideoBoostMain() as any);

      await (sut as any).processUpload(run(), settings(), mainRow());

      const created = createdUpdate()![1] as any;
      expect(created.zone).toBe('UTC+1');
      expect(created.zoneSource).toBe('gps');
      expect(created.fallbacks).not.toContain('zoneAssumed');
      expect((mocks.asset.create.mock.calls[0][0] as any).localDateTime).toEqual(new Date('2026-10-07T05:11:28Z'));
      const exif = (dateUpserts()[0][0] as any).exif;
      expect(exif.dateTimeOriginal).toBe('2026-10-07T05:11:28.000+01:00');
      expect(exif.timeZone).toBe('UTC+1');
      const tags = mocks.metadata.writeTags.mock.calls[0][1] as any;
      expect(tags.DateTimeOriginal).toBe('2026-10-07T05:11:28.000+01:00');
      expect(tags.GPSLatitude).toBeUndefined();
    });

    it('both halves of a Video Boost pair get the same zone', async () => {
      mocks.metadata.readTags.mockResolvedValue(pixelVideoBoostMain() as any);
      await (sut as any).processUpload(run(), settings(), mainRow());
      const main = createdUpdate()![1] as any;

      mocks.takeout.updateRunFile.mockClear();
      mocks.metadata.readTags.mockResolvedValue({
        ...pixelVideoBoostMain(),
        AndroidMake: 'Google',
        AndroidModel: 'Pixel 9 Pro XL',
      } as any);
      await (sut as any).processUpload(
        run(),
        settings(),
        uploadRow({ ...mainRow(), originalFileName: 'PXL_20261007_040137078.VB-01.COVER.mp4' }),
      );
      const cover = createdUpdate()![1] as any;

      expect(cover.zoneSource).toBe('derivedOffset');
      expect(main.zone).toBe('UTC+1');
      expect(cover.zone).toBe(main.zone);
    });

    it("a file with no GPS and no zone evidence gets the zone at Google's location", async () => {
      mocks.metadata.readTags.mockResolvedValue(pixelVideoBoostCover() as any);

      await (sut as any).processUpload(
        run(),
        settings(),
        uploadRow({ ...coverRow(), plan: { latitude: 51.8588, longitude: -2.2513, tags: [] } }),
      );

      const created = createdUpdate()![1] as any;
      expect(created.zone).toBe('UTC+1');
      expect(created.zoneSource).toBe('gps');
      expect(created.fallbacks).not.toContain('zoneAssumed');
      const tags = mocks.metadata.writeTags.mock.calls[0][1] as any;
      expect(tags.DateTimeOriginal).toBe('2026-09-30T06:45:17.000+01:00');
      expect(tags.GPSLatitude).toBe(51.8588);
      expect(tags.GPSLongitude).toBe(-2.2513);
    });

    it('a video CreationDate written in UTC (+00:00) is not a recorded zone', async () => {
      const creationDate = {
        year: 2026,
        month: 9,
        day: 30,
        hour: 5,
        minute: 45,
        second: 17,
        tzoffsetMinutes: 0,
        zoneName: 'UTC',
      };
      mocks.metadata.readTags.mockResolvedValue({
        ...pixelVideoBoostCover(),
        tzSource: 'CreationDate',
        CreationDate: creationDate,
      } as any);

      await (sut as any).processUpload(run(), settings(), coverRow());

      const created = createdUpdate()![1] as any;
      expect(created.zone).toBeNull();
      expect(created.zoneSource).toBe('google');
      expect(created.fallbacks).toContain('zoneAssumed');
    });

    it('a video CreationDate with a real offset still counts as the file zone (rule 1, nothing stored)', async () => {
      mocks.metadata.readTags.mockResolvedValue({
        ...pixelVideoBoostCover(),
        Make: 'Apple',
        Model: 'iPhone 15',
        zone: 'UTC-4',
        tz: 'UTC-4',
        tzSource: 'CreationDate',
        CreationDate: {
          year: 2026,
          month: 9,
          day: 30,
          hour: 1,
          minute: 45,
          second: 17,
          tzoffsetMinutes: -240,
          zoneName: 'UTC-4',
        },
      } as any);

      await (sut as any).processUpload(run(), settings(), coverRow());

      const created = createdUpdate()![1] as any;
      expect(created.zone).toBe('UTC-4');
      expect(created.zoneSource).toBe('fileOffset');
      expect(dateUpserts()).toHaveLength(0);
    });

    it('a phone video with GPS keeps the offset of its QuickTime date shifted into the GPS zone', async () => {
      // readTags of PXL_20260924_082940796.mp4 (Pixel 9 Pro XL, run 15c636d6): exiftool moves the UTC CreateDate
      // (raw 08:30:02) into the GeolocationTimeZone, so the wall clock is 00:30:02 and Google says 08:30:02Z.
      const sitka = {
        year: 2026,
        month: 9,
        day: 24,
        hour: 0,
        minute: 30,
        second: 2,
        tzoffsetMinutes: -480,
        zoneName: 'America/Sitka',
      };
      mocks.metadata.readTags.mockResolvedValue({
        MIMEType: 'video/mp4',
        AndroidMake: 'Google',
        AndroidModel: 'Pixel 9 Pro XL',
        GPSLatitude: 55.9598,
        GPSLongitude: -133.6463,
        zone: 'America/Sitka',
        tz: 'America/Sitka',
        tzSource: 'GeolocationTimeZone',
        CreateDate: sitka,
        MediaCreateDate: sitka,
      } as any);

      await (sut as any).processUpload(
        run(),
        settings(),
        uploadRow({
          originalFileName: 'PXL_20260924_082940796.mp4',
          targetPath: '/tmp/does-not-exist/asset-uuid.mp4',
          captureDate: new Date('2026-09-24T08:30:02Z'),
        }),
      );

      const created = createdUpdate()![1] as any;
      expect(created.zone).toBe('UTC-8');
      expect(created.zoneSource).toBe('derivedOffset');
    });

    it('a phone video with GPS in a zone at UTC+0 still gets +0 from its shifted clock', async () => {
      const dublin = {
        year: 2025,
        month: 3,
        day: 21,
        hour: 9,
        minute: 31,
        second: 57,
        tzoffsetMinutes: 0,
        zoneName: 'Europe/Dublin',
      };
      mocks.metadata.readTags.mockResolvedValue({
        MIMEType: 'video/mp4',
        AndroidMake: 'Google',
        AndroidModel: 'Pixel 9 Pro XL',
        GPSLatitude: 53.35,
        GPSLongitude: -6.26,
        zone: 'Europe/Dublin',
        tz: 'Europe/Dublin',
        tzSource: 'GeolocationTimeZone',
        CreateDate: dublin,
      } as any);

      await (sut as any).processUpload(
        run(),
        settings(),
        uploadRow({
          originalFileName: 'PXL_20250321_092953241.mp4',
          targetPath: '/tmp/does-not-exist/asset-uuid.mp4',
          captureDate: new Date('2025-03-21T09:31:57Z'),
        }),
      );

      const created = createdUpdate()![1] as any;
      expect(created.zone).toBe('UTC+0');
      expect(created.zoneSource).toBe('derivedOffset');
    });

    it('writes Google GPS to the sidecar when the file lacks GPS', async () => {
      mocks.metadata.readTags.mockResolvedValue({
        Make: 'Google',
        Model: 'Pixel 5',
        DateTimeOriginal: '2020:06:15 07:00:00',
      } as any);

      await (sut as any).processUpload(
        run(),
        settings(),
        uploadRow({ plan: { latitude: 40.1, longitude: -73.2, tags: [] } }),
      );

      expect(mocks.metadata.writeTags).toHaveBeenCalledTimes(1);
      const tags = mocks.metadata.writeTags.mock.calls[0][1] as any;
      expect(tags.GPSLatitude).toBe(40.1);
      expect(tags.GPSLongitude).toBe(-73.2);
      expect(dateUpserts()).toHaveLength(1);
      extractionQueuedAfterSidecar();
    });

    it('does not write Google GPS to the sidecar when the file already has GPS', async () => {
      mocks.metadata.readTags.mockResolvedValue({
        Make: 'Google',
        Model: 'Pixel 5',
        DateTimeOriginal: '2020:06:15 07:00:00',
        GPSLatitude: 1,
        GPSLongitude: 2,
      } as any);

      await (sut as any).processUpload(
        run(),
        settings(),
        uploadRow({ plan: { latitude: 40.1, longitude: -73.2, tags: [] } }),
      );

      const tags = mocks.metadata.writeTags.mock.calls[0]?.[1] as any;
      expect(tags?.GPSLatitude).toBeUndefined();
      expect(tags?.GPSLongitude).toBeUndefined();
    });
  });

  describe('processUpload result counters', () => {
    it('records album, tag and metadata flags on the row for the run counters', async () => {
      mocks.metadata.readTags.mockResolvedValue({ Make: 'Apple', zone: 'UTC-5', zoneSource: 'offset' } as any);
      mocks.album.getAll.mockResolvedValue([]);
      mocks.album.create.mockResolvedValue({ id: 'album-1' } as any);
      mocks.album.addAssetIds.mockResolvedValue(undefined as any);
      mocks.tag.upsertValue.mockImplementation(
        ({ value }: any) => Promise.resolve({ id: `tag-${value}`, value }) as any,
      );
      mocks.tag.upsertAssetIds.mockResolvedValue([] as any);
      mocks.asset.upsertMetadata.mockResolvedValue(undefined as any);
      const row = uploadRow({
        plan: { latitude: 0, longitude: 0, tags: ['takeout-x'], albums: [{ title: 'Trip' }], extra: { views: 1 } },
      });

      await (sut as any).processUpload(run(), { ...settings(), syncAlbums: true, googlePhotosFields: true }, row);

      const last = mocks.takeout.updateRunFile.mock.calls.findLast((c) => c[0] === 'rf-1' && (c[1] as any).fallbacks);
      expect((last![1] as any).fallbacks).toEqual(
        expect.arrayContaining(['tagged', 'albumCreated:Trip', 'albumAdded', 'metadataSaved']),
      );
    });
  });

  describe('google-photos metadata', () => {
    const extra = { url: 'https://photos.google.com/photo/AF1Qip', views: 1 };

    beforeEach(() => {
      mocks.metadata.readTags.mockResolvedValue({ Make: 'Apple', zone: 'UTC-5', zoneSource: 'offset' } as any);
      mocks.asset.upsertMetadata.mockResolvedValue(undefined as any);
    });

    it('saves the Google account of the export with the url', async () => {
      const withEmail = { ...run(), templateVars: { ...run().templateVars, email: 'someone@example.com' } };

      await (sut as any).processUpload(
        withEmail,
        { ...settings(), googlePhotosFields: true },
        uploadRow({ plan: { tags: [], extra } }),
      );

      expect(mocks.asset.upsertMetadata).toHaveBeenCalledWith('asset-uuid', [
        { key: 'google-photos', value: { ...extra, account: 'someone@example.com' } },
      ]);
    });

    it('saves no account for a run without an email', async () => {
      await (sut as any).processUpload(
        run(),
        { ...settings(), googlePhotosFields: true },
        uploadRow({ plan: { tags: [], extra } }),
      );

      expect(mocks.asset.upsertMetadata).toHaveBeenCalledWith('asset-uuid', [{ key: 'google-photos', value: extra }]);
    });
  });

  describe('a server copy dated from its file times takes the Google moment', () => {
    // [RWBY MMD] Apple Pie ... .mp4 on family (2026-09-29): uploaded through the web before the Takeout run, no date
    // in the file, so Immich dated it from the download time 2026-09-28 22:19Z; the Takeout run matched its JSON
    // (normal) with photoTakenTime 2019-05-26T00:04:52Z, found the bytes on the server and only saved metadata.
    const name = '[RWBY MMD] Apple Pie - Sisterly HD [JIC JIC] - Pornhub.com.mp4';
    const googleTaken = new Date('2019-05-26T00:04:52Z');
    const downloaded = new Date('2026-09-28T22:19:36.520Z');
    const serverAsset = (over: Record<string, unknown> = {}) => ({
      id: 'server-asset',
      originalPath: '/data/upload/user/1b/70/1b70c4a2.mp4',
      originalFileName: name,
      fileCreatedAt: downloaded,
      exifInfo: { dateTimeOriginal: downloaded, timeZone: null, lockedProperties: [] },
      files: [],
      ...over,
    });
    const duplicateRow = (over: Record<string, unknown> = {}) => ({
      id: 'rf-dupe',
      seq: 25_289,
      takeoutPath: `Takeout/Google Photos/Photos from 2019/${name}`,
      jsonPath: `Takeout/Google Photos/Photos from 2019/${name}.supplemental-metadata.json`,
      originalFileName: name,
      action: TakeoutRunFileAction.ServerDuplicate as string,
      status: TakeoutRunFileStatus.Planned as string,
      assetId: 'server-asset',
      captureDate: googleTaken,
      rotation: 0,
      fallbacks: [] as string[],
      plan: { tags: [] },
      ...over,
    });

    beforeEach(() => {
      mocks.asset.getByIds.mockResolvedValue([serverAsset()] as any);
      mocks.asset.getById.mockResolvedValue(serverAsset() as any);
      mocks.metadata.readTags.mockResolvedValue(datelessMp4() as any);
    });

    it('stores the Google moment as a locked date and lets SidecarWrite write it, like PUT /assets/:id', async () => {
      const row = duplicateRow();
      await (sut as any).processExisting(run(), settings(), row, [row]);

      const puts = dateUpserts();
      expect(puts).toHaveLength(1);
      const exif = (puts[0][0] as any).exif;
      expect(exif.assetId).toBe('server-asset');
      // no zone evidence: the moment is stored in UTC, as for a new upload
      expect(exif.dateTimeOriginal).toBe('2019-05-26T00:04:52.000Z');
      // said out loud: SidecarWrite writes a date without a zone in the zone of the server
      expect(exif.timeZone).toBe('UTC');
      expect(exif.lockedProperties).toEqual(expect.arrayContaining(['dateTimeOriginal', 'timeZone']));
      expect((puts[0][0] as any).lockedPropertiesBehavior).toBe('append');
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.SidecarWrite, data: { id: 'server-asset' } });
      expect(lastFlags()).toContain('dateFromGoogle');
    });

    it('does the same for a better copy on the server', async () => {
      const row = duplicateRow({ action: TakeoutRunFileAction.BetterOnServer });
      await (sut as any).processExisting(run(), settings(), row, [row]);

      expect(dateUpserts()).toHaveLength(1);
      expect(lastFlags()).toContain('dateFromGoogle');
    });

    it('takes the zone of an exact screenshot name, like a new upload', async () => {
      // Screenshot_20161106-002832.png: a 03:28:32Z Google time is 00:28:32 at UTC-3 (rule 3)
      const shot = 'Screenshot_20161106-002832.png';
      mocks.asset.getById.mockResolvedValue(serverAsset({ originalFileName: shot }) as any);
      mocks.metadata.readTags.mockResolvedValue({ MIMEType: 'image/png', FileType: 'PNG' } as any);
      const row = duplicateRow({
        takeoutPath: `Takeout/Google Photos/Photos from 2016/${shot}`,
        originalFileName: shot,
        captureDate: new Date('2016-11-06T03:28:32Z'),
      });
      await (sut as any).processExisting(run(), settings(), row, [row]);

      const exif = (dateUpserts()[0][0] as any).exif;
      expect(exif.dateTimeOriginal).toBe('2016-11-06T00:28:32.000-03:00');
      expect(exif.timeZone).toBe('UTC-3');
    });

    it('leaves a file that carries its own date', async () => {
      mocks.metadata.readTags.mockResolvedValue({ ...datelessMp4(), CreateDate: '2026:09:28 22:19:36' } as any);
      const row = duplicateRow();
      await (sut as any).processExisting(run(), settings(), row, [row]);

      expect(dateUpserts()).toHaveLength(0);
      expect(mocks.job.queue).not.toHaveBeenCalledWith({ name: JobName.SidecarWrite, data: { id: 'server-asset' } });
      expect(lastFlags()).not.toContain('dateFromGoogle');
    });

    it('leaves an asset whose sidecar carries a date (set by the user or an uploader)', async () => {
      mocks.asset.getById.mockResolvedValue(
        serverAsset({
          files: [{ id: 'f', type: 'sidecar', path: '/data/upload/user/1b/70/1b70c4a2.mp4.xmp', isEdited: false }],
        }) as any,
      );
      mocks.metadata.readTags.mockImplementation((path: string) =>
        Promise.resolve((path.endsWith('.xmp') ? { DateTimeOriginal: '2026:09:28 22:19:36' } : datelessMp4()) as any),
      );
      const row = duplicateRow();
      await (sut as any).processExisting(run(), settings(), row, [row]);

      expect(mocks.metadata.readTags).toHaveBeenCalledWith('/data/upload/user/1b/70/1b70c4a2.mp4.xmp');
      expect(dateUpserts()).toHaveLength(0);
    });

    it('keeps a server date that is earlier than the Google one (an old file time may be the real one)', async () => {
      // Untitled.png: file time 2016-03-15, Google dated the upload 2016-11-06
      const early = new Date('2016-03-15T00:04:22Z');
      mocks.asset.getById.mockResolvedValue(
        serverAsset({ fileCreatedAt: early, exifInfo: { dateTimeOriginal: early, lockedProperties: [] } }) as any,
      );
      const row = duplicateRow({ captureDate: new Date('2016-11-06T06:28:38Z') });
      await (sut as any).processExisting(run(), settings(), row, [row]);

      expect(mocks.metadata.readTags).not.toHaveBeenCalled();
      expect(dateUpserts()).toHaveLength(0);
    });

    it('keeps a server date within a minute of the Google one', async () => {
      const close = new Date(googleTaken.getTime() + 30_000);
      mocks.asset.getById.mockResolvedValue(
        serverAsset({ fileCreatedAt: close, exifInfo: { dateTimeOriginal: close, lockedProperties: [] } }) as any,
      );
      const row = duplicateRow();
      await (sut as any).processExisting(run(), settings(), row, [row]);

      expect(dateUpserts()).toHaveLength(0);
    });

    it('never overrides a date the user is setting (locked)', async () => {
      mocks.asset.getById.mockResolvedValue(
        serverAsset({ exifInfo: { dateTimeOriginal: downloaded, lockedProperties: ['dateTimeOriginal'] } }) as any,
      );
      const row = duplicateRow();
      await (sut as any).processExisting(run(), settings(), row, [row]);

      expect(dateUpserts()).toHaveLength(0);
    });

    it('does nothing without a Google date, or when the file cannot be read', async () => {
      const noDate = duplicateRow({ captureDate: null });
      await (sut as any).processExisting(run(), settings(), noDate, [noDate]);
      expect(dateUpserts()).toHaveLength(0);

      mocks.metadata.readTags.mockRejectedValue(new Error('ENOENT'));
      const unreadable = duplicateRow();
      await (sut as any).processExisting(run(), settings(), unreadable, [unreadable]);
      expect(dateUpserts()).toHaveLength(0);
    });

    it('leaves another copy of this run to the row that handled the asset', async () => {
      const source = duplicateRow({ status: TakeoutRunFileStatus.Done });
      const copy = { ...copyOf(source.seq), captureDate: googleTaken };
      await (sut as any).processExisting(run(), settings(), copy, [source, copy]);

      expect(mocks.asset.getById).not.toHaveBeenCalled();
      expect(dateUpserts()).toHaveLength(0);
    });
  });

  describe('a previously deleted file is handled like an upload of it (services/shared/deleted-reimport)', () => {
    const remembered = { assetId: 'deleted-asset', originalFileName: 'photo.jpg', deletedAt: new Date() };

    beforeEach(() => {
      mocks.metadata.readTags.mockResolvedValue({} as any);
      mocks.asset.create.mockResolvedValue({
        id: 'asset-uuid',
        checksum: Buffer.from('abcd'),
        originalPath: '/tmp/does-not-exist/asset-uuid.jpg',
      } as any);
      mocks.assetDeletedChecksum.get.mockResolvedValue(remembered);
    });

    it('does not import it in skip mode: a previouslyDeletedSkipped report row, the owner is told', async () => {
      mocks.user.getMetadata.mockResolvedValue(preferences(DeletedReimportMode.Skip));
      const row = uploadRow();

      await (sut as any).processUpload(run(), settings(), row);

      expect(mocks.assetDeletedChecksum.get).toHaveBeenCalledWith(userId, row.checksum);
      expect(mocks.asset.create).not.toHaveBeenCalled();
      expect(mocks.takeout.updateRunFile).toHaveBeenCalledExactlyOnceWith('rf-1', {
        action: TakeoutRunFileAction.PreviouslyDeletedSkipped,
        status: TakeoutRunFileStatus.Skipped,
        reason: 'previously deleted (skipped)',
        targetPath: null,
      });
      expect(row).toMatchObject({
        action: TakeoutRunFileAction.PreviouslyDeletedSkipped,
        status: TakeoutRunFileStatus.Skipped,
        targetPath: null,
      });
      expect(mocks.assetDeletedChecksum.markReimported).toHaveBeenCalledExactlyOnceWith(
        userId,
        row.checksum,
        DeletedReimportMode.Skip,
      );
      expect(mocks.event.emit).toHaveBeenCalledExactlyOnceWith('AssetDeletedReimport', { userId });
      expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      expect(mocks.album.addAssetIds).not.toHaveBeenCalled();
    });

    it('imports it and moves it to the trash right away in trash mode', async () => {
      mocks.user.getMetadata.mockResolvedValue(preferences(DeletedReimportMode.Trash));

      await (sut as any).processUpload(run(), settings(), uploadRow());

      expect(mocks.asset.create).toHaveBeenCalledTimes(1);
      expect(mocks.asset.upsertMetadata).toHaveBeenCalledWith('asset-uuid', [
        {
          key: AssetMetadataKey.DeletedReimport,
          value: { mode: DeletedReimportMode.Trash, reimportedAt: expect.any(String) },
        },
      ]);
      expect(mocks.asset.updateAll).toHaveBeenCalledExactlyOnceWith(['asset-uuid'], {
        deletedAt: expect.any(Date),
        status: AssetStatus.Trashed,
      });
      expect(mocks.event.emit).toHaveBeenCalledWith('AssetTrashAll', { assetIds: ['asset-uuid'], userId });
      expect(mocks.assetDeletedChecksum.markReimported).toHaveBeenCalledExactlyOnceWith(
        userId,
        Buffer.from('abcd'),
        DeletedReimportMode.Trash,
      );
      const reimports = mocks.event.emit.mock.calls.filter(([name]) => name === 'AssetDeletedReimport');
      expect(reimports).toEqual([['AssetDeletedReimport', { userId }]]);
      expect(mocks.album.addAssetIds).not.toHaveBeenCalled();
      // recorded with the created state, so the report shows it and a resume does not handle it again
      expect((createdUpdate()![1] as any).fallbacks).toContain('previouslyDeleted:trash');
    });

    it('imports it and adds it to the "Previously deleted" album in album mode', async () => {
      const album = { id: 'album-prev', albumUsers: [{ user: { id: userId }, role: AlbumUserRole.Owner }] };
      mocks.user.getMetadata.mockResolvedValue(preferences(DeletedReimportMode.Album, album.id));
      mocks.album.getById.mockResolvedValue(album as any);

      await (sut as any).processUpload(run(), settings(), uploadRow());

      expect(mocks.asset.create).toHaveBeenCalledTimes(1);
      expect(mocks.album.getById).toHaveBeenCalledWith(album.id);
      expect(mocks.album.create).not.toHaveBeenCalled();
      expect(mocks.album.addAssetIds).toHaveBeenCalledExactlyOnceWith(album.id, ['asset-uuid']);
      expect(mocks.event.emit).toHaveBeenCalledWith('AlbumUpdate', {
        id: album.id,
        userIds: [userId],
        recipientIds: [],
      });
      expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      expect(mocks.assetDeletedChecksum.markReimported).toHaveBeenCalledExactlyOnceWith(
        userId,
        Buffer.from('abcd'),
        DeletedReimportMode.Album,
      );
      expect(mocks.event.emit).toHaveBeenCalledWith('AssetDeletedReimport', { userId });
      expect((createdUpdate()![1] as any).fallbacks).toContain('previouslyDeleted:album');
    });

    it('creates the "Previously deleted" album when the user has none', async () => {
      mocks.user.getMetadata.mockResolvedValue(preferences(DeletedReimportMode.Album));
      mocks.album.create.mockResolvedValue({ id: 'album-new' } as any);

      await (sut as any).processUpload(run(), settings(), uploadRow());

      expect(mocks.album.create).toHaveBeenCalledWith(
        expect.objectContaining({ albumName: 'Previously deleted' }),
        [],
        [{ userId, role: AlbumUserRole.Owner }],
        userId,
      );
      expect(mocks.album.addAssetIds).toHaveBeenCalledWith('album-new', ['asset-uuid']);
    });

    it('imports a file that was never deleted like any other', async () => {
      mocks.assetDeletedChecksum.get.mockResolvedValue(undefined);

      await (sut as any).processUpload(run(), settings(), uploadRow());

      expect(mocks.asset.create).toHaveBeenCalledTimes(1);
      expect(mocks.user.getMetadata).not.toHaveBeenCalled();
      expect(mocks.assetDeletedChecksum.markReimported).not.toHaveBeenCalled();
      expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      expect((createdUpdate()![1] as any).fallbacks).not.toContain('previouslyDeleted:trash');
    });

    it('leaves a file that turned out to be on the server alone', async () => {
      mocks.user.getMetadata.mockResolvedValue(preferences(DeletedReimportMode.Trash));
      mocks.asset.create.mockRejectedValue(new Error('duplicate checksum'));
      mocks.asset.getUploadAssetIdByChecksum.mockResolvedValue('server-asset');
      const row = uploadRow();

      await (sut as any).processUpload(run(), settings(), row);

      expect(row).toMatchObject({ action: TakeoutRunFileAction.ServerDuplicate, assetId: 'server-asset' });
      expect(mocks.asset.upsertMetadata).not.toHaveBeenCalled();
      expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      expect(mocks.assetDeletedChecksum.markReimported).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalledWith('AssetDeletedReimport', expect.anything());
    });

    it('does not ask again for an asset a resume adopts', async () => {
      mocks.asset.getByIds.mockResolvedValue([
        { id: 'asset-uuid', originalPath: '/tmp/does-not-exist/asset-uuid.jpg' },
      ] as any);

      await (sut as any).processUpload(run(), settings(), uploadRow({ fallbacks: ['previouslyDeleted:trash'] }));

      expect(mocks.assetDeletedChecksum.get).not.toHaveBeenCalled();
      expect(mocks.asset.create).not.toHaveBeenCalled();
      expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      expect((createdUpdate()![1] as any).fallbacks).toContain('previouslyDeleted:trash');
    });

    it('skips another copy of a file that was not imported', async () => {
      const source = { id: 'rf-src', seq: 0, action: TakeoutRunFileAction.PreviouslyDeletedSkipped, assetId: null };
      const copy = copyOf();

      await (sut as any).processExisting(run(), settings(), copy, [source, copy]);

      expect(copy).toMatchObject({
        action: TakeoutRunFileAction.PreviouslyDeletedSkipped,
        status: TakeoutRunFileStatus.Skipped,
      });
      expect(mocks.takeout.updateRunFile).toHaveBeenCalledExactlyOnceWith('rf-copy', {
        action: TakeoutRunFileAction.PreviouslyDeletedSkipped,
        status: TakeoutRunFileStatus.Skipped,
        reason: 'previously deleted (skipped)',
        targetPath: null,
      });
      // the file was reported to the owner once, by the copy that was not imported
      expect(mocks.assetDeletedChecksum.markReimported).not.toHaveBeenCalled();
    });

    it('flags another copy of a file that was imported and trashed', async () => {
      const source = {
        id: 'rf-src',
        seq: 0,
        action: TakeoutRunFileAction.Upload,
        assetId: 'asset-uuid',
        fallbacks: ['previouslyDeleted:trash'],
      };
      const copy = copyOf();
      mocks.asset.getByIds.mockResolvedValue([{ id: 'asset-uuid' }] as any);

      await (sut as any).processExisting(run(), settings(), copy, [source, copy]);

      expect(copy.status).toBe(TakeoutRunFileStatus.Done);
      expect(copy.assetId).toBe('asset-uuid');
      expect(copy.fallbacks).toEqual(['previouslyDeleted:trash']);
      expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      expect(mocks.assetDeletedChecksum.markReimported).not.toHaveBeenCalled();
    });

    it('never stacks the asset of a previously deleted file', async () => {
      const members = [
        { id: 'rf-a', groupOrder: 0, isCover: true, status: TakeoutRunFileStatus.Done, assetId: 'a', fallbacks: [] },
        {
          id: 'rf-b',
          groupOrder: 1,
          status: TakeoutRunFileStatus.Done,
          assetId: 'b',
          fallbacks: ['previouslyDeleted:trash'],
        },
      ];

      await (sut as any).stackGroup(run(), members, members);

      expect(mocks.stack.create).not.toHaveBeenCalled();
      expect((sut as any).stackPending(members, members)).toBe(false);
    });

    it('never stacks a server duplicate that is in the trash', async () => {
      // family 2026-09-29: an original was stacked with its trashed edited copy, and the trashed cover hid the stack
      const members = [
        {
          id: 'rf-a',
          groupOrder: 0,
          isCover: true,
          action: TakeoutRunFileAction.ServerDuplicate,
          status: TakeoutRunFileStatus.Done,
          assetId: 'a',
          reason: 'already on the server (in trash)',
          fallbacks: [],
        },
        { id: 'rf-b', groupOrder: 1, status: TakeoutRunFileStatus.Done, assetId: 'b', fallbacks: [] },
      ];

      await (sut as any).stackGroup(run(), members, members);

      expect(mocks.stack.create).not.toHaveBeenCalled();
      expect((sut as any).stackPending(members, members)).toBe(false);
    });

    it('stacks a group as a manual stack that sees private assets and keeps it all private', async () => {
      const members = [
        { id: 'rf-a', groupOrder: 0, isCover: true, status: TakeoutRunFileStatus.Done, assetId: 'a', fallbacks: [] },
        {
          id: 'rf-b',
          groupOrder: 1,
          action: TakeoutRunFileAction.ServerDuplicate,
          status: TakeoutRunFileStatus.Done,
          assetId: 'b',
          fallbacks: [],
        },
      ];
      // 'b' was on the server already, private and in a stack of its own with 'c'
      mocks.stack.getForUserEdit.mockResolvedValue([
        { id: 'old-stack', primaryAssetId: 'b', source: StackSource.Auto, assets: [{ id: 'b' }, { id: 'c' }] },
      ] as any);
      mocks.stack.create.mockResolvedValue({
        id: 'new-stack',
        assets: [
          { id: 'a', isPrivate: false },
          { id: 'b', isPrivate: true },
          { id: 'c', isPrivate: true },
        ],
      } as any);

      await (sut as any).stackGroup(run(), members, members);

      expect(mocks.stack.create).toHaveBeenCalledExactlyOnceWith(
        { ownerId: userId, source: StackSource.Manual },
        ['a', 'b'],
        { privateMode: true, userId },
      );
      expect(mocks.asset.updateAll).toHaveBeenCalledExactlyOnceWith(['a'], { isPrivate: true });
      expect(mocks.event.emit).toHaveBeenCalledWith('AssetPrivateUpdateAll', { assetIds: ['a'], userId });
      expect(mocks.event.emit).toHaveBeenCalledWith('StackCreate', { stackId: 'new-stack', userId });
      expect(mocks.event.emit).toHaveBeenCalledWith('StackUserEdit', {
        userId,
        stackId: 'old-stack',
        source: StackSource.Auto,
        action: StackUserEditAction.Merge,
        assetIds: ['b', 'c'],
        targetStackId: 'new-stack',
      });
    });
  });

  describe("a detected rotation, saved as an edit and rendered like the media repository, gives Google's copy", () => {
    // family 2026-10-05: 90 and 270 degree rotations were saved as 360 - angle and showed upside down
    const W = 120;
    const H = 80;
    // asymmetric pattern: a bright block in the top left corner and a horizontal gradient
    const grey = (x: number, y: number) => (x < W / 3 && y < H / 3 ? 255 : Math.floor((x * 200) / W));
    const image = () =>
      buildPpm(
        W,
        H,
        rawRgb(W, H, (x, y) => [grey(x, y), grey(x, y), grey(x, y)]),
      );
    const googleTurned = (angle: number) => {
      const [width, height] = angle === 180 ? [W, H] : [H, W];
      const source = (x: number, y: number) => {
        if (angle === 90) {
          return grey(y, H - 1 - x);
        }
        return angle === 180 ? grey(W - 1 - x, H - 1 - y) : grey(W - 1 - y, x);
      };
      return buildPpm(
        width,
        height,
        rawRgb(width, height, (x, y) => [source(x, y), source(x, y), source(x, y)]),
      );
    };
    const media = new MediaRepository(
      automock(LoggingRepository, { args: [undefined, { getEnv: () => ({}) }], strict: false }),
    );
    // the edited preview, made like the edit thumbnail job: the decoded original saved with the asset's edits
    const render = async (edits: AssetEditActionItem[]) => {
      using dir = mkdtempDisposableSync(join(tmpdir(), 'takeout-rotation-'));
      const file = join(dir.path, 'preview.jpeg');
      using decoded = await media.decodeImage(image(), { profile: Colorspace.Srgb, strict: true });
      await media.generateThumbnail(
        decoded,
        {
          format: ImageFormat.Jpeg,
          quality: 90,
          progressive: false,
          effort: ImageEffort.Low,
          decodingTier: 0,
          size: 1440,
          edits,
        },
        file,
      );
      return readFileSync(file);
    };

    for (const googleAngle of [90, 180, 270]) {
      it(`Google turned the photo ${googleAngle} degrees clockwise`, async () => {
        const original = await sampleOf(image());
        const googleCopy = await sampleOf(googleTurned(googleAngle));
        const detected = detectRotationFromSamples(original, googleCopy);
        expect(detected).toBe(googleAngle);

        mocks.asset.getById.mockResolvedValue({
          type: 'IMAGE',
          originalPath: '/x/a.jpg',
          exifInfo: { exifImageWidth: W, exifImageHeight: H },
          edits: [],
        } as any);
        mocks.assetEdit.replaceAll.mockResolvedValue(undefined as any);
        await (sut as any).applyRotationNow('asset-a', detected);

        const [, edits] = mocks.assetEdit.replaceAll.mock.calls[0] as any;
        expect(edits).toEqual([{ action: AssetEditAction.Rotate, parameters: { angle: googleAngle } }]);
        const rendered = await sampleOf(await render(edits));
        expect([rendered.width, rendered.height]).toEqual([googleCopy.width, googleCopy.height]);
        expect(meanDifference(rendered.sample, googleCopy.sample)).toBeLessThan(6);
        expect(detectRotationFromSamples(original, rendered)).toBe(googleAngle);
      });
    }

    it.each([90, 270])('the old 360 - angle edit renders a %i degree turn the other way', async (googleAngle) => {
      const googleCopy = await sampleOf(googleTurned(googleAngle));
      const rendered = await sampleOf(
        await render([{ action: AssetEditAction.Rotate, parameters: { angle: 360 - googleAngle } }]),
      );
      expect(meanDifference(rendered.sample, googleCopy.sample)).toBeGreaterThan(20);
    });
  });

  describe('phaseRotateFaces: section 11 D1 rotate-only face reconciliation', () => {
    it('rotates the original, re-detects faces, reconciles the copy people, then drops the copy in that order', async () => {
      const original = {
        id: 'rf-orig',
        seq: 0,
        assetId: 'asset-orig',
        status: TakeoutRunFileStatus.Created,
        action: TakeoutRunFileAction.Upload,
        rotation: 90,
        plan: { rotateOriginal: true, rotateAngle: 90, rotateCopySeqs: [1], tags: ['People/Alice'] },
      };
      const copy = {
        id: 'rf-copy',
        seq: 1,
        assetId: null,
        status: TakeoutRunFileStatus.Skipped,
        action: TakeoutRunFileAction.RotateOnlyDropped,
        plan: { rotateCopyOf: 0, tags: ['People/Bob'] },
      };

      mocks.asset.getById.mockResolvedValue({
        type: 'IMAGE',
        originalPath: '/x/asset-orig.jpg',
        exifInfo: { exifImageWidth: 100, exifImageHeight: 200 },
        edits: [],
      } as any);
      mocks.job.run.mockResolvedValue(undefined as any);
      mocks.assetEdit.replaceAll.mockResolvedValue(undefined as any);
      mocks.tag.upsertValue.mockImplementation(
        ({ value }: any) => Promise.resolve({ id: `tag-${value}`, value }) as any,
      );

      await (sut as any).phaseRotateFaces(run(), settings(), [original, copy]);

      // rotation edit applied to the original, clockwise like the detected angle
      expect(mocks.assetEdit.replaceAll).toHaveBeenCalledWith('asset-orig', [
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
      ]);
      // face detection queued + awaited on the original
      expect(mocks.job.run).toHaveBeenCalledWith({
        name: JobName.AssetDetectFaces,
        data: { id: 'asset-orig', source: 'upload' },
      });
      // the copy's named people reconciled onto the original
      expect(mocks.tag.upsertAssetIds).toHaveBeenCalled();
      const assignedTagIds = mocks.tag.upsertAssetIds.mock.calls[0][0].map((t: any) => t.tagId);
      expect(assignedTagIds).toEqual(expect.arrayContaining(['tag-People/Alice', 'tag-People/Bob']));
      // the copy is dropped last: its Done transition happens after the rotation edit and face detection
      const dropCall = mocks.takeout.updateRunFile.mock.calls.find(
        (c) => c[0] === 'rf-copy' && (c[1] as any)?.status === TakeoutRunFileStatus.Done,
      );
      expect(dropCall).toBeTruthy();
      const dropOrder = mocks.takeout.updateRunFile.mock.invocationCallOrder.at(-1)!;
      expect(mocks.assetEdit.replaceAll.mock.invocationCallOrder[0]).toBeLessThan(dropOrder);
      expect(mocks.job.run.mock.invocationCallOrder.at(-1)!).toBeLessThan(dropOrder);
    });

    it('leaves the rotation of an existing-asset original to D1: never pending for the hook', async () => {
      const row = {
        id: 'rf-dup',
        seq: 2,
        assetId: null,
        dependsOnSeq: 0,
        status: TakeoutRunFileStatus.Planned,
        action: TakeoutRunFileAction.AlreadyProcessed,
        rotation: 90,
        plan: { rotateOriginal: true, rotateAngle: 90, rotateCopySeqs: [3], tags: [] },
      };
      const source = { id: 'rf-orig', seq: 0, assetId: 'asset-orig', status: TakeoutRunFileStatus.Done };
      mocks.asset.getByIds.mockResolvedValue([{ id: 'asset-orig' }] as any);
      // extraction has not run yet: no EXIF dimensions
      mocks.asset.getById.mockResolvedValue({ type: 'IMAGE', exifInfo: {}, edits: [] } as any);

      await (sut as any).processExisting(run(), { ...settings(), applyRotation: true }, row, [source, row]);

      const states = mocks.takeout.updateRunFile.mock.calls.map((call) => (call[1] as any).rotationState);
      expect(states.filter((state) => state !== undefined)).toEqual([]);
      expect(row.status).toBe(TakeoutRunFileStatus.Done);
      expect(row.assetId).toBe('asset-orig');
    });

    it('rotates an asset once when two originals share it, and reports the same state on both', async () => {
      const edits: unknown[] = [];
      mocks.asset.getById.mockImplementation(
        () =>
          Promise.resolve({
            type: 'IMAGE',
            originalPath: '/x/asset-orig.jpg',
            exifInfo: { exifImageWidth: 100, exifImageHeight: 200 },
            edits: [...edits],
          }) as any,
      );
      mocks.assetEdit.replaceAll.mockImplementation(((_id: string, list: unknown[]) => {
        edits.push(...list);
        return Promise.resolve();
      }) as any);
      mocks.job.run.mockResolvedValue(undefined as any);

      await (sut as any).phaseRotateFaces(run(), settings(), [
        sharedOriginal('rf-a', 0, 1),
        droppedCopy('rf-a-copy', 1, 0),
        sharedOriginal('rf-b', 2, 3),
        droppedCopy('rf-b-copy', 3, 2),
      ]);

      expect(mocks.assetEdit.replaceAll).toHaveBeenCalledTimes(1);
      const states = mocks.takeout.updateRunFile.mock.calls
        .filter((call) => (call[1] as any).rotationState !== undefined)
        .map((call) => [call[0], (call[1] as any).rotationState]);
      expect(states).toEqual([
        ['rf-a', 'applied'],
        ['rf-b', 'applied'],
      ]);
      const detections = mocks.job.run.mock.calls.filter((call) => (call[0] as any).name === JobName.AssetDetectFaces);
      expect(detections).toHaveLength(1);
    });

    it('never drops the copy when the original was not created', async () => {
      const original = {
        id: 'rf-orig',
        seq: 0,
        assetId: null,
        status: TakeoutRunFileStatus.Planned,
        action: TakeoutRunFileAction.Upload,
        rotation: 90,
        plan: { rotateOriginal: true, rotateAngle: 90, rotateCopySeqs: [1], tags: [] },
      };
      const copy = { id: 'rf-copy', seq: 1, status: TakeoutRunFileStatus.Skipped, plan: { rotateCopyOf: 0, tags: [] } };

      await (sut as any).phaseRotateFaces(run(), settings(), [original, copy]);

      expect(mocks.job.run).not.toHaveBeenCalled();
      expect(mocks.assetEdit.replaceAll).not.toHaveBeenCalled();
      expect(mocks.takeout.updateRunFile).not.toHaveBeenCalled();
    });
  });

  describe('verifyAndRequeue: finding T9/#9 post-import verification', () => {
    it('re-queues only the jobs that did not run for each created asset', async () => {
      const rows = [
        { assetId: 'a-img', action: TakeoutRunFileAction.Upload, status: TakeoutRunFileStatus.Done },
        { assetId: 'a-vid', action: TakeoutRunFileAction.Upload, status: TakeoutRunFileStatus.Created },
        { assetId: 'a-dupe', action: TakeoutRunFileAction.ServerDuplicate, status: TakeoutRunFileStatus.Done },
      ];
      mocks.takeout.getPostImportState.mockResolvedValue([
        // image is fully done -> nothing re-queued
        {
          id: 'a-img',
          type: AssetType.Image,
          hasThumbhash: true,
          metadataDone: true,
          hasPreview: true,
          hasThumbnail: true,
          hasEncodedVideo: false,
        },
        // video is missing metadata, thumbnail and its encoded video -> all three re-queued
        {
          id: 'a-vid',
          type: AssetType.Video,
          hasThumbhash: false,
          metadataDone: false,
          hasPreview: false,
          hasThumbnail: false,
          hasEncodedVideo: false,
        },
      ] as any);

      await (sut as any).verifyAndRequeue(rows);

      // only the two uploaded assets are checked (server duplicate excluded)
      expect(mocks.takeout.getPostImportState).toHaveBeenCalledWith(['a-img', 'a-vid']);
      const queued = mocks.job.queueAll.mock.calls[0][0].map((j: any) => j.name);
      expect(queued).toEqual(
        expect.arrayContaining([
          JobName.AssetExtractMetadata,
          JobName.AssetGenerateThumbnails,
          JobName.AssetEncodeVideo,
        ]),
      );
      // the fully-done image contributed no jobs
      expect(queued.filter((n: string) => n === JobName.AssetGenerateThumbnails)).toHaveLength(1);
    });

    it('queues nothing when there are no created upload assets', async () => {
      await (sut as any).verifyAndRequeue([
        { assetId: 'x', action: TakeoutRunFileAction.ServerDuplicate, status: TakeoutRunFileStatus.Done },
      ]);
      expect(mocks.takeout.getPostImportState).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });
  });
});
