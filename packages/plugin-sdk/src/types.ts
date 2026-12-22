import type {
  AssetTypeEnum,
  AssetVisibility,
  TagResponseDto,
  WorkflowType,
} from '@immich/sdk';

type DeepPartial<T> = T extends Date
  ? T
  : T extends Record<string, unknown>
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T extends Array<infer R>
      ? DeepPartial<R>[]
      : T;

export type WorkflowEventMap = {
  [WorkflowType.AssetV1]: AssetV1;
  // [WorkflowType.AssetPersonV1]: AssetPersonV1;
} & { [K in WorkflowType]: unknown };

export type WorkflowEventData<T extends WorkflowType> = WorkflowEventMap[T];

export enum WorkflowTrigger {
  AssetCreate = 'AssetCreate',
  AssetMetadataExtraction = 'AssetMetadataExtraction',
  AssetOcrExtraction = 'AssetOcrExtraction',
  AssetTagged = 'AssetTagged',
  AssetPeopleChanged = 'AssetPeopleChanged',
  // PersonRecognized = 'PersonRecognized',
}

export type WorkflowEventPayload<
  T extends WorkflowType,
  TConfig = WorkflowStepConfig,
> = {
  trigger: WorkflowTrigger;
  type: T;
  data: WorkflowEventData<T>;
  config: TConfig;
  workflow: {
    id: string;
    authToken: string;
    stepId: string;
    debug?: boolean;
  };
};

export type WorkflowChanges<T extends WorkflowType> = DeepPartial<
  WorkflowEventData<T>
>;

export type WorkflowResponse<T extends WorkflowType> = {
  workflow?: {
    /** stop the workflow */
    continue?: boolean;
  };
  changes?: WorkflowChanges<T>;
  /** data to be passed to the next workflow step */
  data?: Record<string, unknown>;
  /** update step config */
  config?: WorkflowStepConfig;
};

export type WorkflowStepConfig = {
  [key: string]: ConfigValue;
};

export type ConfigValue =
  | string
  | number
  | boolean
  | null
  | ConfigValue[]
  | { [key: string]: ConfigValue };

export type AssetV1 = {
  asset: {
    id: string;
    ownerId: string;
    type: AssetTypeEnum;
    originalPath: string;
    fileCreatedAt: string;
    fileModifiedAt: string;
    isFavorite: boolean;
    checksum: Buffer; // sha1 checksum
    livePhotoVideoId: string | null;
    updatedAt: string;
    createdAt: string;
    originalFileName: string;
    isOffline: boolean;
    libraryId: string | null;
    isExternal: boolean;
    deletedAt: string | null;
    localDateTime: string;
    stackId: string | null;
    duplicateId: string | null;
    visibility: AssetVisibility;
    isEdited: boolean;
    /** width as displayed, after the orientation is applied */
    width: number | null;
    /** height as displayed, after the orientation is applied */
    height: number | null;
    tags: TagResponseDto[];
    exifInfo: {
      make: string | null;
      model: string | null;
      exifImageWidth: number | null;
      exifImageHeight: number | null;
      fileSizeInByte: number | null;
      orientation: string | null;
      dateTimeOriginal: string | null;
      modifyDate: string | null;
      lensModel: string | null;
      fNumber: number | null;
      focalLength: number | null;
      iso: number | null;
      latitude: number | null;
      longitude: number | null;
      city: string | null;
      state: string | null;
      country: string | null;
      description: string | null;
      fps: number | null;
      exposureTime: string | null;
      livePhotoCID: string | null;
      timeZone: string | null;
      projectionType: string | null;
      profileDescription: string | null;
      colorspace: string | null;
      bitsPerSample: number | null;
      autoStackId: string | null;
      rating: number | null;
      tags: string[] | null;
      updatedAt: string | null;
    } | null;
    /** visible text recognized in the asset, one entry per line, in reading order (AssetOcrExtraction trigger only) */
    ocr?: AssetOcrLineV1[];
    /** the people of the asset owner that have a visible face or mark in the asset */
    people?: AssetV1Person[];
    /**
     * the people that were added to the asset by the change that started the workflow (AssetPeopleChanged trigger
     * only). A run over existing assets or a preview has everyone in the asset here
     */
    peopleAdded?: AssetV1Person[];
    /** the people that were removed from the asset by the change that started the workflow (AssetPeopleChanged trigger only) */
    peopleRemoved?: AssetV1Person[];
  };
};

export type AssetV1Person = {
  id: string;
  name: string;
};

export type AssetOcrLineV1 = {
  text: string;
  /** confidence of the recognized text, between 0 and 1 */
  textScore: number;
  /** confidence of the text box, between 0 and 1 */
  boxScore: number;
  /** corners of the text box, normalized between 0 and 1 (top left, top right, bottom right, bottom left) */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x3: number;
  y3: number;
  x4: number;
  y4: number;
};

// export type AssetPersonV1 = AssetV1 & {
//   person: {
//     id: string;
//     name: string;
//   };
// };
