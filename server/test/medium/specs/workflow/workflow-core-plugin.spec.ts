import { WorkflowStepConfig, WorkflowTrigger } from '@immich/plugin-sdk';
import { Kysely, sql } from 'kysely';
import { readFileSync } from 'node:fs';
import { PluginManifestDto } from 'src/dtos/plugin-manifest.dto.js';
import { AssetType, AssetVisibility, JobName, LogLevel, SystemMetadataKey } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { OcrRepository } from 'src/repositories/ocr.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { PluginRepository } from 'src/repositories/plugin.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { WorkflowRepository } from 'src/repositories/workflow.repository.js';
import { DB } from 'src/schema/index.js';
import { WorkflowExecutionService } from 'src/services/workflow-execution.service.js';
import { isMethodCompatible, resolveMethod } from 'src/utils/workflow.js';
import { MediumTestContext, mediumFactory } from 'test/medium.factory.js';
import { mockEnvData } from 'test/repositories/config.repository.mock.js';
import { newUuid } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let isInitialized = false;

class WorkflowTestContext extends MediumTestContext<typeof WorkflowExecutionService> {
  constructor(database: Kysely<DB>) {
    super(WorkflowExecutionService, {
      database,
      real: [
        AccessRepository,
        AlbumRepository,
        AssetRepository,
        CryptoRepository,
        DatabaseRepository,
        LoggingRepository,
        OcrRepository,
        PersonRepository,
        PluginRepository,
        StorageRepository,
        SystemMetadataRepository,
        TagRepository,
        UserRepository,
        WorkflowRepository,
      ],
      mock: [ResourceRepository, ConfigRepository, EventRepository, JobRepository, WebsocketRepository],
    });
  }

  async init() {
    if (isInitialized) {
      return;
    }

    const mockData = mockEnvData({});
    mockData.resourcePaths.corePlugin = '../packages/plugin-core';
    mockData.plugins.external.allow = false;
    this.getMock(ConfigRepository).getEnv.mockReturnValue(mockData);
    this.getMock(EventRepository).emit.mockResolvedValue();
    this.getMock(WebsocketRepository).clientSend.mockReturnValue();
    this.getMock(JobRepository).queueAll.mockResolvedValue();
    this.getMock(JobRepository).queue.mockResolvedValue();
    this.get(LoggingRepository).setLogLevel(LogLevel.Verbose);

    await this.sut.onPluginSync();
    await this.sut.onPluginLoad();

    isInitialized = true;
  }
}

type WorkflowTemplate = {
  ownerId: string;
  trigger: WorkflowTrigger;
  steps: WorkflowTemplateStep[];
  enabled?: boolean;
  logging?: boolean;
};

type WorkflowTemplateStep = {
  method: string;
  config?: WorkflowStepConfig;
};

const createWorkflow = async (template: WorkflowTemplate) => {
  const workflowRepo = ctx.get(WorkflowRepository);
  const pluginRepo = ctx.get(PluginRepository);

  const methods = await pluginRepo.getForValidation();
  const steps = template.steps.map((step) => {
    const pluginMethod = resolveMethod(methods, step.method);
    if (!pluginMethod) {
      throw new Error(`Plugin method not found: ${step.method}`);
    }

    return { ...step, pluginMethod };
  });

  return workflowRepo.create(
    {
      enabled: template.enabled ?? true,
      logging: template.logging ?? false,
      name: 'Test workflow',
      description: 'A workflow to test the core plugin',
      ownerId: template.ownerId,
      trigger: template.trigger,
    },
    steps.map((step) => ({
      enabled: true,
      pluginMethodId: step.pluginMethod.id,
      config: step.config,
    })),
  );
};

let ctx: WorkflowTestContext;

let db: Kysely<DB>;

const isFavorite = async (assetId: string) => {
  const asset = await ctx.get(AssetRepository).getById(assetId);
  return asset?.isFavorite;
};

// runs a workflow that favorites the asset when the given filter lets it through, on the OCR trigger so the asset
// data includes the recognized text
const passesFilter = async (assetId: string, ownerId: string, method: string, config: WorkflowStepConfig) => {
  const trigger = WorkflowTrigger.AssetOcrExtraction;
  const workflow = await createWorkflow({
    ownerId,
    trigger,
    steps: [{ method: `immich-plugin-core#${method}`, config }, { method: 'immich-plugin-core#assetFavorite' }],
  });

  await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId, trigger });
  const result = await isFavorite(assetId);
  await ctx.get(AssetRepository).update({ id: assetId, isFavorite: false });
  return result;
};

const newOcrLine = (assetId: string, text: string, y = 0.5) => ({
  assetId,
  text,
  boxScore: 0.9,
  textScore: 0.9,
  x1: 0.1,
  y1: y,
  x2: 0.4,
  y2: y,
  x3: 0.4,
  y3: y + 0.02,
  x4: 0.1,
  y4: y + 0.02,
});

const addOcr = (assetId: string, lines: Array<{ text: string; y?: number }>) =>
  ctx.get(OcrRepository).upsert(
    assetId,
    lines.map(({ text, y }) => newOcrLine(assetId, text, y)),
    lines.map(({ text }) => text).join(' '),
  );

const getTagValues = async (assetId: string) => {
  const rows = await ctx.database
    .selectFrom('tag_asset')
    .innerJoin('tag', 'tag.id', 'tag_asset.tagId')
    .select('tag.value')
    .where('tag_asset.assetId', '=', assetId)
    .execute();
  return rows.map(({ value }) => value).toSorted();
};

const getAllTagValues = async (userId: string) => {
  const tags = await ctx.get(TagRepository).getAll(userId);
  return tags.map(({ value }) => value).toSorted();
};

const getAlbumsOf = async (userId: string) => {
  const albums = await ctx.get(AlbumRepository).getAll(userId);
  const result: Record<string, string[]> = {};
  for (const album of albums) {
    const rows = await ctx.database
      .selectFrom('album_asset')
      .select('assetId')
      .where('albumId', '=', album.id)
      .execute();
    result[album.albumName] = rows.map(({ assetId }) => assetId).toSorted();
  }
  return result;
};

// who the people trigger says was added to the asset and removed from it
type PeopleChange = {
  peopleAdded?: Array<{ id: string; name: string }>;
  peopleRemoved?: Array<{ id: string; name: string }>;
};

// a workflow with one step that adds tags by a name, and a way to run it on an asset
const setupNamedTags = async (tagName: string, options: { tags?: string[]; ownerId?: string } = {}) => {
  let ownerId = options.ownerId;
  if (!ownerId) {
    const { user } = await ctx.newUser();
    ownerId = user.id;
  }

  const trigger = WorkflowTrigger.AssetPeopleChanged;
  const workflow = await createWorkflow({
    ownerId,
    trigger,
    logging: true,
    steps: [{ method: 'immich-plugin-core#assetAddTags', config: { tags: options.tags ?? [], tagName } }],
  });
  // without a change the run is one that no people change started: everyone in the asset counts as added
  const run = (assetId: string, change: PeopleChange = {}) =>
    ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId, trigger, ...change });
  const getResults = async () => {
    const logs = await ctx.get(WorkflowRepository).getLogs(workflow.id, { limit: 50 });
    return logs.map(({ result }) => result);
  };
  const getStepConfig = async () => {
    const updated = await ctx.get(WorkflowRepository).get(workflow.id);
    return updated?.steps[0].config;
  };

  return { ownerId, workflow, run, getResults, getStepConfig };
};

beforeAll(async () => {
  db = await getKyselyDB();
  ctx = new WorkflowTestContext(db);
  await ctx.init();
}, 30_000);

const setupRun = async () => {
  const { user } = await ctx.newUser();
  const [{ asset: match1 }, { asset: match2 }, { asset: other }, { asset: trashed }] = await Promise.all([
    ctx.newAsset({ ownerId: user.id, originalFileName: 'someuser_2025-01-01-00-00-00_1735689600000.mp4' }),
    ctx.newAsset({ ownerId: user.id, originalFileName: 'otheruser_2025-02-01-00-00-00_1738368000000.mp4' }),
    ctx.newAsset({ ownerId: user.id, originalFileName: 'PXL_20250101_000000000.mp4' }),
    ctx.newAsset({
      ownerId: user.id,
      originalFileName: 'deleted_2025-03-01-00-00-00_1740787200000.mp4',
      deletedAt: new Date(),
    }),
  ]);

  // another user's matching asset is never part of the run
  const { user: otherUser } = await ctx.newUser();
  await ctx.newAsset({ ownerId: otherUser.id, originalFileName: 'someuser_2025-01-01-00-00-00_1735689600001.mp4' });

  const workflow = await createWorkflow({
    ownerId: user.id,
    trigger: WorkflowTrigger.AssetMetadataExtraction,
    enabled: false,
    logging: true,
    steps: [
      {
        method: 'immich-plugin-core#assetFileFilter',
        config: { pattern: String.raw`_\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d_\d{13}\.mp4$`, matchType: 'regex' },
      },
      { method: 'immich-plugin-core#assetFavorite' },
    ],
  });

  return { user, workflow, match1, match2, other, trashed };
};

const manifest = JSON.parse(readFileSync('../packages/plugin-core/manifest.json').toString()) as PluginManifestDto;

const runTemplate = async (name: string, assetId: string, ownerId: string) => {
  const template = manifest.templates.find((template) => template.name === name)!;
  // swap the action for a favorite, to see which assets the filters let through
  const filters = template.steps.filter((step) => !step.method.endsWith('#assetAddTags'));
  const steps = [...filters, { method: 'immich-plugin-core#assetFavorite' }] as WorkflowTemplateStep[];
  const trigger = template.trigger as WorkflowTrigger;
  const workflow = await createWorkflow({ ownerId, trigger, steps });
  await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId, trigger });
  return isFavorite(assetId);
};

const fileFilter = (pattern: string, extra: Record<string, unknown> = {}) => ({
  method: 'immich-plugin-core#assetFileFilter',
  config: { pattern, matchType: 'regex', ...extra },
});
const typeFilter = (allowedTypes: string[]) => ({
  method: 'immich-plugin-core#assetTypeFilter',
  config: { allowedTypes },
});
const filterGroup = (mode: string, filters: WorkflowTemplateStep[]): WorkflowTemplateStep => ({
  method: 'immich-plugin-core#assetFilterGroup',
  config: { mode, filters } as WorkflowStepConfig,
});

const newPersonIn = async (ownerId: string, assetIds: string[], name = 'Someone') => {
  const { person } = await ctx.newPerson({ ownerId, name });
  const faces = [];
  for (const assetId of assetIds) {
    const { assetFace } = await ctx.newAssetFace({ assetId, personGroupId: person.personGroupId });
    faces.push(assetFace);
  }

  return { id: person.personGroupId, faces };
};

const getTagIds = async (assetId: string) => {
  const rows = await ctx.database.selectFrom('tag_asset').select('tagId').where('assetId', '=', assetId).execute();
  return rows.map(({ tagId }) => tagId);
};

const uuidV7 = async (offset: string) => {
  const { rows } = await sql<{ id: string }>`select immich_uuid_v7(now() + ${offset}::interval) as id`.execute(
    ctx.database,
  );
  return rows[0].id;
};

const nextMilliseconds = () => new Promise((resolve) => setTimeout(resolve, 5));

// a checkpoint that is safely after everything done so far and before everything done next (ids of one millisecond
// are in no particular order)
const newCheckpoint = async () => {
  await nextMilliseconds();
  const id = await uuidV7('0 seconds');
  await nextMilliseconds();
  return id;
};

type PeopleChangeJob = {
  workflowId: string;
  assetId: string;
  trigger: WorkflowTrigger;
  peopleAdded?: Array<{ id: string; name: string }>;
  peopleRemoved?: Array<{ id: string; name: string }>;
};

// looks once more at the people changes, as the next tick of the running server would, and returns the workflow runs
// it queued
const lookAgainForPeopleChanges = async (untilId?: string) => {
  vi.spyOn(ctx.get(WorkflowRepository), 'getPeopleChangeCheckpoint').mockResolvedValue(
    untilId ?? (await uuidV7('1 second')),
  );
  const queueAll = ctx.getMock(JobRepository).queueAll;
  queueAll.mockClear();

  await ctx.sut.handlePeopleChanges();

  return queueAll.mock.calls
    .flatMap(([jobs]) => jobs)
    .filter((job) => job.name === JobName.WorkflowAssetTrigger)
    .map((job) => job.data as PeopleChangeJob);
};

// looks at the people changes made after the given checkpoint, as a restarted server with that stored checkpoint
// would, and returns the workflow runs it queued
const lookForPeopleChanges = async (afterId: string | null, untilId?: string) => {
  await ctx
    .get(SystemMetadataRepository)
    .set(SystemMetadataKey.WorkflowPeopleChangeState, afterId ? { checkpoint: afterId } : {});
  const sut = ctx.sut as unknown as {
    peopleChangeCheckpoints?: string[];
    peopleChangesSeen: Map<string, string>;
    isPeopleChangeIdle: boolean;
  };
  sut.peopleChangeCheckpoints = undefined;
  sut.peopleChangesSeen = new Map();
  sut.isPeopleChangeIdle = false;

  return lookAgainForPeopleChanges(untilId);
};

const setupPersonTags = async (matching = 'any') => {
  const { user } = await ctx.newUser();
  const [{ asset: both }, { asset: one }, { asset: nobody }] = await Promise.all([
    ctx.newAsset({ ownerId: user.id }),
    ctx.newAsset({ ownerId: user.id }),
    ctx.newAsset({ ownerId: user.id }),
  ]);
  const laura = await newPersonIn(user.id, [both.id, one.id], 'Laura');
  const maria = await newPersonIn(user.id, [both.id], 'Maria');
  const { tag } = await ctx.newTag({ userId: user.id, value: 'Friends' });
  const trigger = WorkflowTrigger.AssetPeopleChanged;
  const workflow = await createWorkflow({
    ownerId: user.id,
    trigger,
    steps: [
      {
        method: 'immich-plugin-core#assetPersonTags',
        config: { people: [laura.id, maria.id], matching, tags: [tag.id] },
      },
    ],
  });
  const run = (assetId: string) => ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId, trigger });

  return { user, both, one, nobody, laura, maria, tag, workflow, run };
};

const setupPeopleTrigger = async () => {
  const { user } = await ctx.newUser();
  const [{ asset: asset1 }, { asset: asset2 }] = await Promise.all([
    ctx.newAsset({ ownerId: user.id }),
    ctx.newAsset({ ownerId: user.id }),
  ]);
  const workflow = await createWorkflow({
    ownerId: user.id,
    trigger: WorkflowTrigger.AssetPeopleChanged,
    steps: [],
  });
  // a workflow on another trigger is never queued
  await createWorkflow({ ownerId: user.id, trigger: WorkflowTrigger.AssetTagged, steps: [] });
  // from here on the people changes of the test are made
  const start = await newCheckpoint();
  // the runs of the workflow that a look at the changes after the checkpoint queued
  const runs = async (afterId: string) => {
    const jobs = await lookForPeopleChanges(afterId);
    return jobs.filter(({ workflowId }) => workflowId === workflow.id);
  };
  // the assets the workflow was queued for by a look at the changes after the checkpoint
  const queued = async (afterId: string) => {
    const jobs = await runs(afterId);
    return jobs.map(({ assetId }) => assetId).toSorted();
  };

  // a look that takes in what the test has set up so far, so that it is not news later
  const settle = () => lookForPeopleChanges(start);

  return { user, asset1, asset2, workflow, runs, queued, settle };
};

// the people of the asset as its workflows last heard about them
const getStoredPeople = async (assetId: string) => {
  const rows = await ctx.database
    .selectFrom('workflow_asset_person')
    .select(['personGroupId as id', 'name'])
    .where('assetId', '=', assetId)
    .orderBy('name')
    .execute();
  return rows;
};

const peopleChangeFilter = (config: Record<string, unknown> = {}) => ({
  method: 'immich-plugin-core#assetPeopleChangeFilter',
  config: { change: 'added', ...config } as WorkflowStepConfig,
});

const personTagsStep = (people: string[]) => ({
  method: 'immich-plugin-core#assetPersonTags',
  config: { people, matching: 'any', tags: [] },
});

// a workflow that favorites the asset when the people change filter with this configuration lets it through
const setupPeopleChangeFilter = async (
  config: Record<string, unknown> = {},
  trigger = WorkflowTrigger.AssetPeopleChanged,
) => {
  const { user } = await ctx.newUser();
  const { asset } = await ctx.newAsset({ ownerId: user.id });
  const workflow = await createWorkflow({
    ownerId: user.id,
    trigger,
    steps: [peopleChangeFilter(config), { method: 'immich-plugin-core#assetFavorite' }],
  });
  // whether the filter lets the asset through for a run that was started by this people change
  const passes = async (change: { peopleAdded?: unknown[]; peopleRemoved?: unknown[] }) => {
    await ctx.database.updateTable('asset').set({ isFavorite: false }).where('id', '=', asset.id).execute();
    await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId: asset.id, trigger, ...change } as never);
    return isFavorite(asset.id);
  };

  return { user, asset, workflow, passes };
};

// a workflow that tags an asset with the name of each person that was added to it, and a way to run what a look
// at the people changes queued for it, as the running server does
const setupNewPersonTags = async (asset: { isPrivate?: boolean } = {}) => {
  const { user } = await ctx.newUser();
  const { asset: target } = await ctx.newAsset({ ownerId: user.id, ...asset });
  const workflow = await createWorkflow({
    ownerId: user.id,
    trigger: WorkflowTrigger.AssetPeopleChanged,
    logging: true,
    steps: [
      peopleChangeFilter({ change: 'added' }),
      { method: 'immich-plugin-core#assetAddTags', config: { tags: [], tagName: 'New person found/{personAdded}' } },
    ],
  });
  const runQueued = async (afterId: string) => {
    const jobs = await lookForPeopleChanges(afterId);
    const own = jobs.filter(({ workflowId }) => workflowId === workflow.id);
    for (const job of own) {
      await ctx.sut.handleAssetTrigger(job);
    }
    return own.length;
  };
  const getResults = async () => {
    const logs = await ctx.get(WorkflowRepository).getLogs(workflow.id, { limit: 50 });
    return logs.map(({ result }) => result);
  };

  return { user, asset: target, runQueued, getResults };
};

const setupFilterGroup = async () => {
  const { user } = await ctx.newUser();
  const [{ asset: beach }, { asset: party }, { asset: partyClip }, { asset: other }] = await Promise.all([
    ctx.newAsset({ ownerId: user.id, originalFileName: 'beach_day.jpg' }),
    ctx.newAsset({ ownerId: user.id, originalFileName: 'party_night.jpg' }),
    ctx.newAsset({ ownerId: user.id, originalFileName: 'party_clip.mp4', type: AssetType.Video }),
    ctx.newAsset({ ownerId: user.id, originalFileName: 'receipt.jpg' }),
  ]);
  return { user, beach, party, partyClip, other };
};

describe('core plugin', () => {
  describe('validation', () => {
    it('should have a valid manifest.json', () => {
      const buffer = readFileSync('../packages/plugin-core/manifest.json');
      const result = PluginManifestDto.schema.safeParse(JSON.parse(buffer.toString()));
      if (!result.success) {
        const issues =
          'error' in result
            ? result.error.issues.map((issue) => `  - [${issue.path.join('.')}] ${issue.message}`).join('\n')
            : '';
        const message = `Invalid packages/plugin-core/manifest.json:\n${issues}`;
        expect(result.success, message).toBe(true);
      }

      expect(result.success).toBe(true);
    });
  });

  describe('assetArchive', () => {
    it('should archive an asset', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetArchive' }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({
        visibility: AssetVisibility.Archive,
      });
    });

    it('should unarchive an asset', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, visibility: AssetVisibility.Archive });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetArchive', config: { inverse: true } }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({
        visibility: AssetVisibility.Timeline,
      });
    });
  });

  describe('assetLock', () => {
    it('should lock an asset', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetLock' }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({
        visibility: AssetVisibility.Locked,
      });
    });

    it('should unlock an asset', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, visibility: AssetVisibility.Locked });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetLock', config: { inverse: true } }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({
        visibility: AssetVisibility.Timeline,
      });
    });
  });

  describe('assetFavorite', () => {
    it('should favorite an asset', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetFavorite' }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
    });

    it('should unfavorite an asset', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, isFavorite: true });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetFavorite', config: { inverse: true } }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: false });
    });
  });

  describe('assetAddToAlbums', () => {
    it('should create an album by name', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, isFavorite: true });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetAddToAlbums', config: { albumIds: [], albumName: 'Screenshots' } }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      const albums = await ctx.get(AlbumRepository).getAll(user.id);
      expect(albums).toHaveLength(1);

      const album = albums[0]!;
      expect(album.albumName).toEqual('Screenshots');

      const updated = await ctx.get(WorkflowRepository).get(workflow.id);
      expect(updated?.steps[0].config).toEqual({ albumIds: [album.id], albumName: 'Screenshots' });

      await expect(ctx.get(AlbumRepository).getAssetIds(album.id, [asset.id])).resolves.toContain(asset.id);
    });

    it('should not use the name when there is an albumId', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, isFavorite: true });
      const { album } = await ctx.newAlbum({ ownerId: user.id });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          { method: 'immich-plugin-core#assetAddToAlbums', config: { albumIds: [album.id], albumName: 'Screenshots' } },
        ],
      });

      const albums = await ctx.get(AlbumRepository).getAll(user.id);
      expect(albums).toHaveLength(1);
      expect(albums[0].albumName).toEqual(album.albumName);

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      await expect(ctx.get(AlbumRepository).getAssetIds(album.id, [asset.id])).resolves.toContain(asset.id);
    });

    it('should add an asset to an album', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, isFavorite: true });
      const { album } = await ctx.newAlbum({ ownerId: user.id });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetAddToAlbums', config: { albumIds: [album.id] } }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      await expect(ctx.get(AlbumRepository).getAssetIds(album.id, [asset.id])).resolves.toContain(asset.id);
    });

    it('should add an asset to multiple albums', async () => {
      const { user } = await ctx.newUser();
      const [{ asset }, { album: album1 }, { album: album2 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, isFavorite: true }),
        ctx.newAlbum({ ownerId: user.id }),
        ctx.newAlbum({ ownerId: user.id }),
      ]);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetAddToAlbums', config: { albumIds: [album1.id, album2.id] } }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();

      await expect(ctx.get(AlbumRepository).getAssetIds(album1.id, [asset.id])).resolves.toContain(asset.id);
      await expect(ctx.get(AlbumRepository).getAssetIds(album2.id, [asset.id])).resolves.toContain(asset.id);
    });

    it('should require album access', async () => {
      const { user: user1 } = await ctx.newUser();
      const { user: user2 } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user1.id, isFavorite: true });
      const { album } = await ctx.newAlbum({ ownerId: user2.id });

      const workflow = await createWorkflow({
        ownerId: user1.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetAddToAlbums', config: { albumIds: [album.id] } }],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeTruthy();

      await expect(ctx.get(AlbumRepository).getAssetIds(album.id, [asset.id])).resolves.not.toContain(asset.id);
    });
  });

  describe('placeholders in tag names', () => {
    it('should fill in the date and place of each asset and keep nothing in the step', async () => {
      const { ownerId, run, getResults, getStepConfig } = await setupNamedTags('Trips/{year}/{city}');
      const [{ asset: paris }, { asset: parisToo }, { asset: rome }, { asset: nowhere }] = await Promise.all([
        ctx.newAsset({ ownerId, localDateTime: new Date('2024-05-03T22:30:00Z') }),
        ctx.newAsset({ ownerId, localDateTime: new Date('2024-12-31T23:59:59Z') }),
        ctx.newAsset({ ownerId, localDateTime: new Date('2025-01-01T00:00:00Z') }),
        ctx.newAsset({ ownerId, localDateTime: new Date('2024-05-03T22:30:00Z') }),
      ]);
      await ctx.newExif({ assetId: paris.id, city: 'Paris' });
      await ctx.newExif({ assetId: parisToo.id, city: 'Paris' });
      await ctx.newExif({ assetId: rome.id, city: 'Rome' });
      await ctx.newExif({ assetId: nowhere.id, country: 'France' });

      for (const asset of [paris, parisToo, rome, nowhere]) {
        await expect(run(asset.id)).resolves.toBeUndefined();
      }

      await expect(getTagValues(paris.id)).resolves.toEqual(['Trips/2024/Paris']);
      await expect(getTagValues(parisToo.id)).resolves.toEqual(['Trips/2024/Paris']);
      await expect(getTagValues(rome.id)).resolves.toEqual(['Trips/2025/Rome']);
      // without a city there is no tag at all, not a tag that stops at the year
      await expect(getTagValues(nowhere.id)).resolves.toEqual([]);
      await expect(getAllTagValues(ownerId)).resolves.toEqual([
        'Trips',
        'Trips/2024',
        'Trips/2024/Paris',
        'Trips/2025',
        'Trips/2025/Rome',
      ]);
      await expect(getResults()).resolves.toEqual(['completed', 'completed', 'completed', 'completed']);
      await expect(getStepConfig()).resolves.toEqual({ tags: [], tagName: 'Trips/{year}/{city}' });
    });

    it('should know the month, day, type, camera, state and country', async () => {
      const { ownerId, run } = await setupNamedTags('{year}-{month}-{day} {type} {camera} {state} {country}');
      const [{ asset: phone }, { asset: camera }] = await Promise.all([
        ctx.newAsset({ ownerId, localDateTime: new Date('2024-02-09T08:00:00Z'), type: AssetType.Video }),
        ctx.newAsset({ ownerId, localDateTime: new Date('2023-11-20T08:00:00Z') }),
      ]);
      await ctx.newExif({ assetId: phone.id, make: 'Apple', model: 'iPhone 15', state: 'Texas', country: 'USA' });
      await ctx.newExif({
        assetId: camera.id,
        make: 'Canon',
        model: 'Canon EOS R5',
        state: 'Bavaria',
        country: 'Germany',
      });

      await run(phone.id);
      await run(camera.id);

      await expect(getTagValues(phone.id)).resolves.toEqual(['2024-02-09 Video Apple iPhone 15 Texas USA']);
      await expect(getTagValues(camera.id)).resolves.toEqual(['2023-11-20 Image Canon EOS R5 Bavaria Germany']);
    });

    it('should make one tag for each named person and none for people without a name', async () => {
      const { ownerId, run } = await setupNamedTags('People/{person}');
      const [{ asset: both }, { asset: unnamedOnly }, { asset: nobody }] = await Promise.all([
        ctx.newAsset({ ownerId }),
        ctx.newAsset({ ownerId }),
        ctx.newAsset({ ownerId }),
      ]);
      await newPersonIn(ownerId, [both.id], 'Laura');
      await newPersonIn(ownerId, [both.id], 'Maria');
      await newPersonIn(ownerId, [both.id, unnamedOnly.id], '');
      // a face that belongs to no person is not a person
      await ctx.newAssetFace({ assetId: nobody.id });

      await run(both.id);
      await run(unnamedOnly.id);
      await run(nobody.id);

      await expect(getTagValues(both.id)).resolves.toEqual(['People/Laura', 'People/Maria']);
      await expect(getTagValues(unnamedOnly.id)).resolves.toEqual([]);
      await expect(getTagValues(nobody.id)).resolves.toEqual([]);
      await expect(getAllTagValues(ownerId)).resolves.toEqual(['People', 'People/Laura', 'People/Maria']);
    });

    it('should combine a placeholder with several values with the other placeholders', async () => {
      const { ownerId, run } = await setupNamedTags('{year}/{person}');
      const { asset } = await ctx.newAsset({ ownerId, localDateTime: new Date('2022-07-04T12:00:00Z') });
      await newPersonIn(ownerId, [asset.id], 'Laura');
      await newPersonIn(ownerId, [asset.id], 'Maria');

      await run(asset.id);

      await expect(getTagValues(asset.id)).resolves.toEqual(['2022/Laura', '2022/Maria']);
    });

    it('should name the people that were added or removed by the change that started the run', async () => {
      const { ownerId, run, getResults } = await setupNamedTags('New person found/{personAdded}');
      const removed = await setupNamedTags('Left/{personRemoved}', { ownerId });
      const { asset } = await ctx.newAsset({ ownerId });
      const laura = await newPersonIn(ownerId, [asset.id], 'Laura');
      await newPersonIn(ownerId, [asset.id], 'Maria');
      const change = {
        peopleAdded: [
          { id: laura.id, name: 'Laura' },
          { id: newUuid(), name: '' },
        ],
        peopleRemoved: [{ id: newUuid(), name: 'Nola' }],
      };

      await run(asset.id, change);
      await removed.run(asset.id, change);

      // Maria was in the asset before, and the added person without a name gives no tag
      await expect(getTagValues(asset.id)).resolves.toEqual(['Left/Nola', 'New person found/Laura']);

      // a change that only took someone away names nobody as added
      const { asset: other } = await ctx.newAsset({ ownerId });
      await run(other.id, { peopleAdded: [], peopleRemoved: change.peopleRemoved });
      await expect(getTagValues(other.id)).resolves.toEqual([]);

      // a run that no people change started counts everyone in the asset as added, and nobody as removed
      await run(asset.id);
      await removed.run(asset.id);
      await expect(getTagValues(asset.id)).resolves.toEqual([
        'Left/Nola',
        'New person found/Laura',
        'New person found/Maria',
      ]);
      await expect(getResults()).resolves.toEqual(['completed', 'completed', 'completed']);
    });

    it('should not let a value open another level, and keep values short', async () => {
      const { ownerId, run } = await setupNamedTags(' People / {person} ');
      const { asset } = await ctx.newAsset({ ownerId });
      await newPersonIn(ownerId, [asset.id], '  AC/DC\tfan \n club ');
      await newPersonIn(ownerId, [asset.id], 'x'.repeat(150));

      await run(asset.id);

      await expect(getTagValues(asset.id)).resolves.toEqual(['People/AC-DC fan club', `People/${'x'.repeat(100)}`]);
      await expect(getAllTagValues(ownerId)).resolves.toEqual([
        'People',
        'People/AC-DC fan club',
        `People/${'x'.repeat(100)}`,
      ]);
    });

    it('should keep other text in braces next to a placeholder as it is', async () => {
      const { ownerId, run, getResults } = await setupNamedTags('Trips/{year}/{town} {Year}');
      const { asset } = await ctx.newAsset({ ownerId, localDateTime: new Date('2024-05-03T22:30:00Z') });
      await ctx.newExif({ assetId: asset.id, city: 'Paris' });

      await expect(run(asset.id)).resolves.toBeUndefined();

      await expect(getTagValues(asset.id)).resolves.toEqual(['Trips/2024/{town} {Year}']);
      await expect(getResults()).resolves.toEqual(['completed']);
    });

    it('should not make more than 20 tags in one run', async () => {
      const { ownerId, run, getResults } = await setupNamedTags('Crowd/{person}');
      const { asset } = await ctx.newAsset({ ownerId });
      for (let i = 0; i < 23; i++) {
        await newPersonIn(ownerId, [asset.id], `Person ${String(i).padStart(2, '0')}`);
      }

      await run(asset.id);

      await expect(getTagValues(asset.id)).resolves.toHaveLength(20);
      await expect(getResults()).resolves.toEqual(['completed']);
    });

    it('should add the picked tags as well and change nothing on an asset that has them all', async () => {
      const { user } = await ctx.newUser();
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Sorted' });
      const { run, getStepConfig } = await setupNamedTags('Year/{year}', { ownerId: user.id, tags: [tag.id] });
      const { asset } = await ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2021-03-04T05:06:07Z') });

      await run(asset.id);
      await expect(getTagValues(asset.id)).resolves.toEqual(['Sorted', 'Year/2021']);

      const before = await ctx.get(AssetRepository).getById(asset.id);
      await run(asset.id);

      await expect(getTagValues(asset.id)).resolves.toEqual(['Sorted', 'Year/2021']);
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({
        updatedAt: before!.updatedAt,
      });
      await expect(getStepConfig()).resolves.toEqual({ tags: [tag.id], tagName: 'Year/{year}' });
    });

    it.each(['Odd {name', 'a{b}', '{}', 'Set {1}/{ unknown }'])(
      'should leave the name %s as it was: it has braces but no placeholder',
      async (tagName) => {
        const { ownerId, run, getResults, getStepConfig } = await setupNamedTags(tagName);
        const { asset } = await ctx.newAsset({ ownerId });

        await run(asset.id);

        const tags = await ctx.get(TagRepository).getAll(ownerId);
        const tag = tags.find(({ value }) => value === tagName)!;
        await expect(getTagValues(asset.id)).resolves.toEqual([tagName]);
        // as before placeholders existed, the step keeps the tag it made
        await expect(getStepConfig()).resolves.toEqual({ tags: [tag.id], tagName });
        await expect(getResults()).resolves.toEqual(['completed']);
      },
    );
  });

  describe('placeholders in album names', () => {
    it('should use one album per value and make no album without a value', async () => {
      const { user } = await ctx.newUser();
      const { album: picked } = await ctx.newAlbum({ ownerId: user.id, albumName: 'Everything' });
      const [{ asset: paris }, { asset: parisToo }, { asset: rome }, { asset: nowhere }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2024-05-03T22:30:00Z') }),
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2024-06-01T10:00:00Z') }),
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2025-01-01T00:00:00Z') }),
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2024-05-03T22:30:00Z') }),
      ]);
      await ctx.newExif({ assetId: paris.id, city: 'Paris' });
      await ctx.newExif({ assetId: parisToo.id, city: 'Paris' });
      await ctx.newExif({ assetId: rome.id, city: 'Rome' });
      await ctx.newExif({ assetId: nowhere.id, country: 'France' });

      const trigger = WorkflowTrigger.AssetCreate;
      const byName = await createWorkflow({
        ownerId: user.id,
        trigger,
        logging: true,
        steps: [
          { method: 'immich-plugin-core#assetAddToAlbums', config: { albumIds: [], albumName: 'Trips {year} {city}' } },
        ],
      });
      for (const asset of [paris, parisToo, rome, nowhere]) {
        await expect(
          ctx.sut.handleAssetTrigger({ workflowId: byName.id, assetId: asset.id, trigger }),
        ).resolves.toBeUndefined();
      }

      await expect(getAlbumsOf(user.id)).resolves.toEqual({
        Everything: [],
        'Trips 2024 Paris': [paris.id, parisToo.id].toSorted(),
        'Trips 2025 Rome': [rome.id],
      });
      const updated = await ctx.get(WorkflowRepository).get(byName.id);
      expect(updated?.steps[0].config).toEqual({ albumIds: [], albumName: 'Trips {year} {city}' });

      // the picked albums are used as well, also for an asset the name gives no album for
      const withPicked = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [
          { method: 'immich-plugin-core#assetAddToAlbums', config: { albumIds: [picked.id], albumName: '{city}' } },
        ],
      });
      await ctx.sut.handleAssetTrigger({ workflowId: withPicked.id, assetId: rome.id, trigger });
      await ctx.sut.handleAssetTrigger({ workflowId: withPicked.id, assetId: nowhere.id, trigger });

      await expect(getAlbumsOf(user.id)).resolves.toEqual({
        Everything: [rome.id, nowhere.id].toSorted(),
        Rome: [rome.id],
        'Trips 2024 Paris': [paris.id, parisToo.id].toSorted(),
        'Trips 2025 Rome': [rome.id],
      });
    });
  });

  describe('assetLocationFilter', () => {
    it('should favorite an asset within a given radius', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newExif({ assetId: asset.id, latitude: 49.27335322114536, longitude: -123.10387144078764 });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetMetadataExtraction,
        steps: [
          {
            method: 'immich-plugin-core#assetLocationFilter',
            config: { coordinate: { latitude: 49.28882167994929, longitude: -123.1111530988137, radius: 2 } },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
    });

    it('should not favorite asset outside a given radius', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newExif({ assetId: asset.id, latitude: 49.26126605257035, longitude: -123.24895939078196 });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetMetadataExtraction,
        steps: [
          {
            method: 'immich-plugin-core#assetLocationFilter',
            config: { coordinate: { latitude: 49.28882167994929, longitude: -123.1111530988137, radius: 10 } },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetMetadataExtraction,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: false });
    });

    it('should favorite asset by location name', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newExif({ assetId: asset.id, city: 'Vancouver' });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetMetadataExtraction,
        steps: [
          {
            method: 'immich-plugin-core#assetLocationFilter',
            config: { region: { city: 'Vancouver' } },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetMetadataExtraction,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
    });
  });

  describe('assetFileFilter', () => {
    it('should match assets case-insensitively', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: asset1 }, { asset: asset2 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalFileName: 'exampleFile.png' }),
        ctx.newAsset({ ownerId: user.id, originalFileName: 'anotherfile.jpg' }),
      ]);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetFileFilter',
            config: { matchType: 'contains', pattern: 'File' },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset1.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset2.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset1.id)).resolves.toMatchObject({ isFavorite: true });
      await expect(ctx.get(AssetRepository).getById(asset2.id)).resolves.toMatchObject({ isFavorite: true });
    });

    it('should match assets by regex', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: asset1 }, { asset: asset2 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalFileName: 'exampleFile.png' }),
        ctx.newAsset({ ownerId: user.id, originalFileName: 'anotherfile.jpg' }),
      ]);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetFileFilter',
            config: { matchType: 'regex', pattern: '.+png' },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset1.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset2.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset1.id)).resolves.toMatchObject({ isFavorite: true });
      await expect(ctx.get(AssetRepository).getById(asset2.id)).resolves.toMatchObject({ isFavorite: false });
    });

    it('should filter assets by path if specified', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: asset1 }, { asset: asset2 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalPath: '/library/folder/file1.png' }),
        ctx.newAsset({ ownerId: user.id, originalPath: '/library/file2.png' }),
      ]);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetFileFilter',
            config: { matchType: 'contains', pattern: 'folder', usePath: true },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset1.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset2.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset1.id)).resolves.toMatchObject({ isFavorite: true });
      await expect(ctx.get(AssetRepository).getById(asset2.id)).resolves.toMatchObject({ isFavorite: false });
    });
  });

  describe('assetTypeFilter', () => {
    it('should favorite asset if it is a video', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetTypeFilter',
            config: { allowedTypes: ['VIDEO'] },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
    });
  });

  describe('assetExifFilter', () => {
    describe('missing', () => {
      it('should favorite asset if it has no orientation', async () => {
        const { user } = await ctx.newUser();
        const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
        await ctx.newExif({ assetId: asset.id, orientation: null });

        const workflow = await createWorkflow({
          ownerId: user.id,
          trigger: WorkflowTrigger.AssetMetadataExtraction,
          steps: [
            {
              method: 'immich-plugin-core#assetExifFilter',
              config: { property: 'orientation', matchType: 'missing' },
            },
            {
              method: 'immich-plugin-core#assetFavorite',
            },
          ],
        });

        await expect(
          ctx.sut.handleAssetTrigger({
            workflowId: workflow.id,
            assetId: asset.id,
            trigger: WorkflowTrigger.AssetCreate,
          }),
        ).resolves.toBeUndefined();
        await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
      });

      it('should not favorite asset if it has orientation', async () => {
        const { user } = await ctx.newUser();
        const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
        await ctx.newExif({ assetId: asset.id, orientation: '2' });

        const workflow = await createWorkflow({
          ownerId: user.id,
          trigger: WorkflowTrigger.AssetMetadataExtraction,
          steps: [
            {
              method: 'immich-plugin-core#assetExifFilter',
              config: { property: 'orientation', matchType: 'missing' },
            },
            {
              method: 'immich-plugin-core#assetFavorite',
            },
          ],
        });

        await expect(
          ctx.sut.handleAssetTrigger({
            workflowId: workflow.id,
            assetId: asset.id,
            trigger: WorkflowTrigger.AssetCreate,
          }),
        ).resolves.toBeUndefined();
        await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: false });
      });
    });

    describe('present', () => {
      it('should favorite asset if it has orientation', async () => {
        const { user } = await ctx.newUser();
        const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
        await ctx.newExif({ assetId: asset.id, orientation: '2' });

        const workflow = await createWorkflow({
          ownerId: user.id,
          trigger: WorkflowTrigger.AssetMetadataExtraction,
          steps: [
            {
              method: 'immich-plugin-core#assetExifFilter',
              config: { property: 'orientation', matchType: 'present' },
            },
            {
              method: 'immich-plugin-core#assetFavorite',
            },
          ],
        });

        await expect(
          ctx.sut.handleAssetTrigger({
            workflowId: workflow.id,
            assetId: asset.id,
            trigger: WorkflowTrigger.AssetCreate,
          }),
        ).resolves.toBeUndefined();
        await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
      });

      it('should not favorite asset if it has no orientation', async () => {
        const { user } = await ctx.newUser();
        const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video });
        await ctx.newExif({ assetId: asset.id, orientation: null });

        const workflow = await createWorkflow({
          ownerId: user.id,
          trigger: WorkflowTrigger.AssetMetadataExtraction,
          steps: [
            {
              method: 'immich-plugin-core#assetExifFilter',
              config: { property: 'orientation', matchType: 'present' },
            },
            {
              method: 'immich-plugin-core#assetFavorite',
            },
          ],
        });

        await expect(
          ctx.sut.handleAssetTrigger({
            workflowId: workflow.id,
            assetId: asset.id,
            trigger: WorkflowTrigger.AssetCreate,
          }),
        ).resolves.toBeUndefined();
        await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: false });
      });
    });
  });

  describe('assetDateFilter', () => {
    it('should favorite assets created during the first 7 days of a specific year and month', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: asset1 }, { asset: asset2 }, { asset: asset3 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2000-04-01') }),
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2000-04-07T23:59:59Z') }),
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2000-04-08T00:00:00Z') }),
      ]);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetDateFilter',
            config: {
              startDate: { day: 1, month: 4, year: 2000 },
              endDate: { day: 7, month: 4, year: 2000 },
              recurring: false,
            },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await ctx.sut.handleAssetTrigger({
        workflowId: workflow.id,
        assetId: asset1.id,
        trigger: WorkflowTrigger.AssetCreate,
      });
      await expect(ctx.get(AssetRepository).getById(asset1.id)).resolves.toMatchObject({ isFavorite: true });

      await ctx.sut.handleAssetTrigger({
        workflowId: workflow.id,
        assetId: asset2.id,
        trigger: WorkflowTrigger.AssetCreate,
      });
      await expect(ctx.get(AssetRepository).getById(asset2.id)).resolves.toMatchObject({ isFavorite: true });

      await ctx.sut.handleAssetTrigger({
        workflowId: workflow.id,
        assetId: asset3.id,
        trigger: WorkflowTrigger.AssetCreate,
      });
      await expect(ctx.get(AssetRepository).getById(asset3.id)).resolves.toMatchObject({ isFavorite: false });
    });

    it('should match recurring dates regardless of the year', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: asset1 }, { asset: asset2 }, { asset: asset3 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2026-03-01') }),
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('1998-12-21') }),
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2000-04-08T00:00:00Z') }),
      ]);
      await ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2010-06-15') });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetDateFilter',
            config: {
              startDate: { day: 12, month: 12, year: 2000 },
              endDate: { day: 30, month: 3, year: 2001 },
              recurring: true,
            },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await ctx.sut.handleAssetTrigger({
        workflowId: workflow.id,
        assetId: asset1.id,
        trigger: WorkflowTrigger.AssetCreate,
      });
      await expect(ctx.get(AssetRepository).getById(asset1.id)).resolves.toMatchObject({ isFavorite: true });

      await ctx.sut.handleAssetTrigger({
        workflowId: workflow.id,
        assetId: asset2.id,
        trigger: WorkflowTrigger.AssetCreate,
      });
      await expect(ctx.get(AssetRepository).getById(asset2.id)).resolves.toMatchObject({ isFavorite: true });

      await ctx.sut.handleAssetTrigger({
        workflowId: workflow.id,
        assetId: asset3.id,
        trigger: WorkflowTrigger.AssetCreate,
      });
      await expect(ctx.get(AssetRepository).getById(asset3.id)).resolves.toMatchObject({ isFavorite: false });
    });
  });

  describe('assetOcrFilter', () => {
    it('should match assets case-insensitively', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: asset1 }, { asset: asset2 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await ctx.newAssetOcr([{ assetId: asset1.id, text: 'test', textScore: 0.9 }]);
      await ctx.newAssetOcr([{ assetId: asset2.id, text: 'bogus', textScore: 0.9 }]);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetOcrExtraction,
        steps: [
          {
            method: 'immich-plugin-core#assetOcrFilter',
            config: { matchType: 'contains', matchScope: 'box', pattern: 'Test', minScore: 0 },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset1.id,
          trigger: WorkflowTrigger.AssetOcrExtraction,
        }),
      ).resolves.toBeUndefined();
      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset2.id,
          trigger: WorkflowTrigger.AssetOcrExtraction,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset1.id)).resolves.toMatchObject({ isFavorite: true });
      await expect(ctx.get(AssetRepository).getById(asset2.id)).resolves.toMatchObject({ isFavorite: false });
    });

    it('should match assets by regex in full text', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: asset1 }, { asset: asset2 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await ctx.newAssetOcr([
        { assetId: asset1.id, text: 'Test', textScore: 0.9 },
        { assetId: asset1.id, text: 'Match', textScore: 0.5 },
      ]);
      await ctx.newAssetOcr([{ assetId: asset2.id, text: 'Test', textScore: 0.9 }]);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetOcrFilter',
            config: { matchType: 'regex', matchScope: 'full', pattern: 'Test.+Match', minScore: 0 },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset1.id,
          trigger: WorkflowTrigger.AssetOcrExtraction,
        }),
      ).resolves.toBeUndefined();
      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset2.id,
          trigger: WorkflowTrigger.AssetOcrExtraction,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset1.id)).resolves.toMatchObject({ isFavorite: true });
      await expect(ctx.get(AssetRepository).getById(asset2.id)).resolves.toMatchObject({ isFavorite: false });
    });

    it('should filter assets with low score', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: asset1 }, { asset: asset2 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await ctx.newAssetOcr([{ assetId: asset1.id, text: 'test', textScore: 0.9 }]);
      await ctx.newAssetOcr([{ assetId: asset2.id, text: 'test', textScore: 0.5 }]);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetOcrExtraction,
        steps: [
          {
            method: 'immich-plugin-core#assetOcrFilter',
            config: { matchType: 'contains', matchScope: 'box', pattern: 'test', minScore: 0.8 },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset1.id,
          trigger: WorkflowTrigger.AssetOcrExtraction,
        }),
      ).resolves.toBeUndefined();
      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset2.id,
          trigger: WorkflowTrigger.AssetOcrExtraction,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset1.id)).resolves.toMatchObject({ isFavorite: true });
      await expect(ctx.get(AssetRepository).getById(asset2.id)).resolves.toMatchObject({ isFavorite: false });
    });
  });

  describe('assetTagFilter', () => {
    it('should favorite asset if it matches any tag', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'foo' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetTagFilter',
            config: { matching: 'any', tags: [tag.id, newUuid()] },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
    });

    it('should favorite asset if it matches a parent tag', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'parent/child' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetTagFilter',
            config: { matching: 'all', tagValues: ['parent'] },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
    });

    it('should not favorite asset if it has no tags with any filter', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'foo' });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetTagFilter',
            config: { matching: 'any', tags: [tag.id, newUuid()] },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: false });
    });

    it('should favorite asset if it matches all tags', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'foo' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetTagFilter',
            config: { matching: 'all', tags: [tag.id] },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
    });

    it('should not favorite asset if it has no tags with all filter', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'foo' });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetTagFilter',
            config: { matching: 'all', tags: [tag.id, newUuid()] },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: false });
    });

    it('should favorite asset if it has none of the tags', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'foo' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#assetTagFilter',
            config: { matching: 'none', tags: [newUuid()] },
          },
          {
            method: 'immich-plugin-core#assetFavorite',
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: true });
    });
  });

  describe('assetFileFilter inverse', () => {
    it('should keep assets that do not match', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: screenshot }, { asset: video }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalFileName: 'Screenshot_20250101-000000.png' }),
        ctx.newAsset({ ownerId: user.id, originalFileName: 'someuser_2025-01-01-00-00-00_1735689600000.mp4' }),
      ]);
      const config = { pattern: '^(Screenshot|screen-)', matchType: 'regex', inverse: true };

      await expect(passesFilter(screenshot.id, user.id, 'assetFileFilter', config)).resolves.toBe(false);
      await expect(passesFilter(video.id, user.id, 'assetFileFilter', config)).resolves.toBe(true);
    });

    it('should not lowercase escapes of a case-insensitive regex', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: digits }, { asset: letters }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalFileName: '1234.jpg' }),
        ctx.newAsset({ ownerId: user.id, originalFileName: 'abcd.jpg' }),
      ]);
      // \D would turn into \d when lowercased
      const config = { pattern: String.raw`^\D+\.JPG$`, matchType: 'regex', caseSensitive: false };

      await expect(passesFilter(digits.id, user.id, 'assetFileFilter', config)).resolves.toBe(false);
      await expect(passesFilter(letters.id, user.id, 'assetFileFilter', config)).resolves.toBe(true);
    });
  });

  describe('assetExifFilter inverse', () => {
    it('should invert a missing camera make', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: camera }, { asset: download }, { asset: noExif }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await ctx.newExif({ assetId: camera.id, make: 'Google', model: 'Pixel' });
      await ctx.newExif({ assetId: download.id, make: null, exifImageWidth: 576 });

      const config = { property: 'make', matchType: 'missing' };
      await expect(passesFilter(camera.id, user.id, 'assetExifFilter', config)).resolves.toBe(false);
      await expect(passesFilter(download.id, user.id, 'assetExifFilter', config)).resolves.toBe(true);
      await expect(passesFilter(noExif.id, user.id, 'assetExifFilter', config)).resolves.toBe(true);

      const inverse = { ...config, inverse: true };
      await expect(passesFilter(camera.id, user.id, 'assetExifFilter', inverse)).resolves.toBe(true);
      await expect(passesFilter(download.id, user.id, 'assetExifFilter', inverse)).resolves.toBe(false);
    });

    it('should match numbers by regex and invert the result', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: narrow }, { asset: wide }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await ctx.newExif({ assetId: narrow.id, exifImageWidth: 576 });
      await ctx.newExif({ assetId: wide.id, exifImageWidth: 1920 });

      const config = { property: 'exifImageWidth', pattern: '^(540|576)$', matchType: 'regex' };
      await expect(passesFilter(narrow.id, user.id, 'assetExifFilter', config)).resolves.toBe(true);
      await expect(passesFilter(wide.id, user.id, 'assetExifFilter', config)).resolves.toBe(false);
      await expect(passesFilter(wide.id, user.id, 'assetExifFilter', { ...config, inverse: true })).resolves.toBe(true);
    });
  });

  describe('assetOcrFilter area, inverse and missing', () => {
    it('should match the recognized text', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: watermark }, { asset: other }, { asset: noText }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await addOcr(watermark.id, [{ text: 'TikTok' }, { text: '@someuser' }]);
      await addOcr(other.id, [{ text: 'Happy birthday' }]);

      const config = { pattern: String.raw`\btik\s?tok\b`, matchType: 'regex' };
      await expect(passesFilter(watermark.id, user.id, 'assetOcrFilter', config)).resolves.toBe(true);
      await expect(passesFilter(other.id, user.id, 'assetOcrFilter', config)).resolves.toBe(false);
      await expect(passesFilter(noText.id, user.id, 'assetOcrFilter', config)).resolves.toBe(false);
      await expect(passesFilter(noText.id, user.id, 'assetOcrFilter', { ...config, inverse: true })).resolves.toBe(
        true,
      );
      await expect(
        passesFilter(other.id, user.id, 'assetOcrFilter', { pattern: 'happy birthday', matchType: 'exact' }),
      ).resolves.toBe(true);
      await expect(passesFilter(noText.id, user.id, 'assetOcrFilter', { matchType: 'missing' })).resolves.toBe(true);
      await expect(passesFilter(other.id, user.id, 'assetOcrFilter', { matchType: 'missing' })).resolves.toBe(false);
      await expect(passesFilter(other.id, user.id, 'assetOcrFilter', { matchType: 'present' })).resolves.toBe(true);
    });

    it('should only use text in the given area', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: statusBar }, { asset: lowerClock }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await addOcr(statusBar.id, [
        { text: '9:41', y: 0.01 },
        { text: 'Messages', y: 0.3 },
      ]);
      await addOcr(lowerClock.id, [{ text: 'Meet at 9:41', y: 0.6 }]);

      const config = { pattern: String.raw`(^|\D)([01]?\d|2[0-3]):[0-5]\d(\D|$)`, matchType: 'regex', maxY: 0.045 };
      await expect(passesFilter(statusBar.id, user.id, 'assetOcrFilter', config)).resolves.toBe(true);
      await expect(passesFilter(lowerClock.id, user.id, 'assetOcrFilter', config)).resolves.toBe(false);
      await expect(passesFilter(lowerClock.id, user.id, 'assetOcrFilter', { ...config, maxY: 1 })).resolves.toBe(true);
    });

    it('should ignore hidden text', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await addOcr(asset.id, [{ text: 'TikTok' }]);
      await ctx.database.updateTable('asset_ocr').set({ isVisible: false }).where('assetId', '=', asset.id).execute();

      await expect(passesFilter(asset.id, user.id, 'assetOcrFilter', { pattern: 'tiktok' })).resolves.toBe(false);
    });
  });

  describe('assetDimensionFilter', () => {
    it('should match an aspect ratio with a tolerance', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: portrait }, { asset: almost }, { asset: landscape }, { asset: unknown }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, width: 1080, height: 1440 }),
        ctx.newAsset({ ownerId: user.id, width: 1080, height: 1436 }),
        ctx.newAsset({ ownerId: user.id, width: 1440, height: 1080 }),
        ctx.newAsset({ ownerId: user.id, width: null, height: null }),
      ]);

      const config = { aspectRatio: '3:4', tolerance: 1.5 };
      await expect(passesFilter(portrait.id, user.id, 'assetDimensionFilter', config)).resolves.toBe(true);
      await expect(passesFilter(almost.id, user.id, 'assetDimensionFilter', config)).resolves.toBe(true);
      await expect(passesFilter(landscape.id, user.id, 'assetDimensionFilter', config)).resolves.toBe(false);
      await expect(passesFilter(unknown.id, user.id, 'assetDimensionFilter', config)).resolves.toBe(false);
      await expect(
        passesFilter(landscape.id, user.id, 'assetDimensionFilter', { orientation: 'landscape' }),
      ).resolves.toBe(true);
      await expect(
        passesFilter(portrait.id, user.id, 'assetDimensionFilter', { orientation: 'landscape', inverse: true }),
      ).resolves.toBe(true);
    });

    it('should fall back to the exif dimensions', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, width: null, height: null });
      await ctx.newExif({ assetId: asset.id, exifImageWidth: 1200, exifImageHeight: 1600 });

      await expect(passesFilter(asset.id, user.id, 'assetDimensionFilter', { aspectRatio: '3:4' })).resolves.toBe(true);
    });
  });

  describe('inverse on the other filters', () => {
    it('should let through every type except the chosen ones', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: image }, { asset: video }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id, type: AssetType.Video }),
      ]);
      const passes = (assetId: string, config: WorkflowStepConfig) =>
        passesFilter(assetId, user.id, 'assetTypeFilter', { allowedTypes: ['VIDEO'], ...config });

      await expect(passes(image.id, { inverse: true })).resolves.toBe(true);
      await expect(passes(video.id, { inverse: true })).resolves.toBe(false);
      // a step saved before the option existed, or with it switched off, works as it did
      await expect(passes(image.id, {})).resolves.toBe(false);
      await expect(passes(video.id, {})).resolves.toBe(true);
      await expect(passes(image.id, { inverse: false })).resolves.toBe(false);
      await expect(passes(video.id, { inverse: false })).resolves.toBe(true);
    });

    it('should let through assets that are not tagged', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: tagged }, { asset: child }, { asset: untagged }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Sorted' });
      const { tag: childTag } = await ctx.newTag({ userId: user.id, value: 'Sorted/Done', parentId: tag.id });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [tagged.id] });
      await ctx.newTagAsset({ tagIds: [childTag.id], assetIds: [child.id] });
      const byId = { matching: 'any', tags: [tag.id], inverse: true };
      const byValue = { matching: 'any', tagValues: ['Sorted'], inverse: true };

      await expect(passesFilter(untagged.id, user.id, 'assetTagFilter', byId)).resolves.toBe(true);
      await expect(passesFilter(tagged.id, user.id, 'assetTagFilter', byId)).resolves.toBe(false);
      await expect(passesFilter(untagged.id, user.id, 'assetTagFilter', byValue)).resolves.toBe(true);
      await expect(passesFilter(child.id, user.id, 'assetTagFilter', byValue)).resolves.toBe(false);
      await expect(
        passesFilter(tagged.id, user.id, 'assetTagFilter', { matching: 'any', tags: [tag.id] }),
      ).resolves.toBe(true);
    });

    it('should let through assets taken somewhere else or without a location', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: home }, { asset: away }, { asset: unknown }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await ctx.newExif({ assetId: home.id, city: 'Vancouver', latitude: 49.2733, longitude: -123.1038 });
      await ctx.newExif({ assetId: away.id, city: 'Paris', latitude: 48.8566, longitude: 2.3522 });
      const region = { region: { city: 'Vancouver' }, inverse: true };
      const coordinate = { coordinate: { latitude: 49.2888, longitude: -123.1111, radius: 5 }, inverse: true };

      await expect(passesFilter(home.id, user.id, 'assetLocationFilter', region)).resolves.toBe(false);
      await expect(passesFilter(away.id, user.id, 'assetLocationFilter', region)).resolves.toBe(true);
      await expect(passesFilter(unknown.id, user.id, 'assetLocationFilter', region)).resolves.toBe(true);
      await expect(passesFilter(home.id, user.id, 'assetLocationFilter', coordinate)).resolves.toBe(false);
      await expect(passesFilter(away.id, user.id, 'assetLocationFilter', coordinate)).resolves.toBe(true);
      await expect(passesFilter(unknown.id, user.id, 'assetLocationFilter', coordinate)).resolves.toBe(true);
    });

    it('should let through assets outside the dates', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: inside }, { asset: outside }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2000-04-03T12:00:00Z') }),
        ctx.newAsset({ ownerId: user.id, localDateTime: new Date('2000-04-08T00:00:00Z') }),
      ]);
      const config = {
        startDate: { day: 1, month: 4, year: 2000 },
        endDate: { day: 7, month: 4, year: 2000 },
        recurring: false,
      };

      await expect(passesFilter(inside.id, user.id, 'assetDateFilter', { ...config, inverse: true })).resolves.toBe(
        false,
      );
      await expect(passesFilter(outside.id, user.id, 'assetDateFilter', { ...config, inverse: true })).resolves.toBe(
        true,
      );
      await expect(passesFilter(inside.id, user.id, 'assetDateFilter', config)).resolves.toBe(true);
    });

    it('should let through assets that do not have all of the people', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: both }, { asset: one }, { asset: nobody }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      const laura = await newPersonIn(user.id, [both.id, one.id], 'Laura');
      const maria = await newPersonIn(user.id, [both.id], 'Maria');
      const config = { people: [laura.id, maria.id], matching: 'all', inverse: true };

      await expect(passesFilter(both.id, user.id, 'assetPersonFilter', config)).resolves.toBe(false);
      await expect(passesFilter(one.id, user.id, 'assetPersonFilter', config)).resolves.toBe(true);
      await expect(passesFilter(nobody.id, user.id, 'assetPersonFilter', config)).resolves.toBe(true);
    });

    it('should let through what a group would stop, also for a group inside a group and in a preview', async () => {
      const { user, beach, party, partyClip, other } = await setupFilterGroup();
      const notAll = { mode: 'all', filters: [fileFilter('^party_'), typeFilter(['VIDEO'])], inverse: true };

      await expect(passesFilter(partyClip.id, user.id, 'assetFilterGroup', notAll)).resolves.toBe(false);
      await expect(passesFilter(party.id, user.id, 'assetFilterGroup', notAll)).resolves.toBe(true);
      await expect(passesFilter(other.id, user.id, 'assetFilterGroup', notAll)).resolves.toBe(true);

      // images that are not from the beach: a filter with the option and a group with the option, inside a group
      const nested: WorkflowStepConfig = {
        mode: 'all',
        filters: [
          { method: 'immich-plugin-core#assetTypeFilter', config: { allowedTypes: ['VIDEO'], inverse: true } },
          {
            method: 'immich-plugin-core#assetFilterGroup',
            config: { mode: 'any', filters: [fileFilter('^beach_')], inverse: true },
          },
        ],
      };
      await expect(passesFilter(party.id, user.id, 'assetFilterGroup', nested)).resolves.toBe(true);
      await expect(passesFilter(beach.id, user.id, 'assetFilterGroup', nested)).resolves.toBe(false);
      await expect(passesFilter(partyClip.id, user.id, 'assetFilterGroup', nested)).resolves.toBe(false);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          { method: 'immich-plugin-core#assetTypeFilter', config: { allowedTypes: ['VIDEO'], inverse: true } },
          { method: 'immich-plugin-core#assetFavorite' },
        ],
      });
      const preview = await ctx.sut.preview(workflow.id, { limit: 10 });
      expect(preview).toMatchObject({ total: 4, scanned: 4, matched: 3, complete: true });
      expect(preview.assetIds).not.toContain(partyClip.id);
    });
  });

  describe('assetFilterGroup', () => {
    it('should let an asset through when any filter matches', async () => {
      const { user, beach, party, other } = await setupFilterGroup();
      const config = { mode: 'any', filters: [fileFilter('^beach_'), fileFilter('^party_')] };

      await expect(passesFilter(beach.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
      await expect(passesFilter(party.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
      await expect(passesFilter(other.id, user.id, 'assetFilterGroup', config)).resolves.toBe(false);
    });

    it('should use any when the mode is missing', async () => {
      const { user, beach, other } = await setupFilterGroup();
      const config = { filters: [fileFilter('^receipt'), fileFilter('^beach_')] };

      await expect(passesFilter(beach.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
      await expect(passesFilter(other.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
    });

    it('should require every filter to match with all', async () => {
      const { user, party, partyClip } = await setupFilterGroup();
      const config = { mode: 'all', filters: [fileFilter('^party_'), typeFilter(['VIDEO'])] };

      await expect(passesFilter(partyClip.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
      await expect(passesFilter(party.id, user.id, 'assetFilterGroup', config)).resolves.toBe(false);
    });

    it('should let an asset through when no filter matches with none', async () => {
      const { user, beach, party, other } = await setupFilterGroup();
      const config = { mode: 'none', filters: [fileFilter('^beach_'), fileFilter('^party_')] };

      await expect(passesFilter(other.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
      await expect(passesFilter(beach.id, user.id, 'assetFilterGroup', config)).resolves.toBe(false);
      await expect(passesFilter(party.id, user.id, 'assetFilterGroup', config)).resolves.toBe(false);
    });

    it('should evaluate nested groups', async () => {
      const { user, beach, party, partyClip, other } = await setupFilterGroup();
      // beach photos, or party videos
      const config = {
        mode: 'any',
        filters: [fileFilter('^beach_'), filterGroup('all', [fileFilter('^party_'), typeFilter(['VIDEO'])])],
      };

      await expect(passesFilter(beach.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
      await expect(passesFilter(partyClip.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
      await expect(passesFilter(party.id, user.id, 'assetFilterGroup', config)).resolves.toBe(false);
      await expect(passesFilter(other.id, user.id, 'assetFilterGroup', config)).resolves.toBe(false);
    });

    it.each(['any', 'all', 'none'])('should let every asset through when the group is empty (%s)', async (mode) => {
      const { user, other } = await setupFilterGroup();

      await expect(passesFilter(other.id, user.id, 'assetFilterGroup', { mode, filters: [] })).resolves.toBe(true);
      await expect(passesFilter(other.id, user.id, 'assetFilterGroup', { mode })).resolves.toBe(true);
    });

    it('should honor inverse on a filter inside a group', async () => {
      const { user, party, partyClip, other } = await setupFilterGroup();
      // party assets that are not videos
      const config = {
        mode: 'all',
        filters: [fileFilter('^party_'), fileFilter(String.raw`\.mp4$`, { inverse: true })],
      };

      await expect(passesFilter(party.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
      await expect(passesFilter(partyClip.id, user.id, 'assetFilterGroup', config)).resolves.toBe(false);
      await expect(passesFilter(other.id, user.id, 'assetFilterGroup', config)).resolves.toBe(false);
    });

    it('should check exif values inside a group like in a step', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: camera }, { asset: download }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await ctx.newExif({ assetId: camera.id, make: 'Canon' });
      const config = {
        mode: 'all',
        filters: [{ method: 'immich-plugin-core#assetExifFilter', config: { property: 'make', matchType: 'missing' } }],
      };

      await expect(passesFilter(download.id, user.id, 'assetFilterGroup', config)).resolves.toBe(true);
      await expect(passesFilter(camera.id, user.id, 'assetFilterGroup', config)).resolves.toBe(false);
    });

    it('should fail the run when the group holds something that is not a filter', async () => {
      const { user, beach } = await setupFilterGroup();
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        logging: true,
        steps: [
          filterGroup('any', [{ method: 'immich-plugin-core#assetFavorite', config: {} }]),
          { method: 'immich-plugin-core#assetFavorite' },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: beach.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBe('failed');
      await expect(isFavorite(beach.id)).resolves.toBe(false);
      const logs = await ctx.get(WorkflowRepository).getLogs(workflow.id, { limit: 10 });
      expect(logs.map(({ result }) => result)).toEqual(['error']);
    });

    it('should preview and run a workflow that starts with a group', async () => {
      const { user, beach, partyClip, party, other } = await setupFilterGroup();
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetMetadataExtraction,
        enabled: false,
        steps: [
          filterGroup('any', [
            fileFilter('^beach_'),
            filterGroup('all', [fileFilter('^party_'), typeFilter(['VIDEO'])]),
          ]),
          { method: 'immich-plugin-core#assetFavorite' },
        ],
      });

      const preview = await ctx.sut.preview(workflow.id, { limit: 12 });
      expect(preview).toMatchObject({ total: 4, scanned: 4, matched: 2, complete: true, filters: 1 });
      expect(preview.assetIds.toSorted()).toEqual([beach.id, partyClip.id].toSorted());
      await expect(isFavorite(beach.id)).resolves.toBe(false);

      const queueAll = ctx.getMock(JobRepository).queueAll;
      queueAll.mockClear();
      const runId = '6c1d2f4a-8b3e-4d5f-9a7b-1c2d3e4f5a6b';
      await expect(ctx.sut.handleWorkflowRun({ workflowId: workflow.id, runId })).resolves.toBe('success');
      const jobs = queueAll.mock.calls.flatMap(([items]) => items);
      expect(jobs.map((job) => (job.data as { assetId: string }).assetId).toSorted()).toEqual(
        [beach.id, partyClip.id].toSorted(),
      );
      for (const job of jobs) {
        await ctx.sut.handleAssetTrigger(job.data as any);
      }

      await expect(isFavorite(beach.id)).resolves.toBe(true);
      await expect(isFavorite(partyClip.id)).resolves.toBe(true);
      await expect(isFavorite(party.id)).resolves.toBe(false);
      await expect(isFavorite(other.id)).resolves.toBe(false);
    });
  });

  describe('assetAddTags', () => {
    it('should create a tag by name and keep using it', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: asset1 }, { asset: asset2 }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetAddTags', config: { tags: [], tagName: 'Downloads/TikTok' } }],
      });

      const trigger = WorkflowTrigger.AssetCreate;
      await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId: asset1.id, trigger });
      await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId: asset2.id, trigger });

      const tags = await ctx.get(TagRepository).getAll(user.id);
      const tag = tags.find(({ value }) => value === 'Downloads/TikTok');
      expect(tag).toBeDefined();
      expect(tags.filter(({ value }) => value === 'Downloads/TikTok')).toHaveLength(1);

      const updated = await ctx.get(WorkflowRepository).get(workflow.id);
      expect(updated?.steps[0].config).toEqual({ tags: [tag!.id], tagName: 'Downloads/TikTok' });

      const tagged = await ctx.database
        .selectFrom('tag_asset')
        .select('assetId')
        .where('tagId', '=', tag!.id)
        .execute();
      expect(tagged.map(({ assetId }) => assetId).toSorted()).toEqual([asset1.id, asset2.id].toSorted());
    });

    it('should tag a private video that got a person', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, type: AssetType.Video, isPrivate: true });
      const trigger = WorkflowTrigger.AssetPeopleChanged;
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        logging: true,
        steps: [
          typeFilter(['VIDEO']),
          { method: 'immich-plugin-core#assetAddTags', config: { tags: [], tagName: 'New person found' } },
        ],
      });

      const afterId = await newCheckpoint();
      await newPersonIn(user.id, [asset.id]);
      const jobs = await lookForPeopleChanges(afterId);
      const job = jobs.find(({ workflowId }) => workflowId === workflow.id);
      expect(job).toBeDefined();
      await ctx.sut.handleAssetTrigger(job!);

      const tags = await ctx.get(TagRepository).getAll(user.id);
      expect(tags.map(({ value }) => value)).toEqual(['New person found']);
      await expect(getTagIds(asset.id)).resolves.toEqual([tags[0].id]);
      const logs = await ctx.get(WorkflowRepository).getLogs(workflow.id, { limit: 10 });
      expect(logs.map(({ result }) => result)).toEqual(['completed']);
    });

    it('should tag an asset in the locked folder', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, visibility: AssetVisibility.Locked });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Locked away' });
      const trigger = WorkflowTrigger.AssetCreate;
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [{ method: 'immich-plugin-core#assetAddTags', config: { tags: [tag.id] } }],
      });

      await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId: asset.id, trigger });

      await expect(getTagIds(asset.id)).resolves.toEqual([tag.id]);
    });

    it('should not log a run as completed when a tag could not be added', async () => {
      const { user } = await ctx.newUser();
      const { user: otherUser } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const [{ tag: kept }, { tag: removed }, { tag: foreign }] = await Promise.all([
        ctx.newTag({ userId: user.id, value: 'Kept' }),
        ctx.newTag({ userId: user.id, value: 'Removed' }),
        ctx.newTag({ userId: otherUser.id, value: 'Not mine' }),
      ]);
      const trigger = WorkflowTrigger.AssetCreate;
      const newWorkflow = (tags: string[]) =>
        createWorkflow({
          ownerId: user.id,
          trigger,
          logging: true,
          steps: [{ method: 'immich-plugin-core#assetAddTags', config: { tags } }],
        });
      const getResults = async (workflowId: string) => {
        const logs = await ctx.get(WorkflowRepository).getLogs(workflowId, { limit: 10 });
        return logs.map(({ result }) => result);
      };

      // the step still has the id of a tag that was deleted since: the tags that are left are added
      const withRemoved = await newWorkflow([kept.id, removed.id]);
      await ctx.database.deleteFrom('tag').where('id', '=', removed.id).execute();
      await expect(
        ctx.sut.handleAssetTrigger({ workflowId: withRemoved.id, assetId: asset.id, trigger }),
      ).resolves.toBe('failed');
      await expect(getTagIds(asset.id)).resolves.toEqual([kept.id]);
      await expect(getResults(withRemoved.id)).resolves.toEqual(['error']);

      const withForeign = await newWorkflow([foreign.id]);
      await expect(
        ctx.sut.handleAssetTrigger({ workflowId: withForeign.id, assetId: asset.id, trigger }),
      ).resolves.toBe('failed');
      await expect(getTagIds(asset.id)).resolves.toEqual([kept.id]);
      await expect(getResults(withForeign.id)).resolves.toEqual(['error']);

      // an asset that already has the tags is not an error
      const again = await newWorkflow([kept.id]);
      await ctx.sut.handleAssetTrigger({ workflowId: again.id, assetId: asset.id, trigger });
      await expect(getResults(again.id)).resolves.toEqual(['completed']);
    });
  });

  describe('assetRemoveTags', () => {
    it('should remove the given tags and keep the others', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const [{ tag: family }, { tag: trips }] = await Promise.all([
        ctx.newTag({ userId: user.id, value: 'Family' }),
        ctx.newTag({ userId: user.id, value: 'Trips' }),
      ]);
      await ctx.newTagAsset({ tagIds: [family.id, trips.id], assetIds: [asset.id] });

      const trigger = WorkflowTrigger.AssetCreate;
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [{ method: 'immich-plugin-core#assetRemoveTags', config: { tags: [family.id] } }],
      });
      await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId: asset.id, trigger });

      await expect(getTagIds(asset.id)).resolves.toEqual([trips.id]);
    });

    it('should remove a tag from a private asset', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, isPrivate: true });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'To review' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });

      const trigger = WorkflowTrigger.AssetCreate;
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [{ method: 'immich-plugin-core#assetRemoveTags', config: { tags: [tag.id] } }],
      });
      await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId: asset.id, trigger });

      await expect(getTagIds(asset.id)).resolves.toEqual([]);
    });
  });

  describe('assetPersonFilter', () => {
    it('should match any, all or none of the people in the asset', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: both }, { asset: one }, { asset: nobody }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      const laura = await newPersonIn(user.id, [both.id, one.id], 'Laura');
      const maria = await newPersonIn(user.id, [both.id], 'Maria');
      // a face that belongs to no person is not a person
      await ctx.newAssetFace({ assetId: nobody.id });
      const people = [laura.id, maria.id];
      const passes = (assetId: string, matching: string, list = people) =>
        passesFilter(assetId, user.id, 'assetPersonFilter', { people: list, matching });

      await expect(passes(both.id, 'any')).resolves.toBe(true);
      await expect(passes(one.id, 'any')).resolves.toBe(true);
      await expect(passes(nobody.id, 'any')).resolves.toBe(false);

      await expect(passes(both.id, 'all')).resolves.toBe(true);
      await expect(passes(one.id, 'all')).resolves.toBe(false);

      await expect(passes(both.id, 'none')).resolves.toBe(false);
      await expect(passes(one.id, 'none', [maria.id])).resolves.toBe(true);
      await expect(passes(nobody.id, 'none')).resolves.toBe(true);
    });

    it('should be about having people at all without a list', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: withPerson }, { asset: nobody }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      await newPersonIn(user.id, [withPerson.id]);
      const passes = (assetId: string, matching: string) =>
        passesFilter(assetId, user.id, 'assetPersonFilter', { people: [], matching });

      await expect(passes(withPerson.id, 'any')).resolves.toBe(true);
      await expect(passes(nobody.id, 'any')).resolves.toBe(false);
      await expect(passes(withPerson.id, 'none')).resolves.toBe(false);
      await expect(passes(nobody.id, 'none')).resolves.toBe(true);
    });

    it('should not count hidden or removed faces, or the people of another user', async () => {
      const { user } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      const [{ asset: hidden }, { asset: removed }, { asset: shared }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Laura' });
      await ctx.newAssetFace({ assetId: hidden.id, personGroupId: person.personGroupId, isVisible: false });
      await ctx.newAssetFace({ assetId: removed.id, personGroupId: person.personGroupId, deletedAt: new Date() });
      // the face is in a group only the partner has a person for
      const { person: theirs } = await ctx.newPerson({ ownerId: partner.id, name: 'Theirs' });
      await ctx.newAssetFace({ assetId: shared.id, personGroupId: theirs.personGroupId });
      const passes = (assetId: string, id: string) =>
        passesFilter(assetId, user.id, 'assetPersonFilter', { people: [id], matching: 'any' });

      await expect(passes(hidden.id, person.personGroupId)).resolves.toBe(false);
      await expect(passes(removed.id, person.personGroupId)).resolves.toBe(false);
      await expect(passes(shared.id, theirs.personGroupId)).resolves.toBe(false);
    });

    it('should work inside a filter group and in a preview', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: laura }, { asset: clip }, { asset: other }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalFileName: 'laura.jpg' }),
        ctx.newAsset({ ownerId: user.id, originalFileName: 'clip.mp4', type: AssetType.Video }),
        ctx.newAsset({ ownerId: user.id, originalFileName: 'other.jpg' }),
      ]);
      const person = await newPersonIn(user.id, [laura.id]);
      const personFilter = {
        method: 'immich-plugin-core#assetPersonFilter',
        config: { people: [person.id], matching: 'any' },
      };
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetPeopleChanged,
        steps: [
          filterGroup('any', [personFilter, typeFilter(['VIDEO'])]),
          { method: 'immich-plugin-core#assetFavorite' },
        ],
      });

      const preview = await ctx.sut.preview(workflow.id, { limit: 10 });
      expect(preview).toMatchObject({ total: 3, scanned: 3, matched: 2, complete: true });
      expect(preview.assetIds.toSorted()).toEqual([laura.id, clip.id].toSorted());
      expect(preview.assetIds).not.toContain(other.id);
    });
  });

  describe('assetPersonTags', () => {
    it('should tag the assets of the people and leave the others', async () => {
      const { both, one, nobody, tag, run } = await setupPersonTags();

      await run(both.id);
      await run(one.id);
      await run(nobody.id);

      await expect(getTagIds(both.id)).resolves.toEqual([tag.id]);
      await expect(getTagIds(one.id)).resolves.toEqual([tag.id]);
      await expect(getTagIds(nobody.id)).resolves.toEqual([]);
    });

    it('should keep the tag while one of the people is still in the asset and remove it after the last one', async () => {
      const { both, laura, maria, tag, run } = await setupPersonTags();
      const [lauraFace] = laura.faces;
      const [mariaFace] = maria.faces;
      await run(both.id);
      await expect(getTagIds(both.id)).resolves.toEqual([tag.id]);

      await ctx.get(PersonRepository).deleteAssetFace(lauraFace.id);
      await run(both.id);
      await expect(getTagIds(both.id)).resolves.toEqual([tag.id]);

      // the face is given to a person that is not in the list
      const { person: stranger } = await ctx.newPerson({ ownerId: both.ownerId, name: 'Stranger' });
      await ctx.get(PersonRepository).reassignFace(mariaFace.id, stranger.personGroupId);
      await run(both.id);
      await expect(getTagIds(both.id)).resolves.toEqual([]);
    });

    it('should only tag assets with all of the people when asked to', async () => {
      const { both, one, tag, run } = await setupPersonTags('all');
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [one.id] });

      await run(both.id);
      await run(one.id);

      await expect(getTagIds(both.id)).resolves.toEqual([tag.id]);
      await expect(getTagIds(one.id)).resolves.toEqual([]);
    });

    it('should leave other tags alone and tell about real changes only', async () => {
      const { user, both, nobody, tag, run } = await setupPersonTags();
      const { tag: other } = await ctx.newTag({ userId: user.id, value: 'Other' });
      await ctx.newTagAsset({ tagIds: [other.id], assetIds: [both.id, nobody.id] });
      const emit = ctx.getMock(EventRepository).emit;

      emit.mockClear();
      await run(both.id);
      await run(nobody.id);
      await expect(getTagIds(both.id).then((ids) => ids.toSorted())).resolves.toEqual([tag.id, other.id].toSorted());
      await expect(getTagIds(nobody.id)).resolves.toEqual([other.id]);
      expect(emit.mock.calls.map(([name]) => name)).toEqual(['AssetTag']);

      // a second run finds everything as it should be
      emit.mockClear();
      await run(both.id);
      await run(nobody.id);
      expect(emit).not.toHaveBeenCalled();
    });

    it('should do nothing without people', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Friends' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });
      const trigger = WorkflowTrigger.AssetPeopleChanged;
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [
          { method: 'immich-plugin-core#assetPersonTags', config: { people: [], matching: 'any', tags: [tag.id] } },
        ],
      });

      await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId: asset.id, trigger });

      await expect(getTagIds(asset.id)).resolves.toEqual([tag.id]);
    });

    it('should create the tag by name and keep using it', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const person = await newPersonIn(user.id, [asset.id]);
      const trigger = WorkflowTrigger.AssetPeopleChanged;
      const config = { people: [person.id], matching: 'any', tags: [], tagName: 'People/Laura' };
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [{ method: 'immich-plugin-core#assetPersonTags', config }],
      });

      await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId: asset.id, trigger });

      const tags = await ctx.get(TagRepository).getAll(user.id);
      const tag = tags.find(({ value }) => value === 'People/Laura');
      expect(tag).toBeDefined();
      await expect(getTagIds(asset.id)).resolves.toEqual([tag!.id]);
      const updated = await ctx.get(WorkflowRepository).get(workflow.id);
      expect(updated?.steps[0].config).toEqual({ ...config, tags: [tag!.id] });
    });
  });

  describe('AssetPeopleChanged trigger', () => {
    it('should be offered as a trigger for asset methods', async () => {
      const methods = await ctx.get(PluginRepository).getForValidation();
      const method = resolveMethod(methods, 'immich-plugin-core#assetPersonTags');
      expect(isMethodCompatible(method!, WorkflowTrigger.AssetPeopleChanged)).toBe(true);
    });

    it('should run for an asset that got a person or lost one, and say who', async () => {
      const { user, asset1, asset2, workflow, runs } = await setupPeopleTrigger();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Laura' });
      const laura = { id: person.personGroupId, name: 'Laura' };
      const trigger = WorkflowTrigger.AssetPeopleChanged;

      // a face that belongs to no one is not a person
      let checkpoint = await newCheckpoint();
      const { assetFace } = await ctx.newAssetFace({ assetId: asset1.id });
      await expect(runs(checkpoint)).resolves.toEqual([]);

      // face recognition gives it to someone later
      checkpoint = await newCheckpoint();
      await ctx.get(PersonRepository).reassignFace(assetFace.id, person.personGroupId);
      await expect(runs(checkpoint)).resolves.toEqual([
        { workflowId: workflow.id, assetId: asset1.id, trigger, peopleAdded: [laura], peopleRemoved: [] },
      ]);
      await expect(getStoredPeople(asset1.id)).resolves.toEqual([laura]);

      // a second face of the same person changes nothing about the people
      checkpoint = await newCheckpoint();
      const { assetFace: second } = await ctx.newAssetFace({
        assetId: asset1.id,
        personGroupId: person.personGroupId,
      });
      await expect(runs(checkpoint)).resolves.toEqual([]);

      // and neither does losing one of the two
      checkpoint = await newCheckpoint();
      await ctx.get(PersonRepository).deleteAssetFace(second.id);
      await expect(runs(checkpoint)).resolves.toEqual([]);

      // the last one does, and another asset is not mixed up with it
      checkpoint = await newCheckpoint();
      await ctx.get(PersonRepository).deleteAssetFace(assetFace.id);
      await ctx.newAssetFace({ assetId: asset2.id, personGroupId: person.personGroupId });
      const jobs = await runs(checkpoint);
      expect(jobs.toSorted((a, b) => a.assetId.localeCompare(b.assetId))).toEqual(
        [
          { workflowId: workflow.id, assetId: asset1.id, trigger, peopleAdded: [], peopleRemoved: [laura] },
          { workflowId: workflow.id, assetId: asset2.id, trigger, peopleAdded: [laura], peopleRemoved: [] },
        ].toSorted((a, b) => a.assetId.localeCompare(b.assetId)),
      );
      await expect(getStoredPeople(asset1.id)).resolves.toEqual([]);
    });

    it('should run when the last face of a person is taken away, removed or hidden', async () => {
      const { user, asset1, asset2, runs, settle } = await setupPeopleTrigger();
      const { asset: asset3 } = await ctx.newAsset({ ownerId: user.id });
      const laura = await newPersonIn(user.id, [asset1.id, asset1.id, asset2.id, asset3.id], 'Laura');
      const [first, second, softDeleted, hidden] = laura.faces;
      await settle();
      const removed = [{ id: laura.id, name: 'Laura' }];

      // one of two faces is unassigned: Laura is still in the asset
      let checkpoint = await newCheckpoint();
      await ctx.database.updateTable('asset_face').set({ personGroupId: null }).where('id', '=', first.id).execute();
      await expect(runs(checkpoint)).resolves.toEqual([]);

      checkpoint = await newCheckpoint();
      await ctx.database.updateTable('asset_face').set({ personGroupId: null }).where('id', '=', second.id).execute();
      await ctx.get(PersonRepository).softDeleteAssetFaces(softDeleted.id);
      await ctx.database.updateTable('asset_face').set({ isVisible: false }).where('id', '=', hidden.id).execute();
      const jobs = await runs(checkpoint);
      expect(jobs.map(({ assetId }) => assetId).toSorted()).toEqual([asset1.id, asset2.id, asset3.id].toSorted());
      for (const job of jobs) {
        expect(job).toMatchObject({ peopleAdded: [], peopleRemoved: removed });
      }
    });

    it('should run for the assets of a person that was deleted, with the name it had', async () => {
      const { user, asset1, asset2, runs, settle } = await setupPeopleTrigger();
      const person = await newPersonIn(user.id, [asset1.id, asset2.id], 'Maria');
      await settle();
      const checkpoint = await newCheckpoint();

      await ctx.get(PersonRepository).delete([person.id], user.id);

      const jobs = await runs(checkpoint);
      expect(jobs.map(({ assetId }) => assetId).toSorted()).toEqual([asset1.id, asset2.id].toSorted());
      for (const job of jobs) {
        expect(job).toMatchObject({ peopleAdded: [], peopleRemoved: [{ id: person.id, name: 'Maria' }] });
      }
    });

    it('should say once that a person was unassigned, also when it is deleted with its last face', async () => {
      const { user, asset1, asset2, runs, settle } = await setupPeopleTrigger();
      const person = await newPersonIn(user.id, [asset1.id, asset1.id, asset2.id], 'Laura');
      await settle();
      const repository = ctx.get(PersonRepository);
      const owner = { ownerId: user.id, personGroupId: person.id };
      const peopleRemoved = [{ id: person.id, name: 'Laura' }];

      let checkpoint = await newCheckpoint();
      await repository.unassignPersonFaces(owner, [asset1.id]);
      const partial = await runs(checkpoint);
      expect(partial).toHaveLength(1);
      expect(partial[0]).toMatchObject({ assetId: asset1.id, peopleAdded: [], peopleRemoved });

      checkpoint = await newCheckpoint();
      await repository.unassignPersonFaces(owner, [asset2.id]);
      await expect(repository.hasFaces(owner)).resolves.toBe(false);
      await repository.delete([person.id], user.id);
      await repository.deleteEmptyGroups();
      const full = await runs(checkpoint);
      expect(full).toHaveLength(1);
      expect(full[0]).toMatchObject({ assetId: asset2.id, peopleAdded: [], peopleRemoved });

      await expect(runs(checkpoint)).resolves.toEqual([]);
    });

    it('should not run when a person is hidden or renamed, and remember the new name', async () => {
      const { user, asset1, runs, settle } = await setupPeopleTrigger();
      const person = await newPersonIn(user.id, [asset1.id], 'Lara');
      await settle();
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Renamed' });

      // the people of an asset are the same when one of them is hidden or gets another name
      const checkpoint = await newCheckpoint();
      await ctx.get(PersonRepository).update({ ownerId: user.id, personGroupId: person.id, isHidden: true });
      await ctx.get(PersonRepository).update({ ownerId: user.id, personGroupId: person.id, name: 'Laura' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset1.id] });

      await expect(runs(checkpoint)).resolves.toEqual([]);
      await expect(getStoredPeople(asset1.id)).resolves.toEqual([{ id: person.id, name: 'Laura' }]);
    });

    it('should say who was removed and who was added after a merge of two people', async () => {
      const { user, asset1, asset2, runs, settle } = await setupPeopleTrigger();
      const maria = await newPersonIn(user.id, [asset1.id, asset2.id], 'Maria');
      // Laura is already in the second asset
      const laura = await newPersonIn(user.id, [asset2.id], 'Laura');
      await settle();
      const checkpoint = await newCheckpoint();

      // Maria is merged into Laura
      const repository = ctx.get(PersonRepository);
      await repository.reassignFaces({ oldPersonGroupId: maria.id, newPersonGroupId: laura.id, ownerId: user.id });
      await repository.delete([maria.id], user.id);

      const jobs = await runs(checkpoint);
      const removed = [{ id: maria.id, name: 'Maria' }];
      expect(jobs.find(({ assetId }) => assetId === asset1.id)).toMatchObject({
        peopleAdded: [{ id: laura.id, name: 'Laura' }],
        peopleRemoved: removed,
      });
      expect(jobs.find(({ assetId }) => assetId === asset2.id)).toMatchObject({
        peopleAdded: [],
        peopleRemoved: removed,
      });
      expect(jobs).toHaveLength(2);
    });

    it('should not run when an asset with people is tagged', async () => {
      const { user, asset1, runs, settle } = await setupPeopleTrigger();
      await newPersonIn(user.id, [asset1.id], 'Laura');
      await settle();
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Holiday' });

      // a tag change touches the face rows of the asset, for the clients that sync views
      const checkpoint = await newCheckpoint();
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset1.id] });
      const changes = await ctx
        .get(WorkflowRepository)
        .getAssetsWithPeopleChanges({ afterId: checkpoint, untilId: await uuidV7('1 second') });
      expect(changes.map(({ assetId }) => assetId)).toContain(asset1.id);

      await expect(runs(checkpoint)).resolves.toEqual([]);
    });

    it('should not run again for its own tagging', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const trigger = WorkflowTrigger.AssetPeopleChanged;
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        logging: true,
        steps: [{ method: 'immich-plugin-core#assetAddTags', config: { tags: [], tagName: 'Has people' } }],
      });
      const runQueued = async (afterId: string) => {
        const jobs = await lookForPeopleChanges(afterId);
        const own = jobs.filter(({ workflowId }) => workflowId === workflow.id);
        for (const job of own) {
          await ctx.sut.handleAssetTrigger(job);
        }
        return own.length;
      };

      let checkpoint = await newCheckpoint();
      await newPersonIn(user.id, [asset.id], 'Laura');
      await expect(runQueued(checkpoint)).resolves.toBe(1);
      await expect(getTagIds(asset.id)).resolves.toHaveLength(1);

      // the tag it added is not a people change, also not for a server that was restarted meanwhile
      await expect(lookAgainForPeopleChanges()).resolves.toEqual([]);
      await expect(runQueued(checkpoint)).resolves.toBe(0);
      checkpoint = await newCheckpoint();
      await expect(runQueued(checkpoint)).resolves.toBe(0);

      const logs = await ctx.get(WorkflowRepository).getLogs(workflow.id, { limit: 10 });
      expect(logs.map(({ result }) => result)).toEqual(['completed']);
    });

    it('should compare the people of many assets in batches', async () => {
      const { user, workflow } = await setupPeopleTrigger();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Laura' });
      const count = 2100;
      const assets = Array.from({ length: count }, () => mediumFactory.assetInsert({ ownerId: user.id }));
      const checkpoint = await newCheckpoint();
      for (let i = 0; i < count; i += 500) {
        const batch = assets.slice(i, i + 500);
        await ctx.database.insertInto('asset').values(batch).execute();
        await ctx.database
          .insertInto('asset_face')
          .values(
            batch.map(({ id }) => mediumFactory.assetFaceInsert({ assetId: id, personGroupId: person.personGroupId })),
          )
          .execute();
      }
      const getAssetPeopleChanges = vi.spyOn(ctx.get(WorkflowRepository), 'getAssetPeopleChanges');
      getAssetPeopleChanges.mockClear();

      const jobs = await lookForPeopleChanges(checkpoint);

      const own = jobs.filter(({ workflowId }) => workflowId === workflow.id);
      expect(own).toHaveLength(count);
      expect(new Set(own.map(({ assetId }) => assetId)).size).toBe(count);
      expect(getAssetPeopleChanges.mock.calls.length).toBeGreaterThanOrEqual(3);
      for (const [assetIds] of getAssetPeopleChanges.mock.calls) {
        expect(assetIds.length).toBeLessThanOrEqual(1000);
      }
      getAssetPeopleChanges.mockRestore();

      const { stored } = await ctx.database
        .selectFrom('workflow_asset_person')
        .select((eb) => eb.fn.countAll<string>().as('stored'))
        .where('personGroupId', '=', person.personGroupId)
        .executeTakeFirstOrThrow();
      expect(Number(stored)).toBe(count);

      // looked at again by a restarted server, nothing is news anymore
      const again = await lookForPeopleChanges(checkpoint);
      expect(again.filter(({ workflowId }) => workflowId === workflow.id)).toEqual([]);
    }, 60_000);

    it('should leave out trashed assets, users without such a workflow and disabled workflows', async () => {
      const { user, asset1, queued } = await setupPeopleTrigger();
      const { user: other } = await ctx.newUser();
      const [{ asset: trashed }, { asset: theirs }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, deletedAt: new Date() }),
        ctx.newAsset({ ownerId: other.id }),
      ]);
      const disabled = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetPeopleChanged,
        enabled: false,
        steps: [],
      });
      const checkpoint = await newCheckpoint();
      const person = await newPersonIn(user.id, [asset1.id, trashed.id], 'Laura');
      const stranger = await newPersonIn(other.id, [theirs.id], 'Stranger');

      const jobs = await lookForPeopleChanges(checkpoint);

      expect(jobs.some(({ assetId }) => assetId === trashed.id || assetId === theirs.id)).toBe(false);
      expect(jobs.some(({ workflowId }) => workflowId === disabled.id)).toBe(false);
      await expect(queued(checkpoint)).resolves.toEqual([]);
      expect(jobs.filter(({ assetId }) => assetId === asset1.id)).toHaveLength(1);

      // what happened in the trash and to a user without a workflow is remembered, so it is no news later
      await expect(getStoredPeople(trashed.id)).resolves.toEqual([{ id: person.id, name: 'Laura' }]);
      await expect(getStoredPeople(theirs.id)).resolves.toEqual([{ id: stranger.id, name: 'Stranger' }]);
      const restored = await newCheckpoint();
      await ctx.database.updateTable('asset').set({ deletedAt: null }).where('id', '=', trashed.id).execute();
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Restored' });
      await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [trashed.id] });
      await expect(queued(restored)).resolves.toEqual([]);
    });

    it('should start from the people that are there and remember how far it looked', async () => {
      const { user, asset1, asset2, runs } = await setupPeopleTrigger();
      const laura = await newPersonIn(user.id, [asset1.id], 'Laura');

      // no stored checkpoint: the first workflow ever. The people from before are not news
      await expect(lookForPeopleChanges(null, await newCheckpoint())).resolves.toEqual([]);
      const state = await ctx.get(SystemMetadataRepository).get(SystemMetadataKey.WorkflowPeopleChangeState);
      expect(state?.checkpoint).toEqual(expect.any(String));
      expect(state?.idle).toBeUndefined();
      await expect(getStoredPeople(asset1.id)).resolves.toEqual([{ id: laura.id, name: 'Laura' }]);

      const maria = await newPersonIn(user.id, [asset1.id, asset2.id], 'Maria');
      const jobs = await runs(state!.checkpoint!);
      expect(jobs.map(({ assetId }) => assetId).toSorted()).toEqual([asset1.id, asset2.id].toSorted());
      for (const job of jobs) {
        expect(job).toMatchObject({ peopleAdded: [{ id: maria.id, name: 'Maria' }], peopleRemoved: [] });
      }
    });

    it('should not follow the changes while no workflow listens', async () => {
      const { user, asset1, asset2, runs } = await setupPeopleTrigger();
      const checkpoint = await newCheckpoint();
      await lookForPeopleChanges(checkpoint);

      // the last workflow with the trigger is disabled
      const getEnabledByTrigger = vi.spyOn(ctx.get(WorkflowRepository), 'getEnabledByTrigger');
      getEnabledByTrigger.mockResolvedValue([]);
      const laura = await newPersonIn(user.id, [asset1.id], 'Laura');
      await expect(lookAgainForPeopleChanges()).resolves.toEqual([]);
      await expect(lookAgainForPeopleChanges()).resolves.toEqual([]);
      let state = await ctx.get(SystemMetadataRepository).get(SystemMetadataKey.WorkflowPeopleChangeState);
      expect(state?.idle).toBe(true);
      await expect(getStoredPeople(asset1.id)).resolves.toEqual([]);

      // one is enabled again: it starts from the people that are there now
      getEnabledByTrigger.mockRestore();
      await expect(lookAgainForPeopleChanges(await newCheckpoint())).resolves.toEqual([]);
      state = await ctx.get(SystemMetadataRepository).get(SystemMetadataKey.WorkflowPeopleChangeState);
      expect(state?.idle).toBeUndefined();
      await expect(getStoredPeople(asset1.id)).resolves.toEqual([{ id: laura.id, name: 'Laura' }]);

      await newPersonIn(user.id, [asset2.id], 'Maria');
      const jobs = await runs(state!.checkpoint!);
      expect(jobs.map(({ assetId }) => assetId)).toEqual([asset2.id]);
    });

    it('should look again at the last changes without running twice for them', async () => {
      const { user, asset1, asset2, workflow, queued } = await setupPeopleTrigger();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Laura' });
      const checkpoint = await newCheckpoint();
      const lateId = await newCheckpoint();
      await ctx.newAssetFace({ assetId: asset1.id, personGroupId: person.personGroupId });
      await expect(queued(checkpoint)).resolves.toEqual([asset1.id]);

      // the same changes are read again, and were already taken care of
      const again = await lookAgainForPeopleChanges();
      expect(again.filter(({ workflowId }) => workflowId === workflow.id)).toEqual([]);

      // a statement that was still running during the looks commits a face with an id from before them
      await ctx.newAssetFace({ assetId: asset2.id, personGroupId: person.personGroupId, updateId: lateId });

      const late = await lookAgainForPeopleChanges();
      expect(late.filter(({ workflowId }) => workflowId === workflow.id).map(({ assetId }) => assetId)).toEqual([
        asset2.id,
      ]);

      // where a restarted server continues: not after the changes it has only looked at once
      const state = await ctx.get(SystemMetadataRepository).get(SystemMetadataKey.WorkflowPeopleChangeState);
      expect(state?.checkpoint).toBe(checkpoint);
    });

    it('should queue a change again when the server stopped before it was stored', async () => {
      const { user, asset1, runs } = await setupPeopleTrigger();
      const checkpoint = await newCheckpoint();
      const laura = await newPersonIn(user.id, [asset1.id], 'Laura');
      const expected = { assetId: asset1.id, peopleAdded: [{ id: laura.id, name: 'Laura' }], peopleRemoved: [] };

      // the runs are queued, then storing the people fails
      const updateAssetPeople = vi.spyOn(ctx.get(WorkflowRepository), 'updateAssetPeople');
      updateAssetPeople.mockRejectedValueOnce(new Error('connection lost'));
      const queueAll = ctx.getMock(JobRepository).queueAll;
      await expect(lookForPeopleChanges(checkpoint)).rejects.toThrow('connection lost');
      expect(queueAll.mock.calls.flatMap(([jobs]) => jobs).map(({ data }) => data)).toEqual(
        expect.arrayContaining([expect.objectContaining(expected)]),
      );
      updateAssetPeople.mockRestore();

      // the change is not lost: the next look queues it again, and only once more
      const state = await ctx.get(SystemMetadataRepository).get(SystemMetadataKey.WorkflowPeopleChangeState);
      expect(state?.checkpoint).toBe(checkpoint);
      const jobs = await runs(checkpoint);
      expect(jobs).toEqual([expect.objectContaining(expected)]);
      await expect(runs(checkpoint)).resolves.toEqual([]);
    });

    it('should tag after a face is given to a person and untag after it is taken away', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Laura' });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Laura' });
      const trigger = WorkflowTrigger.AssetPeopleChanged;
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [
          {
            method: 'immich-plugin-core#assetPersonTags',
            config: { people: [person.personGroupId], matching: 'any', tags: [tag.id] },
          },
        ],
      });
      const runQueued = async (afterId: string) => {
        const jobs = await lookForPeopleChanges(afterId);
        const own = jobs.filter(({ workflowId }) => workflowId === workflow.id);
        for (const job of own) {
          await ctx.sut.handleAssetTrigger(job);
        }
      };

      let checkpoint = await newCheckpoint();
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
      await runQueued(checkpoint);
      await expect(getTagIds(asset.id)).resolves.toEqual([tag.id]);

      checkpoint = await newCheckpoint();
      await ctx.get(PersonRepository).softDeleteAssetFaces(assetFace.id);
      await runQueued(checkpoint);
      await expect(getTagIds(asset.id)).resolves.toEqual([]);
    });

    it('should use the person a merged person became', async () => {
      const { user } = await ctx.newUser();
      const { user: other } = await ctx.newUser();
      const [oldId, newId, keptId] = [newUuid(), newUuid(), newUuid()];
      const trigger = WorkflowTrigger.AssetPeopleChanged;
      const [mine, theirs] = await Promise.all([
        createWorkflow({
          ownerId: user.id,
          trigger,
          steps: [
            personTagsStep([oldId, keptId]),
            filterGroup('any', [
              { method: 'immich-plugin-core#assetPersonFilter', config: { people: [oldId], matching: 'any' } },
            ]),
          ],
        }),
        createWorkflow({ ownerId: other.id, trigger, steps: [personTagsStep([oldId])] }),
      ]);

      await ctx.get(WorkflowRepository).replacePersonInSteps(user.id, oldId, newId);

      const [updated, untouched] = await Promise.all([
        ctx.get(WorkflowRepository).get(mine.id),
        ctx.get(WorkflowRepository).get(theirs.id),
      ]);
      expect(updated?.steps[0].config).toMatchObject({ people: [newId, keptId] });
      expect(updated?.steps[1].config).toMatchObject({
        filters: [{ config: { people: [newId], matching: 'any' } }],
      });
      expect(untouched?.steps[0].config).toMatchObject({ people: [oldId] });
    });
  });

  describe('assetPeopleChangeFilter', () => {
    const laura = { id: newUuid(), name: 'Laura' };
    const unnamed = { id: newUuid(), name: '' };

    it('should be a filter of the core plugin that a filter group can hold', async () => {
      const methods = await ctx.get(PluginRepository).getForValidation();
      const method = resolveMethod(methods, 'immich-plugin-core#assetPeopleChangeFilter');
      expect(isMethodCompatible(method!, WorkflowTrigger.AssetPeopleChanged)).toBe(true);
      expect(manifest.methods.find(({ name }) => name === 'assetPeopleChangeFilter')?.uiHints).toEqual(['Filter']);

      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const trigger = WorkflowTrigger.AssetPeopleChanged;
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [
          filterGroup('all', [peopleChangeFilter(), typeFilter(['IMAGE'])]),
          { method: 'immich-plugin-core#assetFavorite' },
        ],
      });
      await ctx.sut.handleAssetTrigger({ workflowId: workflow.id, assetId: asset.id, trigger, peopleAdded: [laura] });
      await expect(isFavorite(asset.id)).resolves.toBe(true);
    });

    it('should let through an asset that got a person', async () => {
      const { passes } = await setupPeopleChangeFilter();

      await expect(passes({ peopleAdded: [laura], peopleRemoved: [] })).resolves.toBe(true);
      await expect(passes({ peopleAdded: [], peopleRemoved: [laura] })).resolves.toBe(false);
    });

    it('should let through an asset that lost a person', async () => {
      const { passes } = await setupPeopleChangeFilter({ change: 'removed' });

      await expect(passes({ peopleAdded: [], peopleRemoved: [laura] })).resolves.toBe(true);
      await expect(passes({ peopleAdded: [laura], peopleRemoved: [] })).resolves.toBe(false);
    });

    it('should let through either change', async () => {
      const { passes } = await setupPeopleChangeFilter({ change: 'any' });

      await expect(passes({ peopleAdded: [], peopleRemoved: [laura] })).resolves.toBe(true);
      await expect(passes({ peopleAdded: [laura], peopleRemoved: [] })).resolves.toBe(true);
      await expect(passes({ peopleAdded: [], peopleRemoved: [] })).resolves.toBe(false);
    });

    it('should only count the chosen people', async () => {
      const { passes } = await setupPeopleChangeFilter({ people: [laura.id] });

      await expect(passes({ peopleAdded: [unnamed, laura] })).resolves.toBe(true);
      await expect(passes({ peopleAdded: [unnamed] })).resolves.toBe(false);
    });

    it('should leave out people without a name when asked to', async () => {
      const { passes } = await setupPeopleChangeFilter({ namedOnly: true });

      await expect(passes({ peopleAdded: [unnamed] })).resolves.toBe(false);
      await expect(passes({ peopleAdded: [unnamed, laura] })).resolves.toBe(true);
    });

    it('should let through what it would stop when it is inverse', async () => {
      const { passes } = await setupPeopleChangeFilter({ people: [laura.id], inverse: true });

      await expect(passes({ peopleAdded: [laura] })).resolves.toBe(false);
      await expect(passes({ peopleAdded: [unnamed] })).resolves.toBe(true);
      await expect(passes({ peopleAdded: [], peopleRemoved: [laura] })).resolves.toBe(true);
    });

    it('should stop a workflow on another trigger', async () => {
      const { user, asset, passes } = await setupPeopleChangeFilter({ change: 'any' }, WorkflowTrigger.AssetTagged);
      await newPersonIn(user.id, [asset.id], 'Laura');

      await expect(passes({})).resolves.toBe(false);
    });

    it('should count everyone in the asset as added for a run that no people change started', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: withLaura }, { asset: withMaria }, { asset: nobody }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
        ctx.newAsset({ ownerId: user.id }),
      ]);
      const person = await newPersonIn(user.id, [withLaura.id], 'Laura');
      await newPersonIn(user.id, [withMaria.id], 'Maria');
      const trigger = WorkflowTrigger.AssetPeopleChanged;
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [peopleChangeFilter({ people: [person.id] }), { method: 'immich-plugin-core#assetFavorite' }],
      });

      // a preview and a run on existing assets
      const preview = await ctx.sut.preview(workflow.id, { limit: 10 });
      expect(preview).toMatchObject({ total: 3, matched: 1, assetIds: [withLaura.id] });

      const queueAll = ctx.getMock(JobRepository).queueAll;
      queueAll.mockClear();
      const runId = newUuid();
      await ctx.sut.handleWorkflowRun({ workflowId: workflow.id, runId });
      const jobs = queueAll.mock.calls.flatMap(([jobs]) => jobs).map((job) => job.data as PeopleChangeJob);
      expect(jobs.map(({ assetId }) => assetId)).toEqual([withLaura.id]);
      for (const job of jobs) {
        await ctx.sut.handleAssetTrigger(job);
      }

      await expect(isFavorite(withLaura.id)).resolves.toBe(true);
      await expect(isFavorite(withMaria.id)).resolves.toBe(false);
      await expect(isFavorite(nobody.id)).resolves.toBe(false);

      // someone removed is nobody for such a run
      const removed = await createWorkflow({
        ownerId: user.id,
        trigger,
        steps: [peopleChangeFilter({ change: 'removed' }), { method: 'immich-plugin-core#assetFavorite' }],
      });
      await expect(ctx.sut.preview(removed.id, { limit: 10 })).resolves.toMatchObject({ matched: 0 });
    });
  });

  describe('AssetPeopleChanged trigger with a name placeholder', () => {
    it('should tag an asset once with the name of the person a face was given to', async () => {
      const { user, asset, runQueued, getResults } = await setupNewPersonTags();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Laura' });

      // a face that belongs to no one starts nothing
      let checkpoint = await newCheckpoint();
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id });
      await expect(runQueued(checkpoint)).resolves.toBe(0);

      // face recognition gives it to Laura
      checkpoint = await newCheckpoint();
      await ctx.get(PersonRepository).reassignFace(assetFace.id, person.personGroupId);
      await expect(runQueued(checkpoint)).resolves.toBe(1);
      await expect(getTagValues(asset.id)).resolves.toEqual(['New person found/Laura']);

      // its own tagging touched the face rows: that is not a people change, also not after a restart
      await expect(lookAgainForPeopleChanges()).resolves.toEqual([]);
      await expect(runQueued(checkpoint)).resolves.toBe(0);
      checkpoint = await newCheckpoint();
      await expect(runQueued(checkpoint)).resolves.toBe(0);
      await expect(getResults()).resolves.toEqual(['completed']);

      // the next person gets a tag of their own, and Laura is not news again
      checkpoint = await newCheckpoint();
      await newPersonIn(user.id, [asset.id], 'Maria');
      await expect(runQueued(checkpoint)).resolves.toBe(1);
      await expect(getTagValues(asset.id)).resolves.toEqual(['New person found/Laura', 'New person found/Maria']);
      await expect(getAllTagValues(user.id)).resolves.toEqual([
        'New person found',
        'New person found/Laura',
        'New person found/Maria',
      ]);
      await expect(getResults()).resolves.toEqual(['completed', 'completed']);
    });

    it('should make no tag for an added person that has no name', async () => {
      const { user, asset, runQueued, getResults } = await setupNewPersonTags();

      const checkpoint = await newCheckpoint();
      await newPersonIn(user.id, [asset.id], '');

      // the run is started, the name gives no tag
      await expect(runQueued(checkpoint)).resolves.toBe(1);
      await expect(getTagValues(asset.id)).resolves.toEqual([]);
      await expect(getAllTagValues(user.id)).resolves.toEqual([]);
      await expect(getResults()).resolves.toEqual(['completed']);
    });

    it('should tag a private asset too', async () => {
      const { user, asset, runQueued, getResults } = await setupNewPersonTags({ isPrivate: true });

      const checkpoint = await newCheckpoint();
      await newPersonIn(user.id, [asset.id], 'Laura');

      await expect(runQueued(checkpoint)).resolves.toBe(1);
      await expect(getTagValues(asset.id)).resolves.toEqual(['New person found/Laura']);
      await expect(runQueued(checkpoint)).resolves.toBe(0);
      await expect(getResults()).resolves.toEqual(['completed']);
    });
  });

  describe('AssetOcrExtraction trigger', () => {
    it('should queue the workflows that run after text recognition', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      const ocrWorkflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetOcrExtraction,
        steps: [],
      });
      await createWorkflow({ ownerId: user.id, trigger: WorkflowTrigger.AssetCreate, steps: [] });
      const queueAll = ctx.getMock(JobRepository).queueAll;
      queueAll.mockClear();

      await ctx.sut.onAssetOcrExtracted({ assetId: asset.id, userId: user.id });

      expect(queueAll).toHaveBeenCalledWith([
        {
          name: JobName.WorkflowAssetTrigger,
          data: { workflowId: ocrWorkflow.id, assetId: asset.id, trigger: WorkflowTrigger.AssetOcrExtraction },
        },
      ]);
    });
  });

  describe('manual runs', () => {
    it('should preview the matching assets without changing them', async () => {
      const { workflow, match1, match2, other } = await setupRun();

      const preview = await ctx.sut.preview(workflow.id, { limit: 1 });

      expect(preview).toEqual({
        total: 3,
        scanned: 3,
        matched: 2,
        complete: true,
        filters: 1,
        assetIds: [expect.any(String)],
      });
      expect([match1.id, match2.id]).toContain(preview.assetIds[0]);
      await expect(isFavorite(match1.id)).resolves.toBe(false);
      await expect(isFavorite(other.id)).resolves.toBe(false);
    });

    it('should count every asset when there are no filters', async () => {
      const { user } = await ctx.newUser();
      await Promise.all([ctx.newAsset({ ownerId: user.id }), ctx.newAsset({ ownerId: user.id })]);
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [{ method: 'immich-plugin-core#assetFavorite' }],
      });

      await expect(ctx.sut.preview(workflow.id, { limit: 12 })).resolves.toEqual({
        total: 2,
        scanned: 2,
        matched: 2,
        complete: true,
        filters: 0,
        assetIds: [expect.any(String), expect.any(String)],
      });
    });

    it('should queue only matching assets and run a disabled workflow on them', async () => {
      const { workflow, match1, match2, other, trashed } = await setupRun();
      const queueAll = ctx.getMock(JobRepository).queueAll;
      queueAll.mockClear();
      const runId = '2b3f4e2c-6f1d-4a4e-9c55-6f0a6a3c1e11';

      await expect(ctx.sut.handleWorkflowRun({ workflowId: workflow.id, runId })).resolves.toBe('success');

      const jobs = queueAll.mock.calls.flatMap(([items]) => items);
      expect(jobs).toHaveLength(2);
      for (const job of jobs) {
        expect(job).toMatchObject({
          name: JobName.WorkflowAssetTrigger,
          data: { workflowId: workflow.id, trigger: WorkflowTrigger.AssetMetadataExtraction, manualRunId: runId },
        });
        await ctx.sut.handleAssetTrigger(job.data as any);
      }

      await expect(isFavorite(match1.id)).resolves.toBe(true);
      await expect(isFavorite(match2.id)).resolves.toBe(true);
      await expect(isFavorite(other.id)).resolves.toBe(false);
      await expect(isFavorite(trashed.id)).resolves.toBe(false);

      const logs = await ctx.get(WorkflowRepository).getLogs(workflow.id, { limit: 10 });
      expect(logs).toHaveLength(2);
      expect(logs.every((log) => log.runId === runId && log.isManual && log.result === 'completed')).toBe(true);
    });

    it('should not run a disabled workflow from its trigger', async () => {
      const { workflow, match1 } = await setupRun();

      await ctx.sut.handleAssetTrigger({
        workflowId: workflow.id,
        assetId: match1.id,
        trigger: WorkflowTrigger.AssetMetadataExtraction,
      });

      await expect(isFavorite(match1.id)).resolves.toBe(false);
    });
  });

  describe('templates', () => {
    it('should only use known methods compatible with their trigger', async () => {
      const methods = await ctx.get(PluginRepository).getForValidation();
      for (const template of manifest.templates) {
        for (const step of template.steps) {
          const method = resolveMethod(methods, step.method);
          expect(method, `${template.name}: ${step.method}`).toBeDefined();
          expect(isMethodCompatible(method!, template.trigger as WorkflowTrigger)).toBe(true);
        }
      }
    });

    it('should only put filters of the core plugin in groups', () => {
      const filters = new Set(
        manifest.methods
          .filter(({ uiHints }) => uiHints?.includes('Filter'))
          .map(({ name }) => `immich-plugin-core#${name}`),
      );
      const check = (name: string, steps: Array<{ method: string; config?: Record<string, unknown> | null }>) => {
        for (const step of steps) {
          if (step.method !== 'immich-plugin-core#assetFilterGroup') {
            continue;
          }

          const children = (step.config?.filters ?? []) as typeof steps;
          expect(children.length, `${name}: empty group`).toBeGreaterThan(0);
          for (const child of children) {
            expect(filters.has(child.method), `${name}: ${child.method}`).toBe(true);
          }
          check(name, children);
        }
      };

      for (const template of manifest.templates) {
        check(template.name, template.steps);
      }
    });

    it('should have one template per pack and keep the status bar on its own', () => {
      const names = manifest.templates.map(({ name }) => name);
      expect(names).toEqual(
        expect.arrayContaining(['screenshots-smart-album', 'screenshots-status-bar', 'tiktok-downloads']),
      );
      expect(names.filter((name) => name.startsWith('tiktok-'))).toEqual(['tiktok-downloads']);
      for (const name of ['screenshots-smart-album', 'screenshots-status-bar', 'tiktok-downloads']) {
        const template = manifest.templates.find((template) => template.name === name)!;
        // rule hits go to a tag to review, not straight into a curated one
        expect(template.steps.at(-1)).toMatchObject({
          method: 'immich-plugin-core#assetAddTags',
          config: { tags: [], tagName: expect.stringMatching(/^review\//) },
        });
      }
    });

    it.each([
      ['someuser_2025-01-01-00-00-00_1735689600000.mp4', true],
      ['some.user_2025-01-01-00-00-00_1735689600000_mute (1).mp4', true],
      ['ssstik.io_1735689600000.mp4', true],
      ['Snaptik.app_7123456789012345678.mp4', true],
      ['v12044gd0000abcdefghijklmnopqrst.mp4', true],
      ['7123456789012345678.mp4', true],
      ['12345678_7123456789012345678_1234567890123456_n.jpg', false],
      ['PXL_20250101_000000000.mp4', false],
      ['IMG_1234.MOV', false],
    ])('should recognize TikTok file names: %s', async (originalFileName, expected) => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, originalFileName, type: AssetType.Video });
      await expect(runTemplate('tiktok-downloads', asset.id, user.id)).resolves.toBe(expected);
    });

    it('should recognize older TikTok saves by name, width and missing make', async () => {
      const { user } = await ctx.newUser();
      const name = '0123456789abcdef0123456789abcdef.mp4';
      const [{ asset: save }, { asset: camera }, { asset: wide }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalFileName: name, type: AssetType.Video }),
        ctx.newAsset({ ownerId: user.id, originalFileName: name, type: AssetType.Video }),
        ctx.newAsset({ ownerId: user.id, originalFileName: name, type: AssetType.Video }),
      ]);
      await ctx.newExif({ assetId: save.id, make: null, exifImageWidth: 576 });
      await ctx.newExif({ assetId: camera.id, make: 'Apple', exifImageWidth: 576 });
      await ctx.newExif({ assetId: wide.id, make: null, exifImageWidth: 1080 });

      await expect(runTemplate('tiktok-downloads', save.id, user.id)).resolves.toBe(true);
      await expect(runTemplate('tiktok-downloads', camera.id, user.id)).resolves.toBe(false);
      await expect(runTemplate('tiktok-downloads', wide.id, user.id)).resolves.toBe(false);
    });

    it('should recognize photo mode images by name, ratio and missing make', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: png }, { asset: jpg }, { asset: square }] = await Promise.all([
        ctx.newAsset({
          ownerId: user.id,
          originalFileName: '0123456789abcdef0123456789abcdef.png',
          width: 1080,
          height: 1440,
        }),
        ctx.newAsset({
          ownerId: user.id,
          originalFileName: '0123456789abcdef0123456789abcdef.jpg',
          width: 1080,
          height: 1440,
        }),
        ctx.newAsset({
          ownerId: user.id,
          originalFileName: '0123456789abcdef0123456789abcdef.png',
          width: 1080,
          height: 1080,
        }),
      ]);

      await expect(runTemplate('tiktok-downloads', png.id, user.id)).resolves.toBe(true);
      await expect(runTemplate('tiktok-downloads', jpg.id, user.id)).resolves.toBe(false);
      await expect(runTemplate('tiktok-downloads', square.id, user.id)).resolves.toBe(false);
    });

    it('should recognize the TikTok watermark but not screen recordings of the app', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: download }, { asset: recording }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalFileName: 'video_2025.mp4', type: AssetType.Video }),
        ctx.newAsset({ ownerId: user.id, originalFileName: 'Screen_Recording_20250101.mp4', type: AssetType.Video }),
      ]);
      await addOcr(download.id, [{ text: 'TikTok' }, { text: '@someuser' }]);
      await addOcr(recording.id, [{ text: 'TikTok' }]);

      await expect(runTemplate('tiktok-downloads', download.id, user.id)).resolves.toBe(true);
      await expect(runTemplate('tiktok-downloads', recording.id, user.id)).resolves.toBe(false);
    });

    it.each([
      ['Screenshot_20250101-000000.png', true],
      ['Screenshot 2025-01-01 at 00.00.00.png', true],
      ['screen-20250101-000000.mp4', true],
      ['RPReplay_Final1735689600.MP4', true],
      ['Bildschirmfoto 2025-01-01 um 00.00.00.png', true],
      ['Capture d’écran 2025-01-01.png', true],
      ['IMG_1234.JPG', false],
      ['IMG_1234.PNG', true],
      ['screenplay.pdf', false],
    ])('should recognize screenshot file names: %s', async (originalFileName, expected) => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, originalFileName });
      await expect(runTemplate('screenshots-smart-album', asset.id, user.id)).resolves.toBe(expected);
    });

    it('should recognize iPhone screenshots by name and missing make', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: screenshot }, { asset: photo }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalFileName: 'IMG_1234.PNG' }),
        ctx.newAsset({ ownerId: user.id, originalFileName: 'IMG_1235.PNG' }),
      ]);
      await ctx.newExif({ assetId: photo.id, make: 'Apple' });

      await expect(runTemplate('screenshots-smart-album', screenshot.id, user.id)).resolves.toBe(true);
      await expect(runTemplate('screenshots-smart-album', photo.id, user.id)).resolves.toBe(false);
    });

    it('should recognize a status bar clock', async () => {
      const { user } = await ctx.newUser();
      const [{ asset: screenshot }, { asset: photo }] = await Promise.all([
        ctx.newAsset({ ownerId: user.id, originalFileName: 'image.jpg' }),
        ctx.newAsset({ ownerId: user.id, originalFileName: 'image.jpg' }),
      ]);
      await addOcr(screenshot.id, [
        { text: '12:30', y: 0.01 },
        { text: 'Settings', y: 0.1 },
      ]);
      await addOcr(photo.id, [{ text: 'Open 9:00 to 17:00', y: 0.5 }]);

      await expect(runTemplate('screenshots-status-bar', screenshot.id, user.id)).resolves.toBe(true);
      await expect(runTemplate('screenshots-status-bar', photo.id, user.id)).resolves.toBe(false);
    });
  });

  describe('webhook', () => {
    it('should trigger a webhook on asset upload', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });

      const fetchMock = vi.fn(() => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('') }));
      vi.stubGlobal('fetch', fetchMock);

      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          {
            method: 'immich-plugin-core#webhook',
            config: { url: 'http://localhost', method: 'POST' },
          },
        ],
      });

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalled();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });
  });

  describe('step order', () => {
    it('should run steps by their order, not by the order the rows come back', async () => {
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id, originalFileName: 'nomatch.jpg' });

      // Insert the action BEFORE the filter so a plain scan returns it first, then give the filter order 0.
      const workflow = await createWorkflow({
        ownerId: user.id,
        trigger: WorkflowTrigger.AssetCreate,
        steps: [
          { method: 'immich-plugin-core#assetFavorite' },
          { method: 'immich-plugin-core#assetFileFilter', config: { matchType: 'contains', pattern: 'screenshot' } },
        ],
      });
      const steps = await db
        .selectFrom('workflow_step')
        .innerJoin('plugin_method', 'plugin_method.id', 'workflow_step.pluginMethodId')
        .select(['workflow_step.id', 'plugin_method.name'])
        .where('workflow_step.workflowId', '=', workflow.id)
        .execute();
      for (const step of steps) {
        await db
          .updateTable('workflow_step')
          .set({ order: step.name === 'assetFileFilter' ? 0 : 1 })
          .where('id', '=', step.id)
          .execute();
      }

      await expect(
        ctx.sut.handleAssetTrigger({
          workflowId: workflow.id,
          assetId: asset.id,
          trigger: WorkflowTrigger.AssetCreate,
        }),
      ).resolves.toBeUndefined();
      await expect(ctx.get(AssetRepository).getById(asset.id)).resolves.toMatchObject({ isFavorite: false });
    });
  });
});

const getPlugin = () =>
  db.selectFrom('plugin').select(['id', 'version']).where('name', '=', 'immich-plugin-core').executeTakeFirstOrThrow();
const getMethods = () => db.selectFrom('plugin_method').select(['id', 'name']).orderBy('name').execute();

describe('core plugin upgrade', () => {
  it('should import the core plugin over the record of an older version of it', async () => {
    const plugin = await getPlugin();
    const methods = await getMethods();
    await db
      .updateTable('plugin')
      .set({ version: '0.0.1', sha256hash: Buffer.from('the manifest of an older version') })
      .where('id', '=', plugin.id)
      .execute();
    await db.deleteFrom('plugin_method').where('name', '=', 'assetPersonTags').execute();

    await ctx.sut.onPluginSync();

    await expect(getPlugin()).resolves.toEqual(plugin);
    const upgraded = await getMethods();
    expect(upgraded.map(({ name }) => name)).toEqual(methods.map(({ name }) => name));
    expect(upgraded.filter(({ name }) => name !== 'assetPersonTags')).toEqual(
      methods.filter(({ name }) => name !== 'assetPersonTags'),
    );
  });
});
