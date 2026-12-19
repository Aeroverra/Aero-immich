// Public API of the pure takeout library (spec section 5.4). B consumes only these exports.

export { ANALYSIS_REASONS } from 'src/takeout/types.js';
export type {
  AlbumFromJson,
  AnalysisReason,
  ArchiveBrowserIndex,
  ArchiveEntryInfo,
  ArchiveKind,
  AssetMetadataFromJson,
  BurstMode,
  CaptureExifInput,
  CaptureTimeInput,
  CaptureTimeResult,
  CatalogInput,
  CatalogStatus,
  CatalogSummary,
  CompactGoogleJson,
  Completeness,
  CounterRow,
  DateRange,
  DetectedExport,
  DetectedPart,
  DeviceClass,
  EntryHandler,
  EntryKind,
  EntryOpener,
  ExportAnalysis,
  ExportAnalysisInput,
  ExportAnalysisPart,
  FileFingerprint,
  FolderFile,
  GoogleMetadata,
  GroupKind,
  HeicJpgMode,
  ImageSample,
  ImageSampleResult,
  ImportPlan,
  LastReadAnalysis,
  MatcherName,
  PartName,
  PlanAction,
  PlanContext,
  PlannedAssetData,
  PlannedFile,
  PlannedGroup,
  RawJpgMode,
  ReadMeter,
  RotatePair,
  Rotation,
  RunPartStatus,
  SizeCheck,
  TakeoutCounters,
  TakeoutReadStats,
  TakeoutRunPartStats,
  TakeoutSettings,
  TemplateVars,
  UnreadablePart,
  VideoBoostMode,
  WalkOptions,
  WalkResult,
  WalkSourceOptions,
  ZoneSource,
} from 'src/takeout/types.js';

export { compareBytes, sortBytes } from 'src/takeout/byte-order.js';
export { nfc } from 'src/takeout/paths.js';

export { parseArchiveBrowser, parseSizeText } from 'src/takeout/archive-browser.js';
export { SIZE_RATIO_LOW, SIZE_RATIO_SHORT, analyzeExport, crossCheckIndex } from 'src/takeout/export-analysis.js';
export { groupExports, parsePartName, takeoutTagName } from 'src/takeout/part-names.js';

export { readArchiveEntry, readZipDirectory, readZipEntriesAt, walkArchive } from 'src/takeout/archive-reader.js';
export type { ZipDirectory, ZipDirectoryEntry } from 'src/takeout/archive-reader.js';
export { ByteLease, ByteSemaphore } from 'src/takeout/byte-semaphore.js';
export { ChecksumSet } from 'src/takeout/checksum-set.js';
export {
  ArchiveChangedError,
  ArchiveDataError,
  EntryDataError,
  GzipIntegrityError,
  PartMissingError,
  isArchiveDataError,
  messageOf,
} from 'src/takeout/errors.js';
export {
  FileSource,
  fingerprintOf,
  isTransportError,
  newReadMeter,
  nodeFileSourceFs,
  realClock,
  sameFingerprint,
} from 'src/takeout/file-source.js';
export type { FileHandleLike, FileSourceClock, FileSourceFs, FileSourceOptions } from 'src/takeout/file-source.js';
export { Gate, ReadThrottle, allGates, realThrottleClock } from 'src/takeout/flow-control.js';
export type { GateChange, ReadGate, ThrottleClock } from 'src/takeout/flow-control.js';
export { groupEdges, orderGroups } from 'src/takeout/group-order.js';
export type { GroupOrderRow } from 'src/takeout/group-order.js';
export { hashTap, sha1 } from 'src/takeout/hashing.js';
export { pathKey } from 'src/takeout/path-key.js';
export { chooseReadMode, decideAfterHash, decideAfterProbe, hex } from 'src/takeout/staging-policy.js';
export type { ReadMode, StageDecision, StagingLimits, StagingView } from 'src/takeout/staging-policy.js';

export { EDITED_NAME_RE, isEditedCopy, originalNameOfEdited, samplePairsToKeep } from 'src/takeout/edited.js';
export { computeImageSample, detectRotationFromSamples, rotateSample } from 'src/takeout/image-sample.js';
export { classifyEntry, isDecodable } from 'src/takeout/media-types.js';

export {
  albumFromJson,
  asMetadata,
  compactGoogleJson,
  googlePhotosExtra,
  isAlbum,
  isAsset,
  parseGoogleJson,
  sanitizedTitle,
  withGoogleAccount,
} from 'src/takeout/google-json.js';

export { DEFAULT_BANNED_PATTERNS } from 'src/takeout/banned.js';
export { buildCatalog } from 'src/takeout/catalog.js';
export type { CatalogAsset, TakeoutCatalog } from 'src/takeout/catalog.js';

export {
  DEFAULT_TAKEOUT_SETTINGS,
  mergeSettings,
  renderTemplate,
  runTags,
  validateSettings,
} from 'src/takeout/settings.js';

export { inRange, parseDateRange } from 'src/takeout/date-range.js';

export { countersFromRows, emptyCounters } from 'src/takeout/counters.js';
export { planImport, sampleRotationProbe } from 'src/takeout/planner.js';
export {
  classifyDevice,
  resolveCaptureTime,
  sidecarDateString,
  toLuxonZone,
  wallTimeAsUtc,
} from 'src/takeout/timezone.js';
