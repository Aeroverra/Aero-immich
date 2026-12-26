import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Insertable, Selectable } from 'kysely';
import { join } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { OnJob } from 'src/decorators.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  PersonSuggestionAnswerDto,
  PersonSuggestionAnswersSearchDto,
  PersonSuggestionCreateDto,
  PersonSuggestionFaceDto,
  PersonSuggestionResponseDto,
  PersonSuggestionSearchDto,
  PersonSuggestionStatisticsDto,
  PersonSuggestionStatisticsResponseDto,
  PersonSuggestionsResponseDto,
} from 'src/dtos/person-suggestion.dto.js';
import { mapPerson } from 'src/dtos/person.dto.js';
import {
  JobName,
  JobStatus,
  Permission,
  PersonSuggestionKind,
  PersonSuggestionSource,
  PersonSuggestionStatus,
  PetSpecies,
  QueueName,
  StorageFolder,
} from 'src/enum.js';
import { SuggestionCandidate, SuggestionPair } from 'src/repositories/person-suggestion.repository.js';
import { Resource } from 'src/resource-paths.js';
import { PersonSuggestionTable, PersonSuggestionUndo } from 'src/schema/tables/person-suggestion.table.js';
import { BaseService } from 'src/services/base.service.js';
import { generateFaceThumbnail } from 'src/services/media.service.js';
import type { JobOf } from 'src/types.js';
import { toPrivateScope } from 'src/utils/access.js';
import { asDateString } from 'src/utils/date.js';
import { mimeTypes } from 'src/utils/mime-types.js';
import { isPersonSuggestionsEnabled } from 'src/utils/misc.js';
import {
  NeighborFace,
  PERSON_SUGGESTION,
  getAnswerWeights,
  getFaceMatchScore,
  getSuggestionClass,
  getSuggestionPriority,
  getSuggestionScore,
  pickTargets,
} from 'src/utils/person-suggestion.js';

type Suggestion = Selectable<PersonSuggestionTable>;

type ScoredPair = {
  kind: PersonSuggestionKind;
  personGroupId?: string;
  faceId?: string;
  targetPersonGroupId: string;
  centroid: number;
  faceMatch: number;
  score: number;
};

const DAY = 24 * 60 * 60 * 1000;

/**
When the questions were last worked out for everyone. Facial recognition queues the work every time its queue
drains, which during an import is every few minutes; the work is redone at most once an hour then.
*/
const lastQueueAll = { at: 0 };
const QUEUE_ALL_INTERVAL = 60 * 60 * 1000;

/** The same key for a pair whichever way round two people were compared */
const getPairKey = (pair: { personGroupId?: string | null; faceId?: string | null; targetPersonGroupId: string }) => {
  if (pair.faceId) {
    return `face:${pair.faceId}:${pair.targetPersonGroupId}`;
  }

  if (pair.personGroupId) {
    const [first, second] = [pair.personGroupId, pair.targetPersonGroupId].toSorted();
    return `person:${first}:${second}`;
  }

  return null;
};

const toPair = ({ personGroupId, faceId, targetPersonGroupId }: ScoredPair): SuggestionPair =>
  faceId ? { faceId, targetPersonGroupId } : { personGroupId: personGroupId!, targetPersonGroupId };

const mapFace = (face: { id: string; assetId: string; updatedAt: Date | string; fileCreatedAt: Date | string }) =>
  ({
    id: face.id,
    assetId: face.assetId,
    takenAt: new Date(face.fileCreatedAt).toISOString(),
    updatedAt: new Date(face.updatedAt).toISOString(),
  }) satisfies PersonSuggestionFaceDto;

@Injectable()
export class PersonSuggestionService extends BaseService {
  async getAll(
    auth: AuthDto,
    { page, size, personId }: PersonSuggestionSearchDto,
  ): Promise<PersonSuggestionsResponseDto> {
    const scope = toPrivateScope(auth);
    const [suggestions, total] = await Promise.all([
      this.personSuggestionRepository.getPending(scope, {
        take: size + 1,
        skip: (page - 1) * size,
        personGroupId: personId,
      }),
      this.personSuggestionRepository.getPendingCount(scope, personId),
    ]);

    return {
      total,
      hasNextPage: suggestions.length > size,
      suggestions: await Promise.all(
        suggestions.slice(0, size).map((suggestion) => this.mapSuggestion(auth, suggestion)),
      ),
    };
  }

  async getStatistics(
    auth: AuthDto,
    { personId }: PersonSuggestionStatisticsDto = {},
  ): Promise<PersonSuggestionStatisticsResponseDto> {
    return { pending: await this.personSuggestionRepository.getPendingCount(toPrivateScope(auth), personId) };
  }

  async getAnswers(auth: AuthDto, { size }: PersonSuggestionAnswersSearchDto): Promise<PersonSuggestionResponseDto[]> {
    const suggestions = await this.personSuggestionRepository.getAnswered(auth.user.id, size);
    return Promise.all(suggestions.map((suggestion) => this.mapSuggestion(auth, suggestion, 4)));
  }

  async create(auth: AuthDto, dto: PersonSuggestionCreateDto): Promise<PersonSuggestionResponseDto> {
    const ownerId = auth.user.id;
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonRead,
      ids: [{ personGroupId: dto.targetPersonId, ownerId }],
    });
    let target = await this.personRepository.getByGroupId({ ownerId, personGroupId: dto.targetPersonId });
    if (!target) {
      throw new BadRequestException('Person not found');
    }

    let pair: SuggestionPair;
    if (dto.personId) {
      if (dto.personId === dto.targetPersonId) {
        throw new BadRequestException('A person cannot be compared with itself');
      }

      await this.requirePersonAccess({
        auth,
        permission: Permission.PersonRead,
        ids: [{ personGroupId: dto.personId, ownerId }],
      });
      let candidate = await this.personRepository.getByGroupId({ ownerId, personGroupId: dto.personId });
      if (!candidate) {
        throw new BadRequestException('Person not found');
      }

      if (candidate.name && target.name) {
        throw new BadRequestException('Both people already have a name');
      }

      // the one without a name is the one the question is about
      if (candidate.name) {
        [candidate, target] = [target, candidate];
      }

      this.requireSameKind(candidate, target);
      pair = { personGroupId: candidate.personGroupId, targetPersonGroupId: target.personGroupId };
    } else {
      const faceId = dto.faceId!;
      await this.requireAccess({ auth, permission: Permission.PersonReassign, ids: [faceId] });
      const face = await this.personRepository.getFaceById(faceId, { viewingUserId: ownerId });
      if (face.personGroupId === target.personGroupId) {
        throw new BadRequestException('The face already belongs to the person');
      }

      if (face.species) {
        this.requireSameKind(face, target);
      }

      pair = { faceId, targetPersonGroupId: target.personGroupId };
    }

    const existing = await this.personSuggestionRepository.getByPair(ownerId, pair);
    if (existing) {
      return this.mapSuggestion(auth, existing);
    }

    const kind = target.name ? PersonSuggestionKind.Named : PersonSuggestionKind.Unnamed;
    const score = dto.score ?? 0.5;
    const [statistics, outcomes] = await Promise.all([
      this.personSuggestionRepository.getCandidateStatistics(
        ownerId,
        pair.personGroupId ? [pair.personGroupId, pair.targetPersonGroupId] : [pair.targetPersonGroupId],
        pair.faceId ? [pair.faceId] : [],
      ),
      this.personSuggestionRepository.getAnswerOutcomes(ownerId),
    ]);
    const candidate = statistics.find(({ id }) => id === (pair.personGroupId ?? pair.faceId));
    const targetAssets = statistics.find(({ id }) => id === pair.targetPersonGroupId)?.assets ?? 0;
    const suggestion = await this.personSuggestionRepository.create({
      ownerId,
      kind,
      source: PersonSuggestionSource.Api,
      ...pair,
      score,
      priority: getSuggestionPriority({
        score,
        weight: getAnswerWeights(outcomes)[getSuggestionClass(kind, !!pair.faceId)],
        assets: candidate?.assets ?? 1,
        targetAssets,
        days: candidate?.days ?? 1,
        latest: candidate?.latest ?? null,
      }),
    });

    return this.mapSuggestion(auth, suggestion);
  }

  async refresh(auth: AuthDto): Promise<void> {
    await this.jobRepository.queue({ name: JobName.PersonSuggestions, data: { userId: auth.user.id } });
  }

  async answer(auth: AuthDto, id: string, dto: PersonSuggestionAnswerDto): Promise<PersonSuggestionResponseDto> {
    const suggestion = await this.findOrFail(auth, id);
    if (suggestion.status !== PersonSuggestionStatus.Pending) {
      throw new BadRequestException('This question was already answered');
    }

    if (dto.answer !== PersonSuggestionStatus.Same) {
      const updated = await this.personSuggestionRepository.update(id, {
        status: dto.answer,
        answeredAt: new Date(),
        undo: null,
      });
      return this.mapSuggestion(auth, updated);
    }

    const updated = await this.answerSame(auth, suggestion, dto.name);
    // a person answered to be the target is merged into it and gone
    await this.sendPeopleChanged(auth, suggestion, suggestion.personGroupId ?? undefined);
    return this.mapSuggestion(auth, updated);
  }

  async undoAnswer(auth: AuthDto, id: string): Promise<PersonSuggestionResponseDto> {
    const suggestion = await this.findOrFail(auth, id);
    if (suggestion.status === PersonSuggestionStatus.Pending) {
      throw new BadRequestException('This question has no answer to take back');
    }

    if (suggestion.status === PersonSuggestionStatus.Same) {
      await this.undoSame(auth, suggestion);
      await this.sendPeopleChanged(auth, suggestion);
    }

    const updated = await this.personSuggestionRepository.update(id, {
      status: PersonSuggestionStatus.Pending,
      answeredAt: null,
      undo: null,
      ...(suggestion.status === PersonSuggestionStatus.Same &&
        !suggestion.faceId && { personGroupId: suggestion.undo!.personGroupId }),
    });

    return this.mapSuggestion(auth, updated);
  }

  /**
  A face cut out of its picture, for showing it in a question. The image library only writes files, so the cut goes
  to a file of its own that is read back and removed; clients cache the result.
  */
  async getFaceThumbnail(
    auth: AuthDto,
    id: string,
  ): Promise<{ data: Buffer; contentType: string; isPrivate: boolean }> {
    const face = await this.personSuggestionRepository.getFaceForCrop(id);
    // a whole-asset mark has no face to cut out
    if (!face || face.ownerId !== auth.user.id || face.isWholeAsset) {
      throw new NotFoundException('Face not found');
    }

    if (!(await this.personSuggestionRepository.isAssetInScope(toPrivateScope(auth), face.assetId))) {
      throw new NotFoundException('Face not found');
    }

    const config = await this.getConfig({ withCache: true });
    const path = join(
      StorageCore.getFolderLocation(StorageFolder.Thumbnails, auth.user.id),
      '.face-cuts',
      `${this.cryptoRepository.randomUUID()}.${config.image.thumbnail.format}`,
    );
    try {
      const repositories = {
        mediaRepository: this.mediaRepository,
        storageCore: this.storageCore,
        logger: this.logger,
      };
      if (!(await generateFaceThumbnail(repositories, config, face, path, { fromPreview: true }))) {
        throw new NotFoundException('Face not found');
      }

      const data = await this.storageRepository.readFile(path);
      return { data, contentType: mimeTypes.lookup(path), isPrivate: face.isPrivate };
    } finally {
      try {
        await this.storageRepository.unlink(path);
      } catch (error) {
        this.logger.debug(`Unable to remove the face cut ${path}: ${error}`);
      }
    }
  }

  @OnJob({ name: JobName.PersonSuggestionsQueueAll, queue: QueueName.FacialRecognition })
  async handleQueueSuggestions({ force }: JobOf<JobName.PersonSuggestionsQueueAll> = {}): Promise<JobStatus> {
    const { machineLearning } = await this.getConfig({ withCache: false });
    if (!isPersonSuggestionsEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    if (!force && Date.now() - lastQueueAll.at < QUEUE_ALL_INTERVAL) {
      this.logger.debug('Skipping person suggestions, they were worked out less than an hour ago');
      return JobStatus.Skipped;
    }

    lastQueueAll.at = Date.now();

    const users = await this.userRepository.getList({ withDeleted: false });
    await this.jobRepository.queueAll(
      users.map((user) => ({ name: JobName.PersonSuggestions, data: { userId: user.id } }) as const),
    );

    return JobStatus.Success;
  }

  /**
  Works out what to ask a user: unnamed people and faces without a person that may be a named person, and pairs of
  unnamed people that may be one. Pairs the user already answered are never asked again; questions that no longer
  hold are dropped, and the rest are ranked by what an answer is worth.
  */
  @OnJob({ name: JobName.PersonSuggestions, queue: QueueName.FacialRecognition })
  async handleSuggestions({ userId }: JobOf<JobName.PersonSuggestions>): Promise<JobStatus> {
    const { machineLearning } = await this.getConfig({ withCache: true });
    if (!isPersonSuggestionsEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    const { minScore } = machineLearning.personSuggestions;
    await this.personSuggestionRepository.reopenSkipped(
      userId,
      new Date(Date.now() - PERSON_SUGGESTION.skippedDays * DAY),
    );

    const existing = await this.personSuggestionRepository.getAll(userId);
    const typicalNorm = await this.personSuggestionRepository.getTypicalFaceNorm(userId);
    const found = typicalNorm
      ? await this.findPairs(userId, typicalNorm * PERSON_SUGGESTION.minNormShare, minScore, existing)
      : [];

    await this.saveSuggestions(userId, found, existing);
    this.logger.debug(`Found ${found.length} people suggestions for user ${userId}`);

    return JobStatus.Success;
  }

  private async findPairs(userId: string, minNorm: number, minScore: number, existing: Suggestion[]) {
    const { minFaceSize, shortlist } = PERSON_SUGGESTION;
    const [personRows, faceRows] = await Promise.all([
      this.personSuggestionRepository.getPersonSimilarities(userId, { minNorm, minSimilarity: shortlist }),
      this.personSuggestionRepository.getFaceSimilarities(userId, { minNorm, minFaceSize, minSimilarity: shortlist }),
    ]);

    // pairs the user answered are never asked again, whichever way round
    const answered = new Set(
      existing
        .filter(({ status }) => status !== PersonSuggestionStatus.Pending)
        .map((suggestion) => getPairKey(suggestion))
        .filter((key) => key !== null),
    );

    type Pair = Omit<ScoredPair, 'faceMatch' | 'score'> & { targetFaces: number };
    const pairs: Pair[] = [];
    for (const row of personRows) {
      const centroid = row.similarity;
      if (row.isNamed) {
        pairs.push({
          kind: PersonSuggestionKind.Named,
          personGroupId: row.personGroupId,
          targetPersonGroupId: row.targetPersonGroupId,
          centroid,
          targetFaces: row.targetFaces,
        });
      } else {
        // two unnamed people are compared both ways round, from the faces of each
        pairs.push(
          {
            kind: PersonSuggestionKind.Unnamed,
            personGroupId: row.personGroupId,
            targetPersonGroupId: row.targetPersonGroupId,
            centroid,
            targetFaces: row.targetFaces,
          },
          {
            kind: PersonSuggestionKind.Unnamed,
            personGroupId: row.targetPersonGroupId,
            targetPersonGroupId: row.personGroupId,
            centroid,
            targetFaces: row.faces,
          },
        );
      }
    }

    for (const row of faceRows) {
      pairs.push({
        kind: PersonSuggestionKind.Named,
        faceId: row.faceId,
        targetPersonGroupId: row.targetPersonGroupId,
        centroid: row.similarity,
        targetFaces: row.targetFaces,
      });
    }

    const open = pairs.filter((pair) => !answered.has(getPairKey(pair)!));
    if (open.length === 0) {
      return [];
    }

    // the faces each candidate is judged by: a few of each unnamed person spread over time, or the face itself
    const personGroupIds = [...new Set(open.flatMap((pair) => pair.personGroupId ?? []))];
    const spread = await this.personSuggestionRepository.getSpreadFaceIds(
      userId,
      personGroupIds,
      { minNorm, minFaceSize },
      PERSON_SUGGESTION.facesPerPerson,
    );
    const facesByPerson = new Map<string, string[]>();
    for (const { id, personGroupId } of spread) {
      facesByPerson.set(personGroupId, [...(facesByPerson.get(personGroupId) ?? []), id]);
    }

    const queryFaceIds = [...new Set([...spread.map(({ id }) => id), ...open.flatMap((pair) => pair.faceId ?? [])])];
    const neighbors = new Map<string, NeighborFace[]>();
    for (let index = 0; index < queryFaceIds.length; index += 64) {
      const rows = await this.personSuggestionRepository.getNearestPersonFaces(
        userId,
        queryFaceIds.slice(index, index + 64),
        { minNorm },
        PERSON_SUGGESTION.neighbors,
      );
      for (const { faceId, ...neighbor } of rows) {
        neighbors.set(faceId, [...(neighbors.get(faceId) ?? []), { ...neighbor, similarity: neighbor.similarity }]);
      }
    }

    const scored: ScoredPair[] = [];
    for (const pair of open) {
      const faceIds = pair.faceId ? [pair.faceId] : (facesByPerson.get(pair.personGroupId!) ?? []);
      if (faceIds.length === 0) {
        continue;
      }

      // a candidate's own faces are not matches
      const nearest = faceIds.map((faceId) =>
        (neighbors.get(faceId) ?? [])
          .filter((neighbor) => neighbor.personGroupId !== pair.personGroupId)
          .toSorted((a, b) => b.similarity - a.similarity),
      );
      const faceMatch = getFaceMatchScore(nearest, pair.targetPersonGroupId, pair.targetFaces);
      scored.push({
        ...pair,
        faceMatch,
        score: getSuggestionScore({ faceMatch, centroid: pair.centroid, sharedAssetShare: 0 }),
      });
    }

    // two unnamed people judged both ways round count as one pair, with the mean of both
    const combined = new Map<string, ScoredPair>();
    for (const pair of scored) {
      const key = getPairKey(pair)!;
      const other = combined.get(key);
      if (other && pair.kind === PersonSuggestionKind.Unnamed) {
        const faceMatch = (other.faceMatch + pair.faceMatch) / 2;
        combined.set(key, { ...other, faceMatch, score: (other.score + pair.score) / 2 });
      } else {
        combined.set(key, pair);
      }
    }

    // the shared-photo penalty only lowers a score, so only pairs that could still make it are looked at
    const likely = combined
      .values()
      .filter((pair) => pair.score >= minScore)
      .toArray();
    const shares = await this.personSuggestionRepository.getSharedAssetShares(
      userId,
      likely.map((pair) => toPair(pair)),
    );
    const shareByPair = new Map(
      shares.map(({ candidateId, targetId, share }) => [`${candidateId}:${targetId}`, share]),
    );
    const final = likely
      .map((pair) => {
        const candidateId = pair.faceId ?? pair.personGroupId!;
        const reverse = pair.kind === PersonSuggestionKind.Unnamed ? `${pair.targetPersonGroupId}:${candidateId}` : '';
        const sharedAssetShare =
          shareByPair.get(`${candidateId}:${pair.targetPersonGroupId}`) ?? shareByPair.get(reverse) ?? 0;
        return {
          ...pair,
          score: getSuggestionScore({ faceMatch: pair.faceMatch, centroid: pair.centroid, sharedAssetShare }),
        };
      })
      .filter((pair) => pair.score >= minScore);

    // per candidate: the best named person and a close runner-up (look-alikes), and the best unnamed one
    const byCandidate = new Map<string, ScoredPair[]>();
    for (const pair of final) {
      const key = `${pair.kind}:${pair.faceId ?? pair.personGroupId}`;
      byCandidate.set(key, [...(byCandidate.get(key) ?? []), pair]);
    }

    const picked: ScoredPair[] = [];
    for (const [key, candidatePairs] of byCandidate) {
      const targets = pickTargets(candidatePairs);
      picked.push(...(key.startsWith(PersonSuggestionKind.Named) ? targets : targets.slice(0, 1)));
    }

    return picked;
  }

  private async saveSuggestions(userId: string, found: ScoredPair[], existing: Suggestion[]) {
    // questions that came in through the API are ranked the same way, with their own score
    const fromApi = existing.filter(
      ({ status, source }) => status === PersonSuggestionStatus.Pending && source === PersonSuggestionSource.Api,
    );
    const personGroupIds = new Set<string>();
    const faceIds = new Set<string>();
    for (const pair of [...found, ...fromApi]) {
      if (pair.faceId) {
        faceIds.add(pair.faceId);
      } else if (pair.personGroupId) {
        personGroupIds.add(pair.personGroupId);
      }
      personGroupIds.add(pair.targetPersonGroupId);
    }

    const [statistics, outcomes] = await Promise.all([
      this.personSuggestionRepository.getCandidateStatistics(userId, [...personGroupIds], [...faceIds]),
      this.personSuggestionRepository.getAnswerOutcomes(userId),
    ]);
    const statisticsById = new Map(statistics.map((row) => [row.id, row]));
    // the kinds of question the user says "same" to more often than their scores promise come first
    const weights = getAnswerWeights(outcomes);

    const now = new Date();
    const getPriority = (
      { kind, faceId }: { kind: PersonSuggestionKind; faceId?: string | null },
      candidateId: string,
      targetId: string,
      score: number,
    ) => {
      const candidate = statisticsById.get(candidateId);
      return getSuggestionPriority({
        score,
        weight: weights[getSuggestionClass(kind, !!faceId)],
        assets: candidate?.assets ?? 1,
        targetAssets: statisticsById.get(targetId)?.assets ?? 0,
        days: candidate?.days ?? 1,
        latest: candidate?.latest ?? null,
        now,
      });
    };

    const ranked = found.map((pair) => {
      let { personGroupId, targetPersonGroupId } = pair;
      // of two unnamed people, the one on fewer photos is asked about and merged into the other
      if (pair.kind === PersonSuggestionKind.Unnamed && personGroupId) {
        const candidateAssets = statisticsById.get(personGroupId)?.assets ?? 0;
        const targetAssets = statisticsById.get(targetPersonGroupId)?.assets ?? 0;
        if (
          candidateAssets > targetAssets ||
          (candidateAssets === targetAssets && personGroupId > targetPersonGroupId)
        ) {
          [personGroupId, targetPersonGroupId] = [targetPersonGroupId, personGroupId];
        }
      }

      const priority = getPriority(pair, pair.faceId ?? personGroupId!, targetPersonGroupId, pair.score);
      return { ...pair, personGroupId, targetPersonGroupId, priority };
    });

    const kept = ranked.toSorted((a, b) => b.priority - a.priority).slice(0, PERSON_SUGGESTION.maxPending);

    const pendingByKey = new Map<string, Suggestion>();
    for (const suggestion of existing) {
      const key = getPairKey(suggestion);
      if (key && suggestion.status === PersonSuggestionStatus.Pending) {
        pendingByKey.set(key, suggestion);
      }
    }

    const toCreate: Insertable<PersonSuggestionTable>[] = [];
    const toUpdate: { id: string; score: number; priority: number }[] = [];
    const keptIds = new Set<string>();
    for (const pair of kept) {
      const current = pendingByKey.get(getPairKey(pair)!);
      if (current) {
        keptIds.add(current.id);
        if (current.source === PersonSuggestionSource.Automatic) {
          toUpdate.push({ id: current.id, score: pair.score, priority: pair.priority });
        }
        continue;
      }

      toCreate.push({
        ownerId: userId,
        kind: pair.kind,
        source: PersonSuggestionSource.Automatic,
        personGroupId: pair.faceId ? null : pair.personGroupId,
        faceId: pair.faceId ?? null,
        targetPersonGroupId: pair.targetPersonGroupId,
        score: pair.score,
        priority: pair.priority,
      });
    }

    // questions the job no longer finds go; the ones that came in through the API stay until answered
    const stale = existing.filter(
      (suggestion) =>
        suggestion.status === PersonSuggestionStatus.Pending &&
        suggestion.source === PersonSuggestionSource.Automatic &&
        !keptIds.has(suggestion.id),
    );

    for (const suggestion of fromApi) {
      const candidateId = suggestion.faceId ?? suggestion.personGroupId;
      if (!candidateId) {
        continue;
      }

      const priority = getPriority(suggestion, candidateId, suggestion.targetPersonGroupId, suggestion.score);
      toUpdate.push({ id: suggestion.id, score: suggestion.score, priority });
    }

    await this.personSuggestionRepository.deleteAll(stale.map(({ id }) => id));
    await this.personSuggestionRepository.updateScores(toUpdate);
    await this.personSuggestionRepository.createAll(toCreate);
  }

  private async answerSame(auth: AuthDto, suggestion: Suggestion, name?: string): Promise<Suggestion> {
    const ownerId = auth.user.id;
    const targetPersonGroupId = suggestion.targetPersonGroupId;
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonMerge,
      ids: [{ personGroupId: targetPersonGroupId, ownerId }],
    });
    const target = await this.personRepository.getByGroupId({ ownerId, personGroupId: targetPersonGroupId });
    if (!target) {
      throw new BadRequestException('Person not found');
    }

    const answeredAt = new Date();
    if (suggestion.faceId) {
      await this.requireAccess({ auth, permission: Permission.PersonReassign, ids: [suggestion.faceId] });
      const face = await this.personRepository.getFaceById(suggestion.faceId, { viewingUserId: ownerId });
      if (face.species) {
        this.requireSameKind(face, target);
      }

      const undo: PersonSuggestionUndo = { personGroupId: face.personGroupId, faceIds: [face.id] };
      const updated = await this.personSuggestionRepository.update(suggestion.id, {
        status: PersonSuggestionStatus.Same,
        answeredAt,
        undo,
      });

      await this.personRepository.reassignFace(face.id, targetPersonGroupId);
      await this.personSuggestionRepository.deleteOpenForFace(face.id, suggestion.id);
      if (target.faceAssetId === null) {
        await this.setFeatureFace(ownerId, targetPersonGroupId);
      }

      if (face.person?.faceAssetId === face.id) {
        await this.setFeatureFace(ownerId, face.person.personGroupId);
      }

      return updated;
    }

    const candidateGroupId = suggestion.personGroupId!;
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonMerge,
      ids: [{ personGroupId: candidateGroupId, ownerId }],
    });
    const candidate = await this.personRepository.getByGroupId({ ownerId, personGroupId: candidateGroupId });
    if (!candidate) {
      throw new BadRequestException('Person not found');
    }

    this.requireSameKind(candidate, target);

    const isNaming = !!name && !target.name;
    const undo: PersonSuggestionUndo = {
      personGroupId: candidateGroupId,
      faceIds: await this.personSuggestionRepository.getFaceIdsOfPerson(ownerId, candidateGroupId),
      person: {
        name: candidate.name,
        birthDate: asDateString(candidate.birthDate),
        isHidden: candidate.isHidden,
        isFavorite: candidate.isFavorite,
        color: candidate.color,
        species: candidate.species,
      },
      ...(isNaming && { targetName: target.name }),
    };

    // the answer is kept, but no longer points at the candidate, which the merge removes
    const updated = await this.personSuggestionRepository.update(suggestion.id, {
      personGroupId: null,
      status: PersonSuggestionStatus.Same,
      answeredAt,
      undo,
    });

    if (isNaming) {
      await this.personRepository.update({ ownerId, personGroupId: targetPersonGroupId, name });
    }

    this.logger.log(
      `Merging ${candidateGroupId} into ${target.name || targetPersonGroupId} (answered the same person)`,
    );
    await this.personRepository.reassignFaces({
      oldPersonGroupId: candidateGroupId,
      newPersonGroupId: targetPersonGroupId,
      ownerId,
    });
    // both people may have been marked on one asset, as in a merge
    await this.personRepository.deleteDuplicateWholeAssetFaces(targetPersonGroupId);
    await this.personSuggestionRepository.moveToPerson(ownerId, candidateGroupId, targetPersonGroupId);
    await this.workflowRepository.replacePersonInSteps(ownerId, candidateGroupId, targetPersonGroupId);
    await this.removePerson(ownerId, candidateGroupId);
    if (target.faceAssetId === null) {
      await this.setFeatureFace(ownerId, targetPersonGroupId);
    }

    return updated;
  }

  private async undoSame(auth: AuthDto, suggestion: Suggestion) {
    const ownerId = auth.user.id;
    const undo = suggestion.undo;
    if (!undo) {
      throw new BadRequestException('This answer cannot be taken back');
    }

    const targetPersonGroupId = suggestion.targetPersonGroupId;
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonMerge,
      ids: [{ personGroupId: targetPersonGroupId, ownerId }],
    });
    const target = await this.personRepository.getByGroupId({ ownerId, personGroupId: targetPersonGroupId });
    const faceIds = await this.personSuggestionRepository.getFacesStillWith(undo.faceIds, targetPersonGroupId);
    if (!target || faceIds.length === 0) {
      throw new BadRequestException('The faces were moved since, there is nothing to take back');
    }

    if (suggestion.faceId) {
      // back to the person the face belonged to, or to no person when that person is gone
      const previous =
        undo.personGroupId && (await this.personRepository.getByGroupId({ ownerId, personGroupId: undo.personGroupId }))
          ? undo.personGroupId
          : null;
      await this.personSuggestionRepository.moveFaces(faceIds, targetPersonGroupId, previous);
      if (previous) {
        const person = await this.personRepository.getByGroupId({ ownerId, personGroupId: previous });
        if (person && person.faceAssetId === null) {
          await this.setFeatureFace(ownerId, previous);
        }
      }
    } else {
      const personGroupId = undo.personGroupId!;
      await this.personSuggestionRepository.restoreGroup(ownerId, personGroupId);
      if (!(await this.personRepository.getByGroupId({ ownerId, personGroupId }))) {
        await this.personRepository.create({
          ownerId,
          personGroupId,
          name: undo.person?.name ?? '',
          birthDate: undo.person?.birthDate ?? null,
          isHidden: undo.person?.isHidden ?? false,
          isFavorite: undo.person?.isFavorite ?? false,
          color: undo.person?.color ?? null,
        });
        if (undo.person?.species) {
          await this.petRepository.setSpecies(personGroupId, undo.person.species);
        }
      }

      await this.personSuggestionRepository.moveFaces(faceIds, targetPersonGroupId, personGroupId);
      await this.setFeatureFace(ownerId, personGroupId);
    }

    if (undo.targetName !== undefined) {
      await this.personRepository.update({ ownerId, personGroupId: targetPersonGroupId, name: undo.targetName });
    }

    if (target.faceAssetId && faceIds.includes(target.faceAssetId)) {
      await this.setFeatureFace(ownerId, targetPersonGroupId);
    }
  }

  private requireSameKind(a: { species: PetSpecies | null }, b: { species: PetSpecies | null }) {
    if (Boolean(a.species) !== Boolean(b.species)) {
      throw new BadRequestException('A pet and a person cannot be the same');
    }
  }

  /** Removes the owner's person of a group whose faces were moved elsewhere, like a merge does */
  private async removePerson(ownerId: string, personGroupId: string) {
    const people = await this.personRepository.delete([personGroupId], ownerId);
    await Promise.all(
      people
        .filter(({ thumbnailPath }) => thumbnailPath)
        .map(({ thumbnailPath }) => this.storageRepository.unlink(thumbnailPath)),
    );
    // the stand-ins cut for a person live next to their thumbnail, so only a person with one has them
    await Promise.all(
      people
        .filter(({ thumbnailPath }) => thumbnailPath)
        .map((person) =>
          this.storageRepository.unlinkDir(StorageCore.getPersonFallbackFolder(person), {
            recursive: true,
            force: true,
          }),
        ),
    );
    await this.personRepository.deleteEmptyGroups();
  }

  /** Tells the clients of everyone with a person in the groups of a question that their people changed, like a merge */
  private async sendPeopleChanged(auth: AuthDto, suggestion: Suggestion, removedPersonGroupId?: string) {
    const personGroupIds = [suggestion.targetPersonGroupId, suggestion.personGroupId, suggestion.undo?.personGroupId];
    const people = await this.personRepository.getForMergePerson([
      ...new Set(personGroupIds.filter((id): id is string => !!id)),
    ]);
    this.resourceRepository.send({
      userIds: [auth.user.id, ...people.map(({ ownerId }) => ownerId)],
      changed: [Resource.people(), Resource.searchPerson()],
    });
    this.resourceRepository.send({
      userIds: [auth.user.id],
      changed: [Resource.faces()],
      deleted: [removedPersonGroupId && Resource.person({ id: removedPersonGroupId })],
    });
  }

  private async setFeatureFace(ownerId: string, personGroupId: string) {
    const face = await this.personRepository.getRandomFace(personGroupId);
    if (!face) {
      return;
    }

    await this.personRepository.update({ ownerId, personGroupId, faceAssetId: face.id });
    await this.jobRepository.queue({ name: JobName.PersonGenerateThumbnail, data: { ownerId, personGroupId } });
  }

  private async findOrFail(auth: AuthDto, id: string) {
    const suggestion = await this.personSuggestionRepository.get(id);
    if (!suggestion || suggestion.ownerId !== auth.user.id) {
      throw new BadRequestException('Suggestion not found');
    }

    return suggestion;
  }

  private async mapSuggestion(auth: AuthDto, suggestion: Suggestion, limit = 8): Promise<PersonSuggestionResponseDto> {
    const ownerId = auth.user.id;
    const scope = toPrivateScope(auth);
    const repository = this.personSuggestionRepository;
    const candidate: SuggestionCandidate | undefined = suggestion.faceId
      ? { faceId: suggestion.faceId }
      : suggestion.personGroupId
        ? { personGroupId: suggestion.personGroupId }
        : undefined;
    const target: SuggestionCandidate = { personGroupId: suggestion.targetPersonGroupId };

    const [candidatePerson, targetPerson, candidateFaces, candidateAssets, similarFaces, spreadFaces, targetAssets] =
      await Promise.all([
        suggestion.personGroupId
          ? this.personRepository.getByGroupId({ ownerId, personGroupId: suggestion.personGroupId })
          : undefined,
        this.personRepository.getByGroupId({ ownerId, personGroupId: suggestion.targetPersonGroupId }),
        // a person merged away by a "same" answer is shown by the faces it brought
        candidate
          ? repository.getShownFaces(scope, candidate, limit)
          : repository.getShownFacesByIds(scope, suggestion.undo?.faceIds ?? [], limit),
        candidate
          ? repository.getShownAssetCount(scope, candidate)
          : Promise.resolve(suggestion.undo?.faceIds.length ?? 0),
        candidate ? repository.getMostSimilarFaces(scope, target.personGroupId!, candidate, Math.ceil(limit / 2)) : [],
        repository.getShownFaces(scope, target, limit),
        repository.getShownAssetCount(scope, target),
      ]);

    const targetFaces = [...similarFaces, ...spreadFaces]
      .filter((face, index, faces) => faces.findIndex(({ id }) => id === face.id) === index)
      .slice(0, limit);

    return {
      id: suggestion.id,
      kind: suggestion.kind,
      source: suggestion.source,
      status: suggestion.status,
      score: suggestion.score,
      answeredAt: suggestion.answeredAt ? new Date(suggestion.answeredAt).toISOString() : null,
      candidate: {
        person: candidatePerson ? mapPerson(candidatePerson) : null,
        assetCount: candidateAssets,
        faces: candidateFaces.map((face) => mapFace(face)),
      },
      target: {
        person: targetPerson ? mapPerson(targetPerson) : null,
        assetCount: targetAssets,
        faces: targetFaces.map((face) => mapFace(face)),
      },
    };
  }
}
