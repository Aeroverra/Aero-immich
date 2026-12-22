import { CurrentPlugin } from '@extism/extism';
import {
  WorkflowChanges,
  WorkflowEventData,
  WorkflowEventPayload,
  WorkflowResponse,
  WorkflowTrigger,
} from '@immich/plugin-sdk';
import { BadRequestException, HttpException, UnauthorizedException } from '@nestjs/common';
import { join } from 'node:path';
import { DummyValue, OnEvent, OnJob } from 'src/decorators.js';
import { AlbumsAddAssetsDto, CreateAlbumDto, GetAlbumsDto } from 'src/dtos/album.dto.js';
import { BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { PluginManifestDto } from 'src/dtos/plugin-manifest.dto.js';
import { TagBulkAssetsDto, TagUpsertDto } from 'src/dtos/tag.dto.js';
import { WorkflowPreviewDto, WorkflowPreviewResponseDto } from 'src/dtos/workflow.dto.js';
import {
  BootstrapEventPriority,
  CronJob,
  DatabaseLock,
  ImmichEnvironment,
  ImmichWorker,
  JobName,
  JobStatus,
  Permission,
  QueueName,
  SystemMetadataKey,
  WorkflowResult,
  WorkflowType,
} from 'src/enum.js';
import type { ArgOf } from 'src/repositories/event.repository.js';
import type {
  WorkflowAssetPeopleUpdate,
  WorkflowPerson,
  WorkflowRepository,
} from 'src/repositories/workflow.repository.js';
import { AlbumService } from 'src/services/album.service.js';
import { AssetService } from 'src/services/asset.service.js';
import { BaseService } from 'src/services/base.service.js';
import { TagService } from 'src/services/tag.service.js';
import type { JobItem, JobOf } from 'src/types.js';
import { batched, handlePromiseError } from 'src/utils/misc.js';
import { isAllowedHost } from 'src/utils/workflow.js';

const dummy = () => {
  throw new Error(
    `Calling host functions is not allowed without setting methods[].hostFunctions=true in the plugin manifest`,
  );
};

type ExecuteOptions<T extends WorkflowType> = {
  read: (type: T) => Promise<{ authUserId: string; data: WorkflowEventData<T>; entityId?: string }>;
  write: (auth: AuthDto, changes: WorkflowChanges<T>) => Promise<void>;
};

type AssetTrigger = { userId: string; assetId: string; trigger: WorkflowTrigger };

type WorkflowForRun = NonNullable<Awaited<ReturnType<WorkflowRepository['getForWorkflowRun']>>>;
type WorkflowStepForRun = WorkflowForRun['steps'][number];

/** how many assets a manual run or a preview reads and filters at once */
const RUN_BATCH_SIZE = 500;
/** a preview stops after this long and reports what it found so far */
const PREVIEW_TIME_LIMIT_MS = 15_000;
/** how often face and person changes are looked up for the AssetPeopleChanged trigger */
const PEOPLE_CHANGE_CRON = '*/15 * * * * *';
/** of how many changed assets the people are compared and stored at once */
const PEOPLE_CHANGE_BATCH_SIZE = 1000;
/**
how many looks back the changes are read again: a statement that was still running during a look (a merge of people
with many faces, a reset of face recognition) commits rows with ids from before that look
*/
const PEOPLE_CHANGE_LOOKBACK = 8;

type HostContext = {
  allowedHosts: string[];
};

export class WorkflowExecutionService extends BaseService {
  private jwtSecret!: string;
  /** up to where the last looks for people changes went, oldest first; not set before the first look */
  private peopleChangeCheckpoints?: string[];
  /** the newest change and the number of changes of the assets of the last look, which the next one reads again */
  private peopleChangesSeen = new Map<string, string>();
  /** no workflow listened at the last look, and that is stored */
  private isPeopleChangeIdle = false;
  private isCheckingPeopleChanges = false;

  @OnEvent({ name: 'AppBootstrap', priority: BootstrapEventPriority.PluginSync, workers: [ImmichWorker.Microservices] })
  async onPluginSync() {
    await this.databaseRepository.withLock(DatabaseLock.PluginImport, async () => {
      // TODO avoid importing plugins in each worker
      // Can this use system metadata similar to geocoding?

      const { environment, resourcePaths, plugins } = this.configRepository.getEnv();
      await this.importFolder(resourcePaths.corePlugin, { force: environment === ImmichEnvironment.Development });

      if (plugins.external.allow && plugins.external.installFolder) {
        await this.importFolders(plugins.external.installFolder);
      }
    });
  }

  @OnEvent({ name: 'AppBootstrap', priority: BootstrapEventPriority.PluginLoad, workers: [ImmichWorker.Microservices] })
  async onPluginLoad() {
    this.jwtSecret = this.cryptoRepository.randomBytesAsText(32);

    const albumService = BaseService.create(AlbumService, this);
    const tagService = BaseService.create(TagService, this);

    const searchAlbums = this.wrap<[dto: GetAlbumsDto]>((authDto, ctx, args) => albumService.getAll(authDto, ...args));
    const createAlbum = this.wrap<[dto: CreateAlbumDto]>((authDto, ctx, args) => albumService.create(authDto, ...args));
    const addAssetsToAlbum = this.wrap<[id: string, dto: BulkIdsDto]>((authDto, ctx, args) =>
      albumService.addAssets(authDto, ...args),
    );
    const addAssetsToAlbums = this.wrap<[dto: AlbumsAddAssetsDto]>((authDto, ctx, args) =>
      albumService.addAssetsToAlbums(authDto, ...args),
    );
    const httpRequest = this.wrap<
      [
        url: string,
        options?: {
          method?: string;
          headers?: Record<string, string>;
          body?: string;
        },
      ]
    >(async (authDto, context, args) => {
      const hostname = new URL(args[0]).hostname;
      if (!isAllowedHost(hostname, context.allowedHosts)) {
        throw new Error('Hostname did not match any listed in methods[].allowedHosts in the plugin manifest');
      }

      const res = await fetch(...args);

      return {
        ok: res.ok,
        status: res.status,
        body: await res.text(),
      };
    });
    // the tag steps reach what the direct changes of a workflow reach, so also private assets and the locked folder.
    // The album functions keep the plain access: an album with a private asset in it is hidden as a whole
    const bulkTagAssets = this.wrap<[dto: TagBulkAssetsDto]>(async ({ user }, ctx, [dto]) => {
      const auth = this.getOwnerAuth(user.id);
      const response = await tagService.bulkTagAssets(auth, dto);
      // tagging leaves out the tags and assets it may not use without telling, and the run would be logged as
      // completed. What can be tagged is tagged first, then the run fails
      await this.requireAccess({ auth, permission: Permission.TagAsset, ids: dto.tagIds });
      await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: dto.assetIds });
      return response;
    });
    const bulkUntagAssets = this.wrap<[dto: TagBulkAssetsDto]>(({ user }, ctx, args) =>
      tagService.bulkUntagAssets(this.getOwnerAuth(user.id), ...args),
    );
    const upsertTags = this.wrap<[dto: TagUpsertDto]>((authDto, ctx, args) => tagService.upsert(authDto, ...args));

    const functions = {
      searchAlbums,
      createAlbum,
      addAssetsToAlbum,
      addAssetsToAlbums,
      httpRequest,
      bulkTagAssets,
      bulkUntagAssets,
      upsertTags,
    };

    const plugins = await this.pluginRepository.getForLoad();
    for (const { id, name, version, wasmBytes, sha256hash, methods } of plugins) {
      const isMethod = methods.some(({ hostFunctions }) => !hostFunctions);
      if (isMethod) {
        await this.loadWithoutHostFunctions({ id, name, version, wasmBytes, sha256hash });
      }

      const isMethodWithFunction = methods.some(({ hostFunctions }) => hostFunctions);
      if (!isMethodWithFunction) {
        continue;
      }

      const label = `${name}@${version}/worker`;
      const key = this.getPluginKey({ id, hostFunctions: true });
      try {
        await this.pluginRepository.load({ key, label, wasmBytes }, { runInWorker: true, functions });
        this.logger.log(`Loaded plugin with host functions: ${label}`);
      } catch (error) {
        this.logger.error(`Unable to load plugin with host functions ${label} (${id})`, error);
      }
    }
  }

  private async loadWithoutHostFunctions(plugin: {
    id: string;
    name: string;
    version: string;
    wasmBytes: Buffer;
    sha256hash: Buffer;
  }) {
    const stubs = {
      searchAlbums: dummy,
      createAlbum: dummy,
      addAssetsToAlbum: dummy,
      addAssetsToAlbums: dummy,
      httpRequest: dummy,
      bulkTagAssets: dummy,
      bulkUntagAssets: dummy,
      upsertTags: dummy,
    };

    const { id, wasmBytes, sha256hash } = plugin;
    const label = `${plugin.name}@${plugin.version}`;
    const key = this.getPluginKey({ id, hostFunctions: false });
    try {
      await this.pluginRepository.load({ key, label, wasmBytes, sha256hash }, { runInWorker: false, functions: stubs });
      this.logger.log(`Loaded plugin: ${label}`);
    } catch (error) {
      this.logger.error(`Unable to load plugin ${label} (${id})`, error);
    }
  }

  // previews run in the api worker, which does not load plugins at startup: load the plugins of the filters on first
  // use, and again when their manifest changed since
  private async ensureFiltersLoaded(steps: WorkflowStepForRun[]) {
    for (const pluginId of new Set(steps.map((step) => step.pluginId))) {
      const key = this.getPluginKey({ id: pluginId, hostFunctions: false });
      const current = await this.pluginRepository.getHash(pluginId);
      if (!current || this.pluginRepository.isLoaded(key, current.sha256hash)) {
        continue;
      }

      const [plugin] = await this.pluginRepository.getForLoad({ id: pluginId });
      if (plugin) {
        await this.loadWithoutHostFunctions(plugin);
      }
    }
  }

  private getPluginKey({ id, hostFunctions }: { id: string; hostFunctions: boolean }) {
    return id + (hostFunctions ? '/worker' : '');
  }

  private wrap<T>(fn: (authDto: AuthDto, context: HostContext, args: T) => Promise<unknown>) {
    return async (plugin: CurrentPlugin, offset: bigint) => {
      try {
        const handle = plugin.read(offset);
        if (!handle) {
          return plugin.store(
            JSON.stringify({ success: false, status: 400, message: 'Called host function without input' }),
          );
        }

        const { authToken, args } = handle.json() as { authToken: string; args: T };
        if (!authToken) {
          throw new Error('authToken is required');
        }

        const context = plugin.hostContext<HostContext>();
        const authDto = this.validate(authToken);
        const response = await fn(authDto, context, args);

        return plugin.store(JSON.stringify({ success: true, response }));
      } catch (error: Error | any) {
        if (error instanceof HttpException) {
          this.logger.error(`Plugin host exception: ${error}`);
          return plugin.store(
            JSON.stringify({ success: false, status: error.getStatus(), message: error.getResponse() }),
          );
        }

        this.logger.error(`Plugin host exception: ${error}`, error?.stack);

        return plugin.store(
          JSON.stringify({
            success: false,
            status: 500,
            message: `Internal server error: ${error}`,
          }),
        );
      }
    };
  }

  private async importFolders(installFolder: string): Promise<void> {
    try {
      const entries = await this.storageRepository.readdirWithTypes(installFolder);
      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }

        await this.importFolder(join(installFolder, entry.name));
      }
    } catch (error) {
      this.logger.error(`Failed to import plugins folder ${installFolder}:`, error);
    }
  }

  private async importFolder(folder: string, options?: { force?: boolean }) {
    try {
      const manifestPath = join(folder, 'manifest.json');
      const bytes = await this.storageRepository.readFile(manifestPath);
      const contents = bytes.toString('utf8');
      const sha256hash = this.cryptoRepository.hashSha256(contents) as Buffer;

      if (!options?.force) {
        const match = await this.pluginRepository.getByHash(sha256hash);
        if (match) {
          this.logger.log(`Plugin up to date (name=${match.name}@${match.version}, hash=${sha256hash.toString('hex')}`);
          return;
        }
      }

      const dto = JSON.parse(contents);
      const result = PluginManifestDto.schema.safeParse(dto);
      if (!result.success) {
        const issues = result.error.issues.map((issue) => `  - [${issue.path.join('.')}] ${issue.message}`).join('\n');
        this.logger.warn(`Invalid plugin manifest at ${manifestPath}:\n${issues}`);
        return;
      }
      const manifest = result.data;

      const existing = await this.pluginRepository.getByName(manifest.name);
      const wasmPath = `${folder}/${manifest.wasmPath}`;
      const wasmBytes = await this.storageRepository.readFile(wasmPath);

      const plugin = await this.pluginRepository.upsert(
        {
          // NOTE: new properties here need to be added to the on conflict clause in the repository
          enabled: true,
          name: manifest.name,
          title: manifest.title,
          description: manifest.description,
          author: manifest.author,
          version: manifest.version,
          templates: manifest.templates,
          wasmBytes,
          sha256hash,
        },
        manifest.methods,
      );

      if (existing) {
        this.logger.log(
          `Upgraded plugin ${manifest.name} (${plugin.methods.length} methods) from ${existing.version} to ${manifest.version} `,
        );
      } else {
        this.logger.log(
          `Imported plugin ${manifest.name}@${manifest.version} (${plugin.methods.length} methods) from ${folder}`,
        );
      }

      return manifest;
    } catch (error) {
      this.logger.error(`Failed to import plugin from ${folder}:`, error);
    }
  }

  private validate(authToken: string): AuthDto {
    try {
      const jwt = this.cryptoRepository.verifyJwt<{ userId: string }>(authToken, this.jwtSecret);
      if (!jwt.userId) {
        throw new UnauthorizedException('Invalid token: missing userId');
      }

      return {
        user: {
          id: jwt.userId,
        },
      } as AuthDto;
    } catch (error) {
      this.logger.error('Token validation failed:', error);
      throw new UnauthorizedException('Invalid token');
    }
  }

  private sign(userId: string) {
    return this.cryptoRepository.signJwt({ userId }, this.jwtSecret);
  }

  /** a workflow acts for its owner without a session: it also changes private assets and the locked folder */
  private getOwnerAuth(userId: string) {
    return {
      user: {
        id: userId,
      },
      session: {
        id: DummyValue.UUID,
        hasElevatedPermission: true,
        privateMode: true,
      },
    } as AuthDto;
  }

  @OnEvent({ name: 'AssetCreate' })
  onAssetCreate({ asset: { ownerId: userId, id: assetId } }: ArgOf<'AssetCreate'>) {
    return this.onAssetTrigger({ userId, assetId, trigger: WorkflowTrigger.AssetCreate });
  }

  @OnEvent({ name: 'AssetMetadataExtracted' })
  onAssetMetadataExtracted({ userId, assetId, source }: ArgOf<'AssetMetadataExtracted'>) {
    // prevent loops
    // TODO loop detection in job service directly
    if (source === 'sidecar-write') {
      return;
    }

    return this.onAssetTrigger({ userId, assetId, trigger: WorkflowTrigger.AssetMetadataExtraction });
  }

  @OnEvent({ name: 'AssetOcrExtracted' })
  onAssetOcrExtracted({ userId, assetId }: ArgOf<'AssetOcrExtracted'>) {
    return this.onAssetTrigger({ userId, assetId, trigger: WorkflowTrigger.AssetOcrExtraction });
  }

  @OnEvent({ name: 'AssetTag' })
  onAssetTagged({ assetId, userId }: ArgOf<'AssetTag'>) {
    return this.onAssetTrigger({ userId, assetId, trigger: WorkflowTrigger.AssetTagged });
  }

  @OnEvent({ name: 'ConfigInit', workers: [ImmichWorker.Microservices] })
  async onConfigInit() {
    // only one microservices worker looks for people changes
    if (await this.databaseRepository.tryLock(DatabaseLock.WorkflowPeopleChange)) {
      this.cronRepository.create({
        name: CronJob.WorkflowPeopleChange,
        expression: PEOPLE_CHANGE_CRON,
        onTick: () => handlePromiseError(this.handlePeopleChanges(), this.logger),
      });
    }
  }

  /**
  Queues the AssetPeopleChanged workflows for the assets that got a person or lost one since the last look. Every way
  a person gets into or out of an asset (face recognition, the people and face endpoints, merges, imports) ends in
  asset_face, asset_face_audit or person_audit rows with time ordered ids, so those are read instead of hooking each
  of them. They only tell where to look: a face without a person, a second face of someone or a tag change touch the
  same rows. The people of each of those assets are compared with the people its workflows last heard about
  (workflow_asset_person), and only an asset with someone added or removed gets a run, which is told who. That also
  keeps a workflow that tags from starting itself again.
  */
  async handlePeopleChanges() {
    if (this.isCheckingPeopleChanges) {
      return;
    }

    this.isCheckingPeopleChanges = true;
    try {
      const workflows = await this.workflowRepository.getEnabledByTrigger(WorkflowTrigger.AssetPeopleChanged);
      if (workflows.length === 0) {
        await this.pausePeopleChanges();
        return;
      }

      this.isPeopleChangeIdle = false;
      const untilId = await this.workflowRepository.getPeopleChangeCheckpoint();
      if (!this.peopleChangeCheckpoints) {
        const state = await this.systemMetadataRepository.get(SystemMetadataKey.WorkflowPeopleChangeState);
        if (!state?.checkpoint || state.idle) {
          // the first workflow with the trigger, or the first one after a time without: the changes made meanwhile
          // were not followed and are not its business, so it starts from the people that are in the assets now
          await this.workflowRepository.resetAssetPeople();
          await this.systemMetadataRepository.set(SystemMetadataKey.WorkflowPeopleChangeState, { checkpoint: untilId });
          this.peopleChangeCheckpoints = [untilId];
          this.peopleChangesSeen = new Map();
          return;
        }

        // after a restart: continue where the previous process stopped
        this.peopleChangeCheckpoints = [state.checkpoint];
      }

      const workflowIds = new Map<string, string[]>();
      for (const { id, ownerId } of workflows) {
        workflowIds.set(ownerId, [...(workflowIds.get(ownerId) ?? []), id]);
      }

      // the assets of every user are looked at, also of the ones without such a workflow: the stored people have to
      // stay true for the day they make one
      const [afterId] = this.peopleChangeCheckpoints;
      const changes = await this.workflowRepository.getAssetsWithPeopleChanges({ afterId, untilId });

      const seen = new Map<string, string>();
      const assetIds: string[] = [];
      for (const { assetId, lastChangeId, changes: count } of changes) {
        const signature = `${lastChangeId}:${count}`;
        seen.set(assetId, signature);
        // an earlier look already compared the people of the asset after exactly these changes
        if (this.peopleChangesSeen.get(assetId) !== signature) {
          assetIds.push(assetId);
        }
      }

      let queued = 0;
      for (let i = 0; i < assetIds.length; i += PEOPLE_CHANGE_BATCH_SIZE) {
        const assets = await this.workflowRepository.getAssetPeopleChanges(
          assetIds.slice(i, i + PEOPLE_CHANGE_BATCH_SIZE),
        );
        const jobs: JobItem[] = [];
        const updates: WorkflowAssetPeopleUpdate[] = [];
        for (const { assetId, ownerId, isActive, people, previous } of assets) {
          const before = new Map(previous.map((person) => [person.id, person]));
          const now = new Set(people.map(({ id }) => id));
          const peopleAdded = people.filter(({ id }) => !before.has(id));
          const peopleRemoved = previous.filter(({ id }) => !now.has(id)).map(({ id, name }) => ({ id, name }));
          // a new name is stored without telling anyone: the people of the asset are the same
          const renamed = people.filter(({ id, name }) => before.has(id) && before.get(id)!.storedName !== name);
          if (peopleAdded.length + peopleRemoved.length + renamed.length === 0) {
            continue;
          }

          updates.push({ assetId, upsert: [...peopleAdded, ...renamed], remove: peopleRemoved.map(({ id }) => id) });

          // what changes in the trash or in a hidden asset is stored, and is no news when the asset comes back
          if (!isActive || peopleAdded.length + peopleRemoved.length === 0) {
            continue;
          }

          for (const workflowId of workflowIds.get(ownerId) ?? []) {
            jobs.push({
              name: JobName.WorkflowAssetTrigger,
              data: { workflowId, assetId, trigger: WorkflowTrigger.AssetPeopleChanged, peopleAdded, peopleRemoved },
            });
          }
        }

        // queued before the people are stored: when the server stops in between, the next look finds the same
        // changes and queues them again, instead of never telling the workflows
        if (jobs.length > 0) {
          await this.jobRepository.queueAll(jobs);
        }
        await this.workflowRepository.updateAssetPeople(updates);
        queued += jobs.length;
      }

      this.peopleChangesSeen = seen;
      this.peopleChangeCheckpoints.push(untilId);
      if (this.peopleChangeCheckpoints.length > PEOPLE_CHANGE_LOOKBACK) {
        this.peopleChangeCheckpoints.shift();
      }

      if (assetIds.length > 0) {
        // where the next look starts, also after a restart; without changes there is nothing new to remember
        await this.systemMetadataRepository.set(SystemMetadataKey.WorkflowPeopleChangeState, {
          checkpoint: this.peopleChangeCheckpoints[0],
        });
      }

      if (queued > 0) {
        this.logger.debug(`People changed in assets, queued ${queued} workflow run(s)`);
      }
    } finally {
      this.isCheckingPeopleChanges = false;
    }
  }

  /** without a workflow that listens the people changes are not followed; that is stored, so the next one starts fresh */
  private async pausePeopleChanges() {
    if (this.isPeopleChangeIdle) {
      return;
    }

    const state = await this.systemMetadataRepository.get(SystemMetadataKey.WorkflowPeopleChangeState);
    if (!state?.idle) {
      await this.systemMetadataRepository.set(SystemMetadataKey.WorkflowPeopleChangeState, { ...state, idle: true });
    }

    this.isPeopleChangeIdle = true;
    this.peopleChangeCheckpoints = undefined;
    this.peopleChangesSeen = new Map();
  }

  /**
  An AssetPeopleChanged workflow is told who was added to the asset and who was removed. A run that no people change
  started (a manual run over existing assets, a preview) counts everyone in the asset as added.
  */
  private withPeopleChange<T extends { people: WorkflowPerson[] }>(
    asset: T,
    trigger: WorkflowTrigger,
    change?: { peopleAdded?: WorkflowPerson[]; peopleRemoved?: WorkflowPerson[] },
  ) {
    if (trigger !== WorkflowTrigger.AssetPeopleChanged) {
      return asset;
    }

    return { ...asset, peopleAdded: change?.peopleAdded ?? asset.people, peopleRemoved: change?.peopleRemoved ?? [] };
  }

  private async onAssetTrigger({ userId, assetId, trigger }: AssetTrigger) {
    const items = await this.workflowRepository.search({ userId, trigger });
    await this.jobRepository.queueAll(
      items.map((workflow) => ({
        name: JobName.WorkflowAssetTrigger,
        data: { workflowId: workflow.id, assetId, trigger },
      })),
    );
  }

  @OnJob({ name: JobName.WorkflowRunQueueAll, queue: QueueName.Workflow })
  async handleWorkflowRun({ workflowId, runId }: JobOf<JobName.WorkflowRunQueueAll>): Promise<JobStatus> {
    const workflow = await this.workflowRepository.getForWorkflowRun(workflowId, { includeDisabled: true });
    if (!workflow) {
      return JobStatus.Skipped;
    }

    let total = 0;
    for await (const assets of batched(this.workflowRepository.streamForRun(workflow.ownerId), RUN_BATCH_SIZE)) {
      const assetIds = await this.filterAssets(
        workflow,
        assets.map(({ id }) => id),
      );
      await this.jobRepository.queueAll(
        assetIds.map((assetId) => ({
          name: JobName.WorkflowAssetTrigger,
          data: { workflowId, assetId, trigger: workflow.trigger, manualRunId: runId },
        })),
      );
      total += assetIds.length;
    }

    this.logger.log(`Workflow ${workflowId} run ${runId}: queued ${total} asset(s)`);
    return JobStatus.Success;
  }

  /** checks the leading filters of a workflow against the assets a manual run goes through, without changing them */
  async preview(workflowId: string, { limit }: WorkflowPreviewDto): Promise<WorkflowPreviewResponseDto> {
    const workflow = await this.workflowRepository.getForWorkflowRun(workflowId, { includeDisabled: true });
    if (!workflow) {
      throw new BadRequestException('Workflow not found');
    }

    const filters = this.getLeadingFilters(workflow.steps);
    await this.ensureFiltersLoaded(filters);

    const total = await this.workflowRepository.getRunAssetCount(workflow.ownerId);
    const deadline = Date.now() + PREVIEW_TIME_LIMIT_MS;
    const assetIds: string[] = [];
    let scanned = 0;
    let matched = 0;
    let complete = true;

    for await (const assets of batched(this.workflowRepository.streamForRun(workflow.ownerId), RUN_BATCH_SIZE)) {
      const matches = await this.filterAssets(
        workflow,
        assets.map(({ id }) => id),
      );
      scanned += assets.length;
      matched += matches.length;
      assetIds.push(...matches.slice(0, Math.max(0, limit - assetIds.length)));

      if (filters.length === 0) {
        // without filters every asset matches, so there is nothing left to check
        scanned = total;
        matched = total;
        break;
      }

      if (Date.now() > deadline) {
        complete = false;
        break;
      }
    }

    return { total, scanned, matched, complete, filters: filters.length, assetIds };
  }

  /** the filter steps at the start of a workflow, which can be checked without side effects */
  private getLeadingFilters(steps: WorkflowStepForRun[]) {
    const filters: WorkflowStepForRun[] = [];
    for (const step of steps) {
      if (step.methodName.startsWith('noop')) {
        continue;
      }

      if (step.hostFunctions || !step.uiHints?.includes('Filter')) {
        break;
      }

      filters.push(step);
    }

    return filters;
  }

  /** returns the assets that pass the leading filters of the workflow, in the given order */
  private async filterAssets(workflow: WorkflowForRun, assetIds: string[]) {
    const filters = this.getLeadingFilters(workflow.steps);
    if (filters.length === 0 || assetIds.length === 0) {
      return assetIds;
    }

    const type = this.getWorkflowType(workflow);
    if (!type) {
      throw new Error('Unable to infer workflow event type from steps');
    }

    const assets = await this.workflowRepository.getForAssetsV1(assetIds, workflow.trigger);
    const matches = new Set<string>();

    for (const asset of assets) {
      let isMatch = true;
      for (const step of filters) {
        const payload: WorkflowEventPayload<WorkflowType> = {
          trigger: workflow.trigger,
          type,
          config: step.config ?? {},
          workflow: { id: workflow.id, authToken: '', stepId: step.id },
          data: { asset: this.withPeopleChange(asset, workflow.trigger) } as any,
        };
        const result = await this.pluginRepository.callMethod<WorkflowResponse<WorkflowType>>(
          { pluginKey: this.getPluginKey({ id: step.pluginId, hostFunctions: false }), methodName: step.methodName },
          payload,
          { allowedHosts: [] } satisfies HostContext,
        );

        if (result?.workflow?.continue === false) {
          isMatch = false;
          break;
        }
      }

      if (isMatch) {
        matches.add(asset.id);
      }
    }

    return assetIds.filter((id) => matches.has(id));
  }

  private getWorkflowType(workflow: WorkflowForRun) {
    // TODO infer from steps
    for (const targetType of Object.values(WorkflowType)) {
      const isMissing = workflow.steps.some((step) => !step.types.includes(targetType));
      if (!isMissing) {
        return targetType;
      }
    }
  }

  @OnJob({ name: JobName.WorkflowAssetTrigger, queue: QueueName.Workflow })
  handleAssetTrigger({
    workflowId,
    assetId,
    trigger,
    manualRunId,
    peopleAdded,
    peopleRemoved,
  }: JobOf<JobName.WorkflowAssetTrigger>) {
    return this.execute(workflowId, { manualRunId }, (type) => {
      const assetService = BaseService.create(AssetService, this);
      const peopleChange = manualRunId ? undefined : { peopleAdded, peopleRemoved };

      switch (type) {
        case WorkflowType.AssetV1: {
          return {
            read: async () => {
              const asset = await this.workflowRepository.getForAssetV1(assetId, trigger);
              return {
                data: { asset: this.withPeopleChange(asset, trigger, peopleChange) } as any,
                authUserId: asset.ownerId,
                entityId: asset.id,
              };
            },
            write: async (auth, changes) => {
              const asset = changes.asset;
              if (!asset) {
                return;
              }

              await assetService.update(auth, assetId, {
                isFavorite: asset.isFavorite,
                visibility: asset.visibility,
                dateTimeOriginal: asset.exifInfo?.dateTimeOriginal ?? undefined,
                // TODO allow setting to null
                longitude: asset.exifInfo?.longitude ?? undefined,
                // TODO allow setting to null
                latitude: asset.exifInfo?.latitude ?? undefined,
                // TODO allow setting to null
                description: asset.exifInfo?.description ?? undefined,
                rating: asset.exifInfo?.rating,

                // TODO add to update dto
                // make: asset.exifInfo?.make,
                // model: asset.exifInfo?.model,
                // city: asset.exifInfo?.city,
                // state: asset.exifInfo?.state,
                // country: asset.exifInfo?.country,
                // lensModel: asset.exifInfo?.lensModel,
                // fNumber: asset.exifInfo?.fNumber,
                // fps: asset.exifInfo?.fps,
                // iso: asset.exifInfo?.iso,
              });
            },
          } satisfies ExecuteOptions<typeof type>;
        }
      }
    });
  }

  private async execute<T extends WorkflowType>(
    workflowId: string,
    { manualRunId }: { manualRunId?: string },
    getHandler: (type: T) => ExecuteOptions<T> | undefined,
  ) {
    // a manual run is started on purpose, so it also runs a workflow that is disabled
    const workflow = await this.workflowRepository.getForWorkflowRun(workflowId, { includeDisabled: !!manualRunId });
    if (!workflow) {
      return;
    }

    const type = this.getWorkflowType(workflow) as T | undefined;
    if (!type) {
      throw new Error('Unable to infer workflow event type from steps');
    }

    const handler = getHandler(type);
    if (!handler) {
      this.logger.error(`Misconfigured workflow ${workflowId}: no handler for type ${type}`);
      return;
    }

    const { read, write } = handler;
    const readResult = await read(type);
    let data = readResult.data;
    const runId = manualRunId ?? crypto.randomUUID();
    const isManual = !!manualRunId;

    for (const step of workflow.steps) {
      try {
        const payload: WorkflowEventPayload<typeof type> = {
          trigger: workflow.trigger,
          type,
          config: step.config ?? {},
          workflow: {
            id: workflowId,
            authToken: this.sign(readResult.authUserId),
            stepId: step.id,
          },
          data,
        };

        const context: HostContext = {
          allowedHosts: step.allowedHosts,
        };

        if (step.methodName.startsWith('noop')) {
          continue;
        }

        const result = await this.pluginRepository.callMethod<WorkflowResponse<T>>(
          {
            pluginKey: this.getPluginKey({ id: step.pluginId, hostFunctions: step.hostFunctions }),
            methodName: step.methodName,
          },
          payload,
          context,
        );
        if (result?.changes) {
          await write(this.getOwnerAuth(readResult.authUserId), result.changes);
          ({ data } = await read(type));
        }

        if (result?.config) {
          await this.workflowRepository.updateStep(step.id, { config: result.config });
        }

        const shouldContinue = result?.workflow?.continue ?? true;
        if (!shouldContinue) {
          if (workflow.logging) {
            await this.workflowRepository.log({
              workflowId,
              result: WorkflowResult.Halted,
              workflowStepId: step.id,
              triggerDataId: readResult.entityId,
              runId,
              isManual,
            });
          }

          this.logger.debug(`Workflow ${workflowId} run ${runId} stopped on step ${step.id}`);
          return;
        }
      } catch (error) {
        this.logger.error(`Error executing workflow ${workflowId} run ${runId}:`, error);

        if (workflow.logging) {
          await this.workflowRepository.log({
            workflowId,
            result: WorkflowResult.Error,
            workflowStepId: step.id,
            triggerDataId: readResult.entityId,
            runId,
            isManual,
          });
        }

        return JobStatus.Failed;
      }
    }

    if (workflow.logging) {
      await this.workflowRepository.log({
        workflowId,
        result: WorkflowResult.Completed,
        triggerDataId: readResult.entityId,
        runId,
        isManual,
      });
    }

    this.logger.debug(`Workflow ${workflowId} run ${runId} executed successfully`);
  }
}
