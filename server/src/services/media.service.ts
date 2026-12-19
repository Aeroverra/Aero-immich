import { Injectable } from '@nestjs/common';
import { crc32, deflateSync } from 'node:zlib';
import { FACE_THUMBNAIL_SIZE, THUMBNAIL_DECODING_TIER } from 'src/constants.js';
import { ImagePathOptions, StorageCore, ThumbnailPathEntity } from 'src/cores/storage.core.js';
import { AssetFile } from 'src/database.js';
import { OnEvent, OnJob } from 'src/decorators.js';
import { ConfigFFmpegDto, SystemConfig } from 'src/dtos/config.dto.js';
import { AssetEditAction, CropParameters, type AssetEditActionItem } from 'src/dtos/editing.dto.js';
import {
  AssetFileType,
  AssetType,
  AssetVisibility,
  AudioCodec,
  Colorspace,
  ImageFormat,
  ImmichWorker,
  JobName,
  JobStatus,
  QueueName,
  RawExtractedFormat,
  StorageFolder,
  TranscodeHardwareAcceleration,
  TranscodePolicy,
  TranscodeTarget,
  VideoCodec,
  VideoContainer,
} from 'src/enum.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { BoundingBox } from 'src/repositories/machine-learning.repository.js';
import { EmbeddedImage, MediaRepository } from 'src/repositories/media.repository.js';
import { BaseService } from 'src/services/base.service.js';
import type {
  AudioStreamInfo,
  GenerateThumbnailOptions,
  ImageDimensions,
  JobItem,
  JobOf,
  VideoFormat,
  VideoInterfaces,
  VideoStreamInfo,
} from 'src/types.js';
import { getAssetFile, getDimensions } from 'src/utils/asset.util.js';
import { tokenizeForSearch } from 'src/utils/database.js';
import { checkFaceVisibility, checkOcrVisibility, getEditRotation, getVideoDisplayRotation } from 'src/utils/editor.js';
import { BaseConfig, ThumbnailConfig, VideoFrameConfig } from 'src/utils/media.js';
import { mimeTypes } from 'src/utils/mime-types.js';
import { batched, clamp } from 'src/utils/misc.js';
import { getOutputDimensions } from 'src/utils/transform.js';

interface UpsertFileOptions {
  assetId: string;
  type: AssetFileType;
  path: string;
  isEdited: boolean;
  isProgressive: boolean;
  isTransparent: boolean;
}

type ThumbnailAsset = NonNullable<Awaited<ReturnType<AssetJobRepository['getForGenerateThumbnailJob']>>>;
type VideoConversionAsset = NonNullable<Awaited<ReturnType<AssetJobRepository['getForVideoConversion']>>>;

const EMBEDDED_IMAGE_FORMATS: Record<string, RawExtractedFormat> = {
  JpgFromRaw2: RawExtractedFormat.Jpeg,
  JpgFromRaw: RawExtractedFormat.Jpeg,
  PreviewJXL: RawExtractedFormat.Jxl,
  PreviewImage: RawExtractedFormat.Jpeg,
};

//Raw sensor data
const RAW_PHOTOMETRIC_INTERPRETATIONS: ReadonlySet<number | undefined> = new Set([32_803, 34_892]);

/** A face and the asset it is on, as needed to cut the face out for a person thumbnail */
export type FaceThumbnailData = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  oldWidth: number;
  oldHeight: number;
  type: AssetType;
  originalPath: string;
  previewPath: string | null;
  exifOrientation: string | null;
  frameTimestamp: number | null;
  videoStream: VideoStreamInfo | null;
  edits: AssetEditActionItem[];
};

type FaceThumbnailRepositories = {
  mediaRepository: MediaRepository;
  storageCore: StorageCore;
  logger: LoggingRepository;
};

const getEmbeddedImageSize = async ({ mediaRepository, logger }: FaceThumbnailRepositories, image: Buffer) => {
  try {
    const { width, height } = await mediaRepository.getImageMetadata(image);
    return Math.min(width, height);
  } catch (error) {
    logger.debug(`Could not read embedded image dimensions: ${error}`);
    return 0;
  }
};

/** The biggest embedded image of a raw file that is at least `minSize` on its short side */
const extractEmbeddedImage = async (repositories: FaceThumbnailRepositories, originalPath: string, minSize: number) => {
  let images: EmbeddedImage[];
  try {
    images = await repositories.mediaRepository.getEmbeddedImages(originalPath, Object.keys(EMBEDDED_IMAGE_FORMATS));
  } catch (error) {
    repositories.logger.debug(`Could not read embedded images from ${originalPath}: ${error}`);
    return null;
  }

  const candidates = await Promise.all(
    images
      .filter(({ photometricInterpretation }) => !RAW_PHOTOMETRIC_INTERPRETATIONS.has(photometricInterpretation))
      .map(async ({ tag, buffer }) => ({
        buffer,
        format: EMBEDDED_IMAGE_FORMATS[tag],
        size: await getEmbeddedImageSize(repositories, buffer),
      })),
  );

  const best = candidates.filter(({ size }) => size >= minSize).sort((a, b) => b.size - a.size)[0];
  return best ? { buffer: best.buffer, format: best.format } : null;
};

const getFaceCrop = (
  dims: { old: ImageDimensions; new: ImageDimensions },
  { x1, y1, x2, y2 }: BoundingBox,
): CropParameters => {
  // face bounding boxes can spill outside the image dimensions
  const clampedX1 = clamp(x1, 0, dims.old.width);
  const clampedY1 = clamp(y1, 0, dims.old.height);
  const clampedX2 = clamp(x2, 0, dims.old.width);
  const clampedY2 = clamp(y2, 0, dims.old.height);

  const widthScale = dims.new.width / dims.old.width;
  const heightScale = dims.new.height / dims.old.height;

  const halfWidth = (widthScale * (clampedX2 - clampedX1)) / 2;
  const halfHeight = (heightScale * (clampedY2 - clampedY1)) / 2;

  const middleX = Math.round(widthScale * clampedX1 + halfWidth);
  const middleY = Math.round(heightScale * clampedY1 + halfHeight);

  // zoom out 10%
  const targetHalfSize = Math.floor(Math.max(halfWidth, halfHeight) * 1.1);

  // get the longest distance from the center of the image without overflowing
  const newHalfSize = Math.min(
    middleX - Math.max(0, middleX - targetHalfSize),
    middleY - Math.max(0, middleY - targetHalfSize),
    Math.min(dims.new.width - 1, middleX + targetHalfSize) - middleX,
    Math.min(dims.new.height - 1, middleY + targetHalfSize) - middleY,
  );

  return {
    x: middleX - newHalfSize,
    y: middleY - newHalfSize,
    width: newHalfSize * 2,
    height: newHalfSize * 2,
  };
};

/**
Cuts a face out of its asset into a square person thumbnail at `outputPath`, in the configured thumbnail format: from
the frame the face was found in for a video frame face, from the preview for any other video face, and from the
original (or the image embedded in a raw file) for a photo. The rotate and mirror edits of the asset are applied, like
on its other thumbnails. Shared by the feature photo job and the stand-ins the person thumbnail endpoint cuts on
demand. With `fromPreview`, a photo face is cut from the unedited preview instead when there is one: faster, for the
many small faces a person suggestion shows. False when a video face has no preview to cut from.
*/
export const generateFaceThumbnail = async (
  repositories: FaceThumbnailRepositories,
  { image, ffmpeg }: SystemConfig,
  face: FaceThumbnailData,
  outputPath: string,
  { fromPreview = false }: { fromPreview?: boolean } = {},
): Promise<boolean> => {
  const { mediaRepository, storageCore } = repositories;
  const { x1, y1, x2, y2, oldWidth, oldHeight, exifOrientation, previewPath, originalPath, edits } = face;
  const orientationEdits = edits.filter((edit) => edit.action !== AssetEditAction.Crop);
  let inputImage: string | Buffer;
  // an embedded preview of a raw file has no orientation of its own, a video frame is already rotated by ffmpeg
  let orientation: number | undefined;
  if (face.type === AssetType.Video && face.frameTimestamp !== null && face.videoStream) {
    // the face was found in another frame than the preview, so crop it from that frame
    const frameConfig = VideoFrameConfig.create({ ...ffmpeg, targetResolution: image.preview.size.toString() });
    inputImage = await mediaRepository.extractVideoFrame(
      originalPath,
      frameConfig.getFrameCommand(face.frameTimestamp, face.videoStream),
    );
  } else if (face.type === AssetType.Video) {
    if (!previewPath) {
      return false;
    }
    inputImage = previewPath;
  } else if (fromPreview && previewPath) {
    // face boxes are in the space of the unedited preview, so it is cut like the original
    inputImage = previewPath;
  } else if (image.extractEmbedded && mimeTypes.isRaw(originalPath)) {
    const extracted = await extractEmbeddedImage(repositories, originalPath, image.preview.size);
    inputImage = extracted ? extracted.buffer : originalPath;
    orientation = extracted && exifOrientation ? Number(exifOrientation) : undefined;
  } else {
    inputImage = originalPath;
  }

  using decoded = await mediaRepository.decodeImage(inputImage, {
    profile: image.colorspace,
    strict: process.env.IMMICH_PROCESS_INVALID_IMAGES !== 'true',
    orientation,
  });

  storageCore.ensureFolders(outputPath);

  const thumbnailOptions: GenerateThumbnailOptions = {
    format: image.thumbnail.format,
    quality: image.thumbnail.quality,
    progressive: !!image.thumbnail.progressive,
    effort: image.thumbnail.effort,
    size: FACE_THUMBNAIL_SIZE,
    edits: [
      {
        action: AssetEditAction.Crop,
        parameters: getFaceCrop(
          { old: { width: oldWidth, height: oldHeight }, new: { width: decoded.width, height: decoded.height } },
          { x1, y1, x2, y2 },
        ),
      },
      ...orientationEdits,
    ],
    decodingTier: THUMBNAIL_DECODING_TIER,
  };

  await mediaRepository.generateThumbnail(decoded, thumbnailOptions, outputPath);
  return true;
};

const pngChunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
};

/** A neutral silhouette as an 8-bit RGB PNG: a head over the top of two shoulders, light gray on mid gray */
const getPlaceholderPng = (size: number) => {
  const rowLength = size * 3 + 1;
  const rows = Buffer.alloc(size * rowLength); // every row starts with filter type 0 (none)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const isHead = (x - size / 2) ** 2 + (y - size * 0.4) ** 2 <= (size * 0.18) ** 2;
      const isShoulders = ((x - size / 2) / (size * 0.34)) ** 2 + ((y - size) / (size * 0.32)) ** 2 <= 1;
      const offset = y * rowLength + 1 + x * 3;
      rows.fill(isHead || isShoulders ? 0xe5 : 0xa3, offset, offset + 3);
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
};

/** Writes the silhouette served for a person without any face the caller may see, in the thumbnail format */
export const generatePersonPlaceholder = async (
  { mediaRepository, storageCore }: FaceThumbnailRepositories,
  { image }: SystemConfig,
  outputPath: string,
) => {
  using decoded = await mediaRepository.decodeImage(getPlaceholderPng(FACE_THUMBNAIL_SIZE), {
    profile: image.colorspace,
    strict: true,
  });
  storageCore.ensureFolders(outputPath);
  await mediaRepository.generateThumbnail(
    decoded,
    {
      format: image.thumbnail.format,
      quality: image.thumbnail.quality,
      progressive: !!image.thumbnail.progressive,
      effort: image.thumbnail.effort,
      size: FACE_THUMBNAIL_SIZE,
      decodingTier: THUMBNAIL_DECODING_TIER,
    },
    outputPath,
  );
};

@Injectable()
export class MediaService extends BaseService {
  videoInterfaces: VideoInterfaces = { dri: [], mali: false };

  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Microservices] })
  async onBootstrap() {
    this.videoInterfaces = await this.storageCore.getVideoInterfaces();
  }

  @OnJob({ name: JobName.AssetGenerateThumbnailsQueueAll, queue: QueueName.ThumbnailGeneration })
  async handleQueueGenerateThumbnails({ force }: JobOf<JobName.AssetGenerateThumbnailsQueueAll>): Promise<JobStatus> {
    const config = await this.getConfig({ withCache: true });

    const isFullsizeEnabled = config.image.fullsize.enabled;
    for await (const assets of batched(
      this.assetJobRepository.streamForThumbnailJob({ force, fullsizeEnabled: isFullsizeEnabled }),
    )) {
      const jobs: JobItem[] = [];
      for (const asset of assets) {
        if (force || !asset.isEdited) {
          jobs.push({ name: JobName.AssetGenerateThumbnails, data: { id: asset.id } });
        }

        if (asset.isEdited) {
          jobs.push({ name: JobName.AssetEditThumbnailGeneration, data: { id: asset.id } });
        }
      }

      await this.jobRepository.queueAll(jobs);
    }

    for await (const people of batched(this.personRepository.getAll(force ? undefined : { thumbnailPath: '' }))) {
      const jobs: JobItem[] = [];
      for (const person of people) {
        const { ownerId, personGroupId } = person;
        if (!person.faceAssetId) {
          const face = await this.personRepository.getRandomFace(personGroupId);
          if (!face) {
            continue;
          }

          await this.personRepository.update({ ownerId, personGroupId, faceAssetId: face.id });
        }

        jobs.push({ name: JobName.PersonGenerateThumbnail, data: { ownerId, personGroupId } });
      }

      await this.jobRepository.queueAll(jobs);
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.FileMigrationQueueAll, queue: QueueName.Migration })
  async handleQueueMigration(): Promise<JobStatus> {
    const { active, waiting } = await this.jobRepository.getJobCounts(QueueName.Migration);
    if (active === 1 && waiting === 0) {
      await this.storageCore.removeEmptyDirs(StorageFolder.Thumbnails);
      await this.storageCore.removeEmptyDirs(StorageFolder.EncodedVideo);
    }

    for await (const assets of batched(this.assetJobRepository.streamForMigrationJob())) {
      await this.jobRepository.queueAll(
        assets.map((asset) => ({ name: JobName.AssetFileMigration, data: { id: asset.id } })),
      );
    }

    for await (const people of batched(this.personRepository.getAll())) {
      await this.jobRepository.queueAll(
        people.map(({ ownerId, personGroupId }) => ({
          name: JobName.PersonFileMigration,
          data: { ownerId, personGroupId },
        })),
      );
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetFileMigration, queue: QueueName.Migration })
  async handleAssetMigration({ id }: JobOf<JobName.AssetFileMigration>): Promise<JobStatus> {
    const { image } = await this.getConfig({ withCache: true });
    const asset = await this.assetJobRepository.getForMigrationJob(id);
    if (!asset) {
      return JobStatus.Failed;
    }

    await this.storageCore.moveAssetImage(asset, AssetFileType.FullSize, image.fullsize.format);
    await this.storageCore.moveAssetImage(asset, AssetFileType.Preview, image.preview.format);
    await this.storageCore.moveAssetImage(asset, AssetFileType.Thumbnail, image.thumbnail.format);
    await this.storageCore.moveAssetVideo(asset);

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetEditThumbnailGeneration, queue: QueueName.Editor })
  async handleAssetEditThumbnailGeneration({ id }: JobOf<JobName.AssetEditThumbnailGeneration>): Promise<JobStatus> {
    const asset = await this.assetJobRepository.getForGenerateThumbnailJob(id);
    const config = await this.getConfig({ withCache: true });

    if (!asset) {
      this.logger.warn(`Thumbnail generation failed for asset ${id}: not found in database or missing metadata`);
      return JobStatus.Failed;
    }

    const generated = await this.generateEditedThumbnails(asset, config);
    await this.syncFiles(
      asset.files.filter((file) => file.isEdited),
      generated?.files ?? [],
    );

    // before the new thumbhash, so a player that reloads for it gets the rotated video
    if (asset.type === AssetType.Video) {
      await this.generateEditedVideo(asset.id);
    }

    let thumbhash: Buffer | undefined = generated?.thumbhash;
    if (!thumbhash && asset.type === AssetType.Video) {
      // back to the thumbhash of the unedited preview frame, if the video has one (the video of a live photo does not)
      const preview = getAssetFile(asset.files, AssetFileType.Preview, { isEdited: false });
      if (preview) {
        using bitmap = await this.mediaRepository.decodeImage(preview.path, {
          profile: config.image.colorspace,
          strict: process.env.IMMICH_PROCESS_INVALID_IMAGES !== 'true',
        });
        thumbhash = await this.mediaRepository.generateThumbhash(bitmap, {});
      }
    } else if (!thumbhash) {
      const original = await this.extractOriginalImage(asset, config.image);
      using bitmap = original.bitmap;
      thumbhash = await this.mediaRepository.generateThumbhash(bitmap, {});
    }

    if (thumbhash && (!asset.thumbhash || Buffer.compare(asset.thumbhash, thumbhash) !== 0)) {
      await this.assetRepository.update({ id: asset.id, thumbhash });
    }

    const fullsizeDimensions =
      generated?.fullsizeDimensions ?? getOutputDimensions(asset.edits, getDimensions(asset.exifInfo!));
    await this.assetRepository.update({ id: asset.id, ...fullsizeDimensions });

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetGenerateThumbnails, queue: QueueName.ThumbnailGeneration })
  async handleGenerateThumbnails({ id }: JobOf<JobName.AssetGenerateThumbnails>): Promise<JobStatus> {
    const asset = await this.assetJobRepository.getForGenerateThumbnailJob(id);
    const config = await this.getConfig({ withCache: true });

    if (!asset) {
      this.logger.warn(`Thumbnail generation failed for asset ${id}: not found in database or missing metadata`);
      return JobStatus.Failed;
    }

    if (asset.visibility === AssetVisibility.Hidden) {
      this.logger.verbose(`Thumbnail generation skipped for asset ${id}: not visible`);
      return JobStatus.Skipped;
    }

    let generated: Awaited<ReturnType<MediaService['generateImageThumbnails']>>;
    if (asset.type === AssetType.Video || asset.originalFileName.toLowerCase().endsWith('.gif')) {
      this.logger.verbose(`Thumbnail generation for video ${id} ${asset.originalPath}`);
      generated = await this.generateVideoThumbnails(asset, config);
    } else if (asset.type === AssetType.Image) {
      this.logger.verbose(`Thumbnail generation for image ${id} ${asset.originalPath}`);
      generated = await this.generateImageThumbnails(asset, config);
    } else {
      this.logger.warn(`Skipping thumbnail generation for asset ${id}: ${asset.type} is not an image or video`);
      return JobStatus.Skipped;
    }

    const preview = generated.files.find((file) => file.type === AssetFileType.Preview);
    const editedGenerated = await this.generateEditedThumbnails(asset, config, preview?.path);
    if (editedGenerated) {
      generated.files.push(...editedGenerated.files);
    }

    await this.syncFiles(asset.files, generated.files);
    const thumbhash = editedGenerated?.thumbhash || generated.thumbhash;

    if (!asset.thumbhash || Buffer.compare(asset.thumbhash, thumbhash) !== 0) {
      await this.assetRepository.update({ id: asset.id, thumbhash });
    }

    return JobStatus.Success;
  }

  private get faceThumbnailRepositories() {
    return { mediaRepository: this.mediaRepository, storageCore: this.storageCore, logger: this.logger };
  }

  private extractImage(originalPath: string, minSize: number) {
    return extractEmbeddedImage(this.faceThumbnailRepositories, originalPath, minSize);
  }

  private async extractOriginalImage(asset: ThumbnailAsset, image: SystemConfig['image'], useEdits = false) {
    const isExtractEmbedded = image.extractEmbedded && mimeTypes.isRaw(asset.originalFileName);
    const extracted = isExtractEmbedded ? await this.extractImage(asset.originalPath, image.preview.size) : null;
    const isGenerateFullsize =
      ((image.fullsize.enabled || asset.exifInfo.projectionType === 'EQUIRECTANGULAR') &&
        !mimeTypes.isWebSupportedImage(asset.originalPath)) ||
      useEdits;
    const isConvertFullsize =
      isGenerateFullsize && (useEdits || !extracted || !mimeTypes.isWebSupportedImage(` .${extracted.format}`));

    const bitmap = await this.mediaRepository.decodeImage(extracted ? extracted.buffer : asset.originalPath, {
      profile: this.isSRGB(asset.exifInfo) ? Colorspace.Srgb : image.colorspace,
      strict: process.env.IMMICH_PROCESS_INVALID_IMAGES !== 'true',
      size: isConvertFullsize ? undefined : image.preview.size,
      // only specify orientation to extracted images which don't have EXIF orientation data
      // or it can double rotate the image
      orientation: extracted && asset.exifInfo.orientation ? Number(asset.exifInfo.orientation) : undefined,
    });

    return {
      extracted,
      bitmap,
      convertFullsize: isConvertFullsize,
      generateFullsize: isGenerateFullsize,
      isTransparent: bitmap.isTransparent,
    };
  }

  private async generateImageThumbnails(asset: ThumbnailAsset, { image }: SystemConfig, useEdits: boolean = false) {
    // Handle embedded preview extraction for RAW files
    const original = await this.extractOriginalImage(asset, image, useEdits);
    using bitmap = original.bitmap;
    const { generateFullsize, convertFullsize, extracted, isTransparent } = original;

    const previewFormat = image.preview.format;
    this.warnOnTransparencyLoss(isTransparent, previewFormat, asset.id);

    const thumbnailFormat = image.thumbnail.format;
    this.warnOnTransparencyLoss(isTransparent, thumbnailFormat, asset.id);

    const previewFile = this.getImageFile(asset, {
      fileType: AssetFileType.Preview,
      format: previewFormat,
      isEdited: useEdits,
      isProgressive: !!image.preview.progressive && previewFormat === ImageFormat.Jpeg,
      isTransparent,
    });
    const thumbnailFile = this.getImageFile(asset, {
      fileType: AssetFileType.Thumbnail,
      format: thumbnailFormat,
      isEdited: useEdits,
      isProgressive: !!image.thumbnail.progressive && thumbnailFormat === ImageFormat.Jpeg,
      isTransparent,
    });
    this.storageCore.ensureFolders(previewFile.path);

    // generate final images
    const baseOptions = { edits: useEdits ? asset.edits : [] };
    const thumbnailOptions = {
      ...image.thumbnail,
      ...baseOptions,
      format: thumbnailFormat,
      progressive: !!image.thumbnail.progressive,
      decodingTier: THUMBNAIL_DECODING_TIER,
    };
    const previewOptions = {
      ...image.preview,
      ...baseOptions,
      format: previewFormat,
      progressive: !!image.preview.progressive,
      decodingTier: 0,
    };
    const promises = [
      this.mediaRepository.generateThumbhash(bitmap, baseOptions),
      this.mediaRepository.generateThumbnail(bitmap, thumbnailOptions, thumbnailFile.path),
      this.mediaRepository.generateThumbnail(bitmap, previewOptions, previewFile.path),
    ];

    let fullsizeFile: UpsertFileOptions | undefined;
    if (convertFullsize) {
      const fullsizeFormat = image.fullsize.format;
      this.warnOnTransparencyLoss(isTransparent, fullsizeFormat, asset.id);
      // convert a new fullsize image from the same source as the thumbnail
      fullsizeFile = this.getImageFile(asset, {
        fileType: AssetFileType.FullSize,
        format: fullsizeFormat,
        isEdited: useEdits,
        isProgressive: !!image.fullsize.progressive && fullsizeFormat === ImageFormat.Jpeg,
        isTransparent,
      });
      const fullsizeOptions = {
        ...baseOptions,
        format: fullsizeFormat,
        quality: image.fullsize.quality,
        progressive: !!image.fullsize.progressive,
        effort: image.fullsize.effort,
        decodingTier: 0,
        size: fullsizeFormat === ImageFormat.Webp ? 16_383 : undefined,
        fit: 'inside' as const,
      };
      promises.push(this.mediaRepository.generateThumbnail(bitmap, fullsizeOptions, fullsizeFile.path));
    } else if (generateFullsize && extracted && extracted.format === RawExtractedFormat.Jpeg) {
      fullsizeFile = this.getImageFile(asset, {
        fileType: AssetFileType.FullSize,
        format: extracted.format,
        isEdited: false,
        isProgressive: !!image.fullsize.progressive && image.fullsize.format === ImageFormat.Jpeg,
        isTransparent,
      });
      this.storageCore.ensureFolders(fullsizeFile.path);

      // Write the buffer to disk with essential EXIF data
      await this.storageRepository.createOrOverwriteFile(fullsizeFile.path, extracted.buffer);
      await this.mediaRepository.writeExif(
        {
          orientation: asset.exifInfo.orientation,
          colorspace: asset.exifInfo.colorspace,
        },
        fullsizeFile.path,
      );
    }

    const outputs = await Promise.all(promises);

    if (asset.exifInfo.projectionType === 'EQUIRECTANGULAR') {
      const promises = [
        this.mediaRepository.copyTagGroup('XMP-GPano', asset.originalPath, previewFile.path),
        fullsizeFile
          ? this.mediaRepository.copyTagGroup('XMP-GPano', asset.originalPath, fullsizeFile.path)
          : Promise.resolve(),
      ];
      await Promise.all(promises);
    }

    const decodedDimensions = { width: bitmap.width, height: bitmap.height };
    const fullsizeDimensions = useEdits ? getOutputDimensions(asset.edits, decodedDimensions) : decodedDimensions;

    return {
      files: fullsizeFile ? [previewFile, thumbnailFile, fullsizeFile] : [previewFile, thumbnailFile],
      thumbhash: outputs[0] as Buffer,
      fullsizeDimensions,
    };
  }

  @OnJob({ name: JobName.PersonGenerateThumbnail, queue: QueueName.ThumbnailGeneration })
  async handleGeneratePersonThumbnail({
    ownerId,
    personGroupId,
  }: JobOf<JobName.PersonGenerateThumbnail>): Promise<JobStatus> {
    const data = await this.personRepository.getDataForThumbnailGenerationJob({ ownerId, personGroupId });
    if (!data) {
      this.logger.error(`Could not generate person thumbnail for ${personGroupId}: missing data`);
      return JobStatus.Failed;
    }

    const config = await this.getConfig({ withCache: true });
    const thumbnailPath = StorageCore.getPersonThumbnailPath({ ownerId, personGroupId }, config.image.thumbnail.format);
    if (!(await generateFaceThumbnail(this.faceThumbnailRepositories, config, data, thumbnailPath))) {
      this.logger.error(`Could not generate person thumbnail for video ${personGroupId}: missing preview path`);
      return JobStatus.Failed;
    }

    await this.personRepository.update({ ownerId, personGroupId, thumbnailPath });
    if (data.thumbnailPath && data.thumbnailPath !== thumbnailPath) {
      await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: [data.thumbnailPath] } });
    }

    if (data.thumbnailPath) {
      // stand-ins were cut next to the old feature photo because it was hidden from someone; the next request cuts
      // them again if the new one is hidden too
      await this.storageRepository.unlinkDir(
        StorageCore.getPersonFallbackFolder({ personGroupId, thumbnailPath: data.thumbnailPath }),
        { recursive: true, force: true },
      );
    }

    return JobStatus.Success;
  }

  private async generateVideoThumbnails(asset: ThumbnailAsset, { ffmpeg, image }: SystemConfig) {
    const { videoStream, format } = asset;
    if (!videoStream || !format) {
      throw new Error(`Missing video metadata for asset ${asset.id}`);
    }

    const previewFile = this.getImageFile(asset, {
      fileType: AssetFileType.Preview,
      format: image.preview.format,
      isEdited: false,
      isProgressive: !!image.preview.progressive && image.preview.format === ImageFormat.Jpeg,
      isTransparent: false,
    });
    const thumbnailFile = this.getImageFile(asset, {
      fileType: AssetFileType.Thumbnail,
      format: image.thumbnail.format,
      isEdited: false,
      isProgressive: !!image.thumbnail.progressive && image.thumbnail.format === ImageFormat.Jpeg,
      isTransparent: false,
    });
    this.storageCore.ensureFolders(previewFile.path);

    const command = ThumbnailConfig.create(ffmpeg).getCommand(TranscodeTarget.Video, videoStream, undefined, format);
    const frame = await this.mediaRepository.getVideoFrame(asset.originalPath, command);
    using bitmap = await this.mediaRepository.decodeImage(frame, {
      profile: image.colorspace,
      strict: process.env.IMMICH_PROCESS_INVALID_IMAGES !== 'true',
      size: image.preview.size,
    });

    const thumbnailOptions = {
      ...image.thumbnail,
      edits: [],
      progressive: !!image.thumbnail.progressive,
      decodingTier: THUMBNAIL_DECODING_TIER,
    };
    const previewOptions = { ...image.preview, edits: [], progressive: !!image.preview.progressive, decodingTier: 0 };
    const [thumbhash] = await Promise.all([
      this.mediaRepository.generateThumbhash(bitmap, {}),
      this.mediaRepository.generateThumbnail(bitmap, thumbnailOptions, thumbnailFile.path),
      this.mediaRepository.generateThumbnail(bitmap, previewOptions, previewFile.path),
    ]);

    return {
      files: [previewFile, thumbnailFile],
      thumbhash,
      fullsizeDimensions: { width: videoStream.width, height: videoStream.height },
    };
  }

  @OnJob({ name: JobName.AssetEncodeVideoQueueAll, queue: QueueName.VideoConversion })
  async handleQueueVideoConversion(job: JobOf<JobName.AssetEncodeVideoQueueAll>): Promise<JobStatus> {
    const { force } = job;

    for await (const assets of batched(this.assetJobRepository.streamForVideoConversion(force))) {
      await this.jobRepository.queueAll(
        assets.map((asset) => ({ name: JobName.AssetEncodeVideo, data: { id: asset.id } })),
      );
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetEncodeVideo, queue: QueueName.VideoConversion })
  async handleVideoConversion({ id }: JobOf<JobName.AssetEncodeVideo>): Promise<JobStatus> {
    const asset = await this.assetJobRepository.getForVideoConversion(id);
    if (!asset) {
      return JobStatus.Failed;
    }

    const input = asset.originalPath;
    const output = StorageCore.getEncodedVideoPath(asset);
    this.storageCore.ensureFolders(output);

    const { videoStream, format } = asset;
    const audioStream = asset.audioStream ?? undefined;
    if (!videoStream || !format) {
      this.logger.warn(`Skipped transcoding for asset ${asset.id}: missing metadata; re-run extraction first`);
      return JobStatus.Failed;
    }
    if (!videoStream.height || !videoStream.width) {
      this.logger.warn(`Skipped transcoding for asset ${asset.id}: no video dimensions`);
      return JobStatus.Failed;
    }

    let { ffmpeg } = await this.getConfig({ withCache: true });
    const target = this.getTranscodeTarget(ffmpeg, videoStream, audioStream);
    if (target === TranscodeTarget.None && !this.isRemuxRequired(ffmpeg, format)) {
      const encodedVideo = getAssetFile(asset.files, AssetFileType.EncodedVideo, { isEdited: false });
      if (encodedVideo) {
        this.logger.log(`Transcoded video exists for asset ${asset.id}, but is no longer required. Deleting...`);
        await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: [encodedVideo.path] } });
        await this.assetRepository.deleteFiles([encodedVideo]);
        // the edited video was made from the transcoded one
        await this.regenerateEditedVideo(asset.id);
      } else {
        this.logger.verbose(`Asset ${asset.id} does not require transcoding based on current policy, skipping`);
      }

      return JobStatus.Skipped;
    }

    const command = BaseConfig.create(ffmpeg, this.videoInterfaces).getCommand(target, videoStream, audioStream);
    if (ffmpeg.accel === TranscodeHardwareAcceleration.Disabled) {
      this.logger.log(`Transcoding video ${asset.id} without hardware acceleration`);
    } else {
      this.logger.log(
        `Transcoding video ${asset.id} with ${ffmpeg.accel.toUpperCase()}-accelerated encoding and${ffmpeg.accelDecode ? '' : ' software'} decoding`,
      );
    }

    try {
      await this.mediaRepository.transcode(input, output, command);
    } catch (error: any) {
      this.logger.error(`Error occurred during transcoding: ${error.message}`);
      if (ffmpeg.accel === TranscodeHardwareAcceleration.Disabled) {
        return JobStatus.Failed;
      }

      let isPartialFallbackSuccess = false;
      if (ffmpeg.accelDecode) {
        try {
          this.logger.error(`Retrying with ${ffmpeg.accel.toUpperCase()}-accelerated encoding and software decoding`);
          ffmpeg = { ...ffmpeg, accelDecode: false };
          const command = BaseConfig.create(ffmpeg, this.videoInterfaces).getCommand(target, videoStream, audioStream);
          await this.mediaRepository.transcode(input, output, command);
          isPartialFallbackSuccess = true;
        } catch (error: any) {
          this.logger.error(`Error occurred during transcoding: ${error.message}`);
        }
      }

      if (!isPartialFallbackSuccess) {
        this.logger.error(`Retrying with ${ffmpeg.accel.toUpperCase()} acceleration disabled`);
        ffmpeg = { ...ffmpeg, accel: TranscodeHardwareAcceleration.Disabled };
        const command = BaseConfig.create(ffmpeg, this.videoInterfaces).getCommand(target, videoStream, audioStream);
        await this.mediaRepository.transcode(input, output, command);
      }
    }

    this.logger.log(`Successfully encoded ${asset.id}`);

    await this.assetRepository.upsertFile({
      assetId: asset.id,
      type: AssetFileType.EncodedVideo,
      path: output,
      isEdited: false,
    });
    await this.regenerateEditedVideo(asset.id);

    return JobStatus.Success;
  }

  private async regenerateEditedVideo(id: string) {
    const edits = await this.assetEditRepository.getAll(id);
    if (edits.length > 0) {
      await this.generateEditedVideo(id);
    }
  }

  private getTranscodeTarget(
    config: ConfigFFmpegDto,
    videoStream: VideoStreamInfo,
    audioStream?: AudioStreamInfo,
  ): TranscodeTarget {
    const isAudioTranscodeRequired = this.isAudioTranscodeRequired(config, audioStream);
    const isVideoTranscodeRequired = this.isVideoTranscodeRequired(config, videoStream);

    if (isAudioTranscodeRequired && isVideoTranscodeRequired) {
      return TranscodeTarget.All;
    }

    if (isAudioTranscodeRequired) {
      return TranscodeTarget.Audio;
    }

    if (isVideoTranscodeRequired) {
      return TranscodeTarget.Video;
    }

    return TranscodeTarget.None;
  }

  private isAudioTranscodeRequired(ffmpegConfig: ConfigFFmpegDto, stream?: AudioStreamInfo): boolean {
    if (!stream) {
      return false;
    }

    switch (ffmpegConfig.transcode) {
      case TranscodePolicy.Disabled: {
        return false;
      }
      case TranscodePolicy.All: {
        return true;
      }
      case TranscodePolicy.Required:
      case TranscodePolicy.Optimal:
      case TranscodePolicy.Bitrate: {
        return !ffmpegConfig.acceptedAudioCodecs.includes(stream.codecName as AudioCodec);
      }
      default: {
        throw new Error(`Unsupported transcode policy: ${ffmpegConfig.transcode}`);
      }
    }
  }

  private isVideoTranscodeRequired(ffmpegConfig: ConfigFFmpegDto, stream: VideoStreamInfo): boolean {
    const isScalingEnabled = ffmpegConfig.targetResolution !== 'original';
    const targetRes = Number.parseInt(ffmpegConfig.targetResolution);
    const isLargerThanTargetRes = isScalingEnabled && Math.min(stream.height, stream.width) > targetRes;
    const maxBitrate = this.parseBitrateToBps(ffmpegConfig.maxBitrate);
    const isLargerThanTargetBitrate = maxBitrate > 0 && stream.bitrate > maxBitrate;

    const isTargetVideoCodec = ffmpegConfig.acceptedVideoCodecs.includes(stream.codecName as VideoCodec);
    const isRequired = !isTargetVideoCodec || !stream.pixelFormat.endsWith('420p');

    switch (ffmpegConfig.transcode) {
      case TranscodePolicy.Disabled: {
        return false;
      }
      case TranscodePolicy.All: {
        return true;
      }
      case TranscodePolicy.Required: {
        return isRequired;
      }
      case TranscodePolicy.Optimal: {
        return isRequired || isLargerThanTargetRes;
      }
      case TranscodePolicy.Bitrate: {
        return isRequired || isLargerThanTargetBitrate;
      }
      default: {
        throw new Error(`Unsupported transcode policy: ${ffmpegConfig.transcode}`);
      }
    }
  }

  private isRemuxRequired(
    ffmpegConfig: ConfigFFmpegDto,
    { formatName, formatLongName, isFragmented }: VideoFormat,
  ): boolean {
    if (ffmpegConfig.transcode === TranscodePolicy.Disabled) {
      return false;
    }

    const formatLongNameMapping: Record<string, VideoContainer> = {
      'QuickTime / MOV': VideoContainer.Mov,
      'Matroska / WebM': VideoContainer.Webm,
    };

    const name = (formatLongName ? formatLongNameMapping[formatLongName] : undefined) ?? (formatName as VideoContainer);

    return isFragmented || (name !== VideoContainer.Mp4 && !ffmpegConfig.acceptedContainers.includes(name));
  }

  isSRGB({
    colorspace,
    profileDescription,
    bitsPerSample,
  }: {
    colorspace: string | null;
    profileDescription: string | null;
    bitsPerSample: number | null;
  }): boolean {
    if (colorspace || profileDescription) {
      return [colorspace, profileDescription].some((s) => s?.toLowerCase().includes('srgb'));
    }
    if (bitsPerSample) {
      // assume sRGB for 8-bit images with no color profile or colorspace metadata
      return bitsPerSample === 8;
    }
    // assume sRGB for images with no relevant metadata
    return true;
  }

  private parseBitrateToBps(bitrateString: string) {
    const bitrateValue = Number.parseInt(bitrateString);

    if (Number.isNaN(bitrateValue)) {
      this.logger.log(`Maximum bitrate '${bitrateString} is not a number and will be ignored.`);
      return 0;
    }

    if (bitrateString.toLowerCase().endsWith('k')) {
      return bitrateValue * 1000; // Kilobits per second to bits per second
    }
    if (bitrateString.toLowerCase().endsWith('m')) {
      return bitrateValue * 1_000_000; // Megabits per second to bits per second
    }
    return bitrateValue;
  }

  private async syncFiles(
    oldFiles: (AssetFile & { isProgressive: boolean; isTransparent: boolean })[],
    newFiles: UpsertFileOptions[],
  ) {
    const toUpsert: UpsertFileOptions[] = [];
    const pathsToDelete: string[] = [];
    const toDelete = new Set(oldFiles);

    for (const newFile of newFiles) {
      const existingFile = oldFiles.find((file) => file.type === newFile.type && file.isEdited === newFile.isEdited);
      if (existingFile) {
        toDelete.delete(existingFile);
      }

      // upsert new file path
      // eslint-disable-next-line unicorn/prefer-continue
      if (
        existingFile?.path !== newFile.path ||
        existingFile.isProgressive !== newFile.isProgressive ||
        existingFile.isTransparent !== newFile.isTransparent
      ) {
        toUpsert.push(newFile);

        // delete old file from disk
        if (existingFile && existingFile.path !== newFile.path) {
          this.logger.debug(
            `Deleting old ${newFile.type} image for asset ${newFile.assetId} in favor of a replacement`,
          );
          pathsToDelete.push(existingFile.path);
        }
      }
    }

    if (toUpsert.length > 0) {
      await this.assetRepository.upsertFiles(toUpsert);
    }

    if (toDelete.size > 0) {
      const toDeleteArray = [...toDelete];
      for (const file of toDeleteArray) {
        pathsToDelete.push(file.path);
      }
      await this.assetRepository.deleteFiles(toDeleteArray);
    }

    if (pathsToDelete.length > 0) {
      await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: pathsToDelete } });
    }
  }

  private async generateEditedThumbnails(asset: ThumbnailAsset, config: SystemConfig, previewPath?: string) {
    if (asset.type === AssetType.Video) {
      return asset.edits.length > 0 ? this.generateEditedVideoThumbnails(asset, config, previewPath) : undefined;
    }

    if (asset.type !== AssetType.Image || (asset.files.length === 0 && asset.edits.length === 0)) {
      return;
    }

    const generated = asset.edits.length > 0 ? await this.generateImageThumbnails(asset, config, true) : undefined;

    const crop = asset.edits.find((e) => e.action === AssetEditAction.Crop);
    const cropBox = crop
      ? {
          x1: crop.parameters.x,
          y1: crop.parameters.y,
          x2: crop.parameters.x + crop.parameters.width,
          y2: crop.parameters.y + crop.parameters.height,
        }
      : undefined;

    const originalDimensions = getDimensions(asset.exifInfo!);
    const assetFaces = await this.personRepository.getFaces(asset.id, { viewingUserId: asset.ownerId });
    const ocrData = await this.ocrRepository.getByAssetId(asset.id, {});

    const faceStatuses = checkFaceVisibility(assetFaces, originalDimensions, cropBox);
    await this.personRepository.updateVisibility(faceStatuses.visible, faceStatuses.hidden);

    const ocrStatuses = checkOcrVisibility(ocrData, originalDimensions, cropBox);
    const searchText = (cropBox ? ocrStatuses.visible : ocrData)
      .flatMap(({ text }) => tokenizeForSearch(text))
      .join(' ');
    await this.ocrRepository.updateOcrVisibilities(asset.id, ocrStatuses.visible, ocrStatuses.hidden, searchText);

    return generated;
  }

  /** Edited thumbnails of a video are its preview frame with the edits applied. Videos can only be rotated. */
  private async generateEditedVideoThumbnails(asset: ThumbnailAsset, { image }: SystemConfig, previewPath?: string) {
    const source = previewPath ?? getAssetFile(asset.files, AssetFileType.Preview, { isEdited: false })?.path;
    if (!source) {
      // the video of a live photo has no thumbnails of its own
      return;
    }

    const previewFormat = image.preview.format;
    const thumbnailFormat = image.thumbnail.format;
    const previewFile = this.getImageFile(asset, {
      fileType: AssetFileType.Preview,
      format: previewFormat,
      isEdited: true,
      isProgressive: !!image.preview.progressive && previewFormat === ImageFormat.Jpeg,
      isTransparent: false,
    });
    const thumbnailFile = this.getImageFile(asset, {
      fileType: AssetFileType.Thumbnail,
      format: thumbnailFormat,
      isEdited: true,
      isProgressive: !!image.thumbnail.progressive && thumbnailFormat === ImageFormat.Jpeg,
      isTransparent: false,
    });
    this.storageCore.ensureFolders(previewFile.path);

    // the preview frame is already upright (it carries no orientation), so only the edits turn it
    using bitmap = await this.mediaRepository.decodeImage(source, {
      profile: image.colorspace,
      strict: process.env.IMMICH_PROCESS_INVALID_IMAGES !== 'true',
    });
    const baseOptions = { edits: asset.edits };
    const thumbnailOptions = {
      ...image.thumbnail,
      ...baseOptions,
      progressive: !!image.thumbnail.progressive,
      decodingTier: THUMBNAIL_DECODING_TIER,
    };
    const previewOptions = {
      ...image.preview,
      ...baseOptions,
      progressive: !!image.preview.progressive,
      decodingTier: 0,
    };
    const [thumbhash] = await Promise.all([
      this.mediaRepository.generateThumbhash(bitmap, baseOptions),
      this.mediaRepository.generateThumbnail(bitmap, thumbnailOptions, thumbnailFile.path),
      this.mediaRepository.generateThumbnail(bitmap, previewOptions, previewFile.path),
    ]);

    return {
      files: [previewFile, thumbnailFile],
      thumbhash,
      fullsizeDimensions: getOutputDimensions(asset.edits, getDimensions(asset.exifInfo)),
    };
  }

  /**
  An edited video plays from its own file: the video that would play otherwise (the transcoded copy, else the
  original) with the rotation of the edits written to its display matrix. The streams are copied, not re-encoded.
  */
  private async generateEditedVideo(id: string) {
    const asset = await this.assetJobRepository.getForVideoConversion(id);
    if (!asset) {
      return;
    }

    const rotation = getEditRotation(await this.assetEditRepository.getAll(id));
    const editedVideo = getAssetFile(asset.files, AssetFileType.EncodedVideo, { isEdited: true });
    if (rotation === 0) {
      if (editedVideo) {
        await this.assetRepository.deleteFiles([editedVideo]);
        await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: [editedVideo.path] } });
      }
      return;
    }

    const encodedVideo = getAssetFile(asset.files, AssetFileType.EncodedVideo, { isEdited: false });
    const input = encodedVideo?.path ?? asset.originalPath;
    const output = StorageCore.getEncodedVideoPath(asset, true);
    // written next to the old file and renamed over it, so a player that has the old one open keeps working
    const temporaryOutput = output.replace(/\.mp4$/, '.tmp.mp4');
    this.storageCore.ensureFolders(output);

    try {
      const { videoStreams } = await this.mediaRepository.probe(input);
      const displayRotation = getVideoDisplayRotation(videoStreams[0]?.rotation ?? 0, rotation);
      await this.mediaRepository.transcode(input, temporaryOutput, {
        inputOptions: ['-display_rotation', String(displayRotation)],
        outputOptions: ['-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-movflags', 'faststart'],
        twoPass: false,
        progress: { frameCount: 0, percentInterval: 0 },
      });
    } catch (error: any) {
      this.logger.warn(`Could not rotate video ${id} without re-encoding it, transcoding instead: ${error?.message}`);
      await this.transcodeEditedVideo(asset, rotation, temporaryOutput);
    }

    await this.storageRepository.rename(temporaryOutput, output);
    await this.assetRepository.upsertFile({
      assetId: asset.id,
      type: AssetFileType.EncodedVideo,
      path: output,
      isEdited: true,
    });
    this.logger.log(`Rotated video ${id} by ${rotation} degrees`);
  }

  private async transcodeEditedVideo(asset: VideoConversionAsset, rotation: number, output: string) {
    const { ffmpeg } = await this.getConfig({ withCache: true });
    const videoStream = {
      ...asset.videoStream,
      rotation: getVideoDisplayRotation(asset.videoStream.rotation, rotation),
    };
    // software encoding, as this only runs for sources that cannot be copied into an mp4
    const command = BaseConfig.create(
      { ...ffmpeg, accel: TranscodeHardwareAcceleration.Disabled },
      this.videoInterfaces,
    ).getCommand(TranscodeTarget.All, videoStream, asset.audioStream ?? undefined);
    // ffmpeg turns the frames by the display matrix, so overriding it bakes the rotation in
    command.inputOptions.push('-display_rotation', String(videoStream.rotation));
    await this.mediaRepository.transcode(asset.originalPath, output, command);
  }

  private warnOnTransparencyLoss(isTransparent: boolean, format: ImageFormat, assetId: string) {
    if (isTransparent && format === ImageFormat.Jpeg) {
      this.logger.warn(
        `Asset ${assetId} has transparency but the configured format is ${format} which does not support it, consider using a format that does, such as ${ImageFormat.Webp}`,
      );
    }
  }

  private getImageFile(
    asset: ThumbnailPathEntity,
    options: ImagePathOptions & { isProgressive: boolean; isTransparent: boolean },
  ) {
    const path = StorageCore.getImagePath(asset, options);
    return {
      assetId: asset.id,
      type: options.fileType,
      path,
      isEdited: options.isEdited,
      isProgressive: options.isProgressive,
      isTransparent: options.isTransparent,
    };
  }
}
