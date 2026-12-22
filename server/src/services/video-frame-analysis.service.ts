import { Injectable } from '@nestjs/common';
import type { Insertable } from 'kysely';
import { constants } from 'node:fs/promises';
import { OnJob } from 'src/decorators.js';
import type { SystemConfig } from 'src/dtos/config.dto.js';
import {
  AssetType,
  AssetVisibility,
  DatabaseLock,
  JobName,
  JobStatus,
  QueueName,
  TranscodeHardwareAcceleration,
} from 'src/enum.js';
import type { AssetFaceTable } from 'src/schema/tables/asset-face.table.js';
import type { FaceSearchTable } from 'src/schema/tables/face-search.table.js';
import { BaseService } from 'src/services/base.service.js';
import type { JobItem, JobOf, VideoInterfaces, VideoStreamInfo } from 'src/types.js';
import { VideoFrameConfig, type VideoFrameDecoding } from 'src/utils/media.js';
import {
  batched,
  isSmartSearchEnabled,
  isVideoFrameAnalysisEnabled,
  isVideoFrameFaceDetectionEnabled,
} from 'src/utils/misc.js';
import {
  cosineDistance,
  createVideoFrameMatcher,
  getFaceSize,
  getUnconfirmedFrameTimestamps,
  getVideoFrameGroups,
  getVideoFrameTimestamps,
  groupVideoFrameFaces,
  hasIndexedSeek,
  parseEmbedding,
  removeDuplicateFrames,
  type VideoFrameEmbedding,
  type VideoFrameFace,
  type VideoFrameFaceGroup,
} from 'src/utils/video-frame.js';

type FacialRecognitionConfig = SystemConfig['machineLearning']['facialRecognition'];
type FrameExtraction = {
  asset: { id: string; originalPath: string };
  videoStream: VideoStreamInfo;
  frameConfig: VideoFrameConfig;
  /** set to null when the hardware decoder fails, so the rest of the video is decoded on the processor */
  hardwareDecoding: VideoFrameDecoding | null;
};
type AnalyzedVideo = {
  id: string;
  clusterGroupId: string;
  fileCreatedAt: Date;
  faces: { personGroupId: string | null; deletedAt: Date | string | null; embedding: string | null }[];
};

/**
frames closer than this to the previous kept frame or the thumbnail add nothing to search. Large CLIP models put
visibly different moments of one scene only a few hundredths apart, and text queries still rank those frames
differently, so only near-identical frames are dropped
*/
const DUPLICATE_FRAME_MAX_DISTANCE = 0.01;
/** faces of one video closer than this are treated as the same person */
const FACE_GROUP_MAX_DISTANCE = 0.4;
/** a person seen in only one sampled frame needs a clearer detection than usual */
const SINGLE_FRAME_FACE_MIN_SCORE = 0.8;
/** the smallest face kept, relative to the shorter side of the frame */
const MIN_FACE_SIZE_RATIO = 0.03;
/** how far from the only frame a person was seen in another frame is looked at, in milliseconds */
const CONFIRMATION_FRAME_OFFSET = 500;
/** the most frames of one video that get such a second look */
const MAX_CONFIRMED_FRAMES = 6;
/** how much closer than the people on the video another person has to be for a face to be taken as theirs */
const OTHER_PERSON_MIN_MARGIN = 0.1;

@Injectable()
export class VideoFrameAnalysisService extends BaseService {
  private videoInterfaces?: Promise<VideoInterfaces>;

  @OnJob({ name: JobName.AssetAnalyzeVideoFramesQueueAll, queue: QueueName.VideoFrameAnalysis })
  async handleQueueAnalyzeVideoFrames({
    force,
    nightly,
  }: JobOf<JobName.AssetAnalyzeVideoFramesQueueAll>): Promise<JobStatus> {
    const { machineLearning } = await this.getConfig({ withCache: false });
    if (!isVideoFrameAnalysisEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    // faces found in the thumbnails must exist first, so people already on a video are not added twice
    await this.jobRepository.waitForQueueCompletion(QueueName.ThumbnailGeneration, QueueName.FaceDetection);

    // the nightly run only picks up videos that were never analyzed, looking for faces again is started by hand
    const detectFaces = !nightly && isVideoFrameFaceDetectionEnabled(machineLearning);
    for await (const assets of batched(this.assetJobRepository.streamForVideoFrameAnalysis(force, detectFaces))) {
      await this.jobRepository.queueAll(
        assets.map((asset) => ({
          name: JobName.AssetAnalyzeVideoFrames,
          // a video that only misses the faces keeps the frames it was searched by
          data: !force && asset.videoFramesAnalyzedAt ? { id: asset.id, facesOnly: true } : { id: asset.id },
        })),
      );
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetAnalyzeVideoFrames, queue: QueueName.VideoFrameAnalysis })
  async handleAnalyzeVideoFrames({ id, facesOnly }: JobOf<JobName.AssetAnalyzeVideoFrames>): Promise<JobStatus> {
    const { machineLearning, ffmpeg, image } = await this.getConfig({ withCache: true });
    if (!isVideoFrameAnalysisEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    const clip = !facesOnly && isSmartSearchEnabled(machineLearning) ? machineLearning.clip : undefined;
    const facialRecognition = isVideoFrameFaceDetectionEnabled(machineLearning)
      ? machineLearning.facialRecognition
      : undefined;
    if (!clip && !facialRecognition) {
      return JobStatus.Skipped;
    }

    const asset = await this.assetJobRepository.getForVideoFrameAnalysis(id);
    if (!asset) {
      return JobStatus.Failed;
    }

    if (
      asset.type !== AssetType.Video ||
      asset.visibility === AssetVisibility.Hidden ||
      asset.deletedAt ||
      asset.isOffline
    ) {
      return JobStatus.Skipped;
    }

    let videoStream: VideoStreamInfo | null = asset.videoStream;
    let duration = asset.duration;
    if (!videoStream || !duration) {
      // videos imported before stream details were stored in the database only have them in the file
      try {
        const probed = await this.mediaRepository.probe(asset.originalPath);
        videoStream ??= probed.videoStreams[0] ?? null;
        duration ||= probed.format.duration ? Math.round(probed.format.duration * 1000) : null;
      } catch (error) {
        this.logger.warn(`Could not probe asset ${id} for video frame analysis: ${error}`);
      }
    }

    if (!videoStream) {
      this.logger.warn(`Video frame analysis failed for asset ${id}: missing video metadata`);
      await this.markUnusable(asset);
      return JobStatus.Failed;
    }

    const { frameDensity, minFrameInterval, maxFrames } = machineLearning.videoFrameAnalysis;
    const timestamps = getVideoFrameTimestamps(duration, { frameDensity, minFrameInterval, maxFrames });
    if (!duration || timestamps.length === 0) {
      this.logger.debug(`Skipping video frame analysis for asset ${id}: unknown duration`);
      await this.markUnusable(asset);
      return JobStatus.Skipped;
    }

    const frameConfig = VideoFrameConfig.create({ ...ffmpeg, targetResolution: image.preview.size.toString() });
    const frames: VideoFrameEmbedding[] = [];
    const faces: VideoFrameFace[] = [];

    const analyzeFrame = async (frame: Buffer, frameTimestamp: number, withClip: boolean): Promise<void> => {
      // machine learning errors fail the job so it is retried like the other machine learning jobs
      const result = await this.machineLearningRepository.analyzeImage(frame, {
        clip: withClip ? clip : undefined,
        facialRecognition,
      });
      if (result.clip) {
        frames.push({ frameTimestamp, embedding: result.clip });
      }

      for (const face of result.faces ?? []) {
        faces.push({ ...face, frameTimestamp, imageWidth: result.imageWidth, imageHeight: result.imageHeight });
      }
    };

    const extraction: FrameExtraction = {
      asset,
      videoStream,
      frameConfig,
      hardwareDecoding: await this.getHardwareDecoding(frameConfig, videoStream, ffmpeg),
    };
    let extractedFrames = 0;
    for await (const { frame, frameTimestamp } of this.extractFrames(extraction, timestamps)) {
      await analyzeFrame(frame, frameTimestamp, true);
      extractedFrames++;
    }

    if (extractedFrames === 0) {
      this.logger.warn(`Video frame analysis failed for asset ${id}: no frame could be extracted`);
      await this.markUnusable(asset);
      return JobStatus.Failed;
    }

    if (clip) {
      if (this.databaseRepository.isBusy(DatabaseLock.CLIPDimSize)) {
        this.logger.verbose(`Waiting for CLIP dimension size to be updated`);
        await this.databaseRepository.wait(DatabaseLock.CLIPDimSize);
      }

      const { machineLearning: newConfig } = await this.getConfig({ withCache: true });
      if (clip.modelName !== newConfig.clip.modelName) {
        // the embeddings were made by a model that is no longer used
        return JobStatus.Skipped;
      }

      const kept = removeDuplicateFrames(frames, DUPLICATE_FRAME_MAX_DISTANCE, asset.thumbnailEmbedding);
      await this.searchRepository.replaceFrames(id, kept);
      this.logger.debug(`Stored ${kept.length} of ${frames.length} frame embeddings for asset ${id}`);
    }

    if (facialRecognition) {
      if (timestamps.length > 1) {
        // a person seen in one frame only is looked for right next to it before the clearer detection is asked for
        const sampled = new Set(timestamps);
        const getUnconfirmed = () =>
          getUnconfirmedFrameTimestamps(this.groupFaces(faces, facialRecognition), SINGLE_FRAME_FACE_MIN_SCORE);
        for (const frameTimestamp of getUnconfirmed().slice(0, MAX_CONFIRMED_FRAMES)) {
          for (const offset of [CONFIRMATION_FRAME_OFFSET, -CONFIRMATION_FRAME_OFFSET]) {
            const nearby = frameTimestamp + offset;
            if (nearby >= 0 && nearby < duration && !sampled.has(nearby) && getUnconfirmed().includes(frameTimestamp)) {
              for await (const { frame } of this.extractFrames(extraction, [nearby])) {
                await analyzeFrame(frame, nearby, false);
              }
            }
          }
        }
      }

      await this.addFaces(asset, this.groupFaces(faces, facialRecognition), facialRecognition, timestamps.length);
    }

    const now = new Date();
    await this.assetRepository.upsertJobStatus({
      assetId: id,
      ...(!facesOnly && { videoFramesAnalyzedAt: now }),
      ...(facialRecognition && { videoFrameFacesDetectedAt: now }),
    });

    return JobStatus.Success;
  }

  /** The hardware decoder of the transcoding settings for this video, or nothing when it is decoded on the processor. */
  private async getHardwareDecoding(
    frameConfig: VideoFrameConfig,
    videoStream: VideoStreamInfo,
    { accel, accelDecode }: SystemConfig['ffmpeg'],
  ) {
    if (accel === TranscodeHardwareAcceleration.Disabled || !accelDecode) {
      return null;
    }

    this.videoInterfaces ??= this.storageCore.getVideoInterfaces();
    return frameConfig.getHardwareDecoding(videoStream, await this.videoInterfaces);
  }

  /**
  Hands over the frames at the given positions (in milliseconds, ascending) one by one, in that order. A position
  without a frame, at the end of a damaged file for example, is left out.

  Positions close to each other are taken by one ffmpeg launch (see `getVideoFrameGroups`), and a launch decodes with
  the hardware when the transcoding settings do. Whatever such a launch does not give, because the hardware fails or
  ffmpeg stops, is taken the way every frame was before: one software launch per frame. After a hardware failure the
  rest of the video is decoded on the processor.
  */
  private async *extractFrames(
    extraction: FrameExtraction,
    timestamps: number[],
  ): AsyncGenerator<{ frame: Buffer; frameTimestamp: number }> {
    const { asset, videoStream, frameConfig } = extraction;
    const indexed = hasIndexedSeek(asset.originalPath);
    let remaining = timestamps;
    while (remaining.length > 0) {
      const { hardwareDecoding } = extraction;
      const pending = indexed
        ? getVideoFrameGroups(remaining, videoStream, hardwareDecoding !== null)[0]
        : [remaining[0]];
      remaining = remaining.slice(pending.length);

      const decoding = hardwareDecoding ?? (pending.length > 1 ? frameConfig.getSoftwareDecoding(false) : null);
      if (decoding) {
        const command = frameConfig.getFramesCommand(pending, videoStream, decoding);
        const match = createVideoFrameMatcher(pending);
        const matched: number[] = [];
        try {
          for await (const { data, pts, timeBase } of this.mediaRepository.extractVideoFrames(
            asset.originalPath,
            command,
          )) {
            for (const frameTimestamp of match(pts, timeBase)) {
              matched.push(frameTimestamp);
              yield { frame: data, frameTimestamp };
            }

            if (matched.length === pending.length) {
              break;
            }
          }
        } catch (error) {
          if (decoding.hardware) {
            extraction.hardwareDecoding = null;
            this.logger.warn(
              `Hardware decoding failed for asset ${asset.id}, its frames are decoded in software: ${error}`,
            );
          } else {
            this.logger.warn(`Could not take ${pending.length} frames of asset ${asset.id} in one go: ${error}`);
          }
        }
        pending.splice(0, matched.length);
      }

      for (const frameTimestamp of pending) {
        let frame: Buffer;
        try {
          frame = await this.mediaRepository.extractVideoFrame(
            asset.originalPath,
            frameConfig.getFrameCommand(frameTimestamp, videoStream, frameConfig.getSoftwareDecoding(true)),
          );
        } catch (error) {
          this.logger.warn(`Could not extract the frame at ${frameTimestamp}ms of asset ${asset.id}: ${error}`);
          continue;
        }

        yield { frame, frameTimestamp };
      }
    }
  }

  /**
  A file that cannot be analyzed is marked so it is not queued again by every "missing" run. A file that cannot be
  read at all, for example while its storage is not mounted, stays unmarked and is tried again.
  */
  private async markUnusable({ id, originalPath }: { id: string; originalPath: string }) {
    if (!(await this.storageRepository.checkFileExists(originalPath, constants.R_OK))) {
      this.logger.warn(`The file of video ${id} cannot be read, its frames will be analyzed by a later run`);
      return;
    }

    const now = new Date();
    await this.assetRepository.upsertJobStatus({
      assetId: id,
      videoFramesAnalyzedAt: now,
      videoFrameFacesDetectedAt: now,
    });
  }

  private groupFaces(faces: VideoFrameFace[], { minScore, maxDistance, rotationRetry }: FacialRecognitionConfig) {
    // a face found by turning the frame is accepted with the lower score of that retry
    const lowestScore = rotationRetry.enabled ? Math.min(minScore, rotationRetry.minScore) : minScore;
    const candidates = faces.filter(
      (face) =>
        face.score >= lowestScore &&
        getFaceSize(face) >= MIN_FACE_SIZE_RATIO * Math.min(face.imageWidth, face.imageHeight),
    );

    return groupVideoFrameFaces(candidates, Math.min(maxDistance, FACE_GROUP_MAX_DISTANCE));
  }

  private async addFaces(
    asset: AnalyzedVideo,
    groups: VideoFrameFaceGroup[],
    { maxDistance }: FacialRecognitionConfig,
    frameCount: number,
  ) {
    const currentFaces = asset.faces.filter(({ deletedAt }) => deletedAt === null);
    // faces without a person, and faces someone removed from the video, which are never added again
    const knownEmbeddings = asset.faces
      .filter(({ personGroupId, deletedAt }) => personGroupId === null || deletedAt !== null)
      .map(({ embedding }) => embedding)
      .filter((embedding) => embedding !== null)
      .map((embedding) => parseEmbedding(embedding));
    const personGroupIds = [
      ...new Set(
        currentFaces.map(({ personGroupId }) => personGroupId).filter((personGroupId) => personGroupId !== null),
      ),
    ];

    const facesToAdd: (Insertable<AssetFaceTable> & { id: string; assetId: string })[] = [];
    const embeddings: FaceSearchTable[] = [];

    for (const { face, frameCount: seenIn } of groups) {
      if (seenIn === 1 && frameCount > 1 && face.score < SINGLE_FRAME_FACE_MIN_SCORE) {
        continue;
      }

      const embedding = parseEmbedding(face.embedding);
      if (knownEmbeddings.some((known) => cosineDistance(known, embedding) <= maxDistance)) {
        continue;
      }

      if (await this.isPersonOnVideo(asset, face.embedding, personGroupIds, maxDistance)) {
        continue;
      }

      const faceId = this.cryptoRepository.randomUUID();
      facesToAdd.push({
        id: faceId,
        assetId: asset.id,
        imageWidth: face.imageWidth,
        imageHeight: face.imageHeight,
        boundingBoxX1: face.boundingBox.x1,
        boundingBoxY1: face.boundingBox.y1,
        boundingBoxX2: face.boundingBox.x2,
        boundingBoxY2: face.boundingBox.y2,
        frameTimestamp: face.frameTimestamp,
      });
      embeddings.push({ faceId, embedding: face.embedding });
      knownEmbeddings.push(embedding);
    }

    if (facesToAdd.length === 0) {
      return;
    }

    await this.personRepository.refreshFaces(facesToAdd, [], embeddings);
    this.logger.log(`Detected ${facesToAdd.length} new faces in the frames of video ${asset.id}`);

    const jobs: JobItem[] = facesToAdd.map((face) => ({ name: JobName.FacialRecognition, data: { id: face.id } }));
    await this.jobRepository.queueAll([{ name: JobName.FacialRecognitionQueueAll, data: { force: false } }, ...jobs]);
  }

  /**
  Whether the face is of a person already on the video: found in the thumbnail or an earlier run, or tagged without a
  face embedding (for example a manual whole-frame face) and matched by their other faces. A face that resembles
  someone on the video is still added when a person who is not on it is clearly the closer match, so people who look
  alike are not taken for one another.
  */
  private async isPersonOnVideo(
    { clusterGroupId, fileCreatedAt }: AnalyzedVideo,
    embedding: string,
    personGroupIds: string[],
    maxDistance: number,
  ): Promise<boolean> {
    const distance = await this.searchRepository.getMinFaceDistance(embedding, personGroupIds);
    if (distance === null || distance > maxDistance) {
      return false;
    }

    const [other] = await this.searchRepository.searchFaces({
      clusterGroupId,
      embedding,
      maxDistance,
      numResults: 1,
      hasPerson: true,
      excludePersonGroupIds: personGroupIds,
      minBirthDate: new Date(fileCreatedAt),
    });

    return !other || other.distance + OTHER_PERSON_MIN_MARGIN > distance;
  }
}
