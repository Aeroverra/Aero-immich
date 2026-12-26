import { Injectable } from '@nestjs/common';
import { Duration } from 'luxon';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { MachineLearningConfig } from 'src/dtos/config.dto.js';
import { PetSpecies } from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';

/** the longest a long machine learning request may take */
const LONG_REQUEST_TIMEOUT = Duration.fromObject({ hours: 6 }).as('milliseconds');

/** POSTs form data like fetch, but without its 300 s header and body timeouts, aborting only after `timeout` ms */
const postWithoutTimeout = async (url: URL, formData: FormData, timeout: number): Promise<Response> => {
  // encodes the form the same way fetch does
  const encoded = new Request(url, { method: 'POST', body: formData });
  const body = Buffer.from(await encoded.arrayBuffer());
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;

  return new Promise((resolve, reject) => {
    const request = send(
      url,
      {
        method: 'POST',
        headers: { 'content-type': encoded.headers.get('content-type') ?? '', 'content-length': body.length },
        signal: AbortSignal.timeout(timeout),
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () =>
          resolve(
            new Response(new Uint8Array(Buffer.concat(chunks)), {
              status: response.statusCode,
              statusText: response.statusMessage,
            }),
          ),
        );
      },
    );
    request.on('error', reject);
    request.end(body);
  });
};

export interface BoundingBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export enum ModelTask {
  FACIAL_RECOGNITION = 'facial-recognition',
  FACE_ATTRIBUTES = 'face-attributes',
  IMAGE_QUALITY = 'image-quality',
  SEARCH = 'clip',
  OCR = 'ocr',
  SPEECH_TO_TEXT = 'speech-to-text',
  PET_RECOGNITION = 'pet-recognition',
}

export enum ModelType {
  DETECTION = 'detection',
  LANDMARKS = 'landmarks',
  PIPELINE = 'pipeline',
  QUALITY = 'quality',
  RECOGNITION = 'recognition',
  TEXTUAL = 'textual',
  TRANSCRIPTION = 'transcription',
  VISUAL = 'visual',
  OCR = 'ocr',
}

export type ModelPayload = { imagePath: string } | { image: Buffer } | { text: string } | { audio: Buffer };

type ModelOptions = { modelName: string };

export type FaceRotationRetryOptions = { minScore: number; minCandidateScore: number };
export type FaceDetectionOptions = ModelOptions & {
  minScore: number;
  rotationRetry?: FaceRotationRetryOptions & { enabled: boolean };
};
export type OcrOptions = ModelOptions & {
  minDetectionScore: number;
  minRecognitionScore: number;
  maxResolution: number;
};
type VisualResponse = { imageHeight: number; imageWidth: number };
export type ClipVisualRequest = { [ModelTask.SEARCH]: { [ModelType.VISUAL]: ModelOptions } };
export type ClipVisualResponse = { [ModelTask.SEARCH]: string } & VisualResponse;

export type ClipTextualRequest = { [ModelTask.SEARCH]: { [ModelType.TEXTUAL]: ModelOptions } };
export type ClipTextualResponse = { [ModelTask.SEARCH]: string };

export type OCR = {
  text: string[];
  box: number[];
  boxScore: number[];
  textScore: number[];
};

export type OcrRequest = {
  [ModelTask.OCR]: {
    [ModelType.DETECTION]: ModelOptions & { options: { minScore: number; maxResolution: number } };
    [ModelType.RECOGNITION]: ModelOptions & { options: { minScore: number } };
  };
};
export type OcrResponse = { [ModelTask.OCR]: OCR } & VisualResponse;

export type FacialRecognitionRequest = {
  [ModelTask.FACIAL_RECOGNITION]: {
    [ModelType.DETECTION]: ModelOptions & { options: { minScore: number; rotationRetry?: FaceRotationRetryOptions } };
    [ModelType.RECOGNITION]: ModelOptions;
  };
};

export interface Face {
  boundingBox: BoundingBox;
  embedding: string;
  score: number;
}

/** A face the detector saw without accepting it, as it was last seen and how far the image was turned for it. */
export interface FaceCandidate {
  boundingBox: BoundingBox;
  score: number;
  landmarks: [number, number][];
  angle: number;
}

/** A service that turns the image for faces that are not upright answers the candidates beside the faces. */
export type FacesWithCandidates = { faces: Face[]; candidates: FaceCandidate[] };

export type FacialRecognitionResponse = {
  [ModelTask.FACIAL_RECOGNITION]: Face[] | FacesWithCandidates;
} & VisualResponse;

/** The image quality measures have no model file, the name identifies how they were computed. */
export const IMAGE_QUALITY_MODEL_NAME = 'laplacian';

/** A face box in the coordinates of the image size it was stored with. */
export type FaceAttributesBox = BoundingBox & { imageWidth: number; imageHeight: number };
export type FaceAttributesOptions = ModelOptions & { faces: FaceAttributesBox[] };

export type FaceAttributes = {
  detected: boolean;
  eyeBlinkLeft: number | null;
  eyeBlinkRight: number | null;
  smile: number | null;
  yaw: number | null;
  pitch: number | null;
  roll: number | null;
  sharpness: number | null;
};

export type ImageQuality = { sharpness: number; exposureClipped: number; brightness: number };

export type FaceAttributesRequest = {
  [ModelTask.FACE_ATTRIBUTES]: {
    [ModelType.LANDMARKS]: ModelOptions & { options: { faces: FaceAttributesBox[] } };
  };
  [ModelTask.IMAGE_QUALITY]: { [ModelType.QUALITY]: ModelOptions };
};
export type FaceAttributesResponse = {
  [ModelTask.FACE_ATTRIBUTES]: FaceAttributes[];
  [ModelTask.IMAGE_QUALITY]: ImageQuality;
} & VisualResponse;

export type TranscriptionOptions = ModelOptions & {
  /** language code of the speech, empty to detect it */
  language: string;
  computeType: string;
};

export type TranscriptionRequest = {
  [ModelTask.SPEECH_TO_TEXT]: {
    [ModelType.TRANSCRIPTION]: ModelOptions & {
      options: { language: string | null; computeType: string; vadFilter: boolean };
    };
  };
};

export type TranscriptionSegment = {
  /** seconds */
  start: number;
  /** seconds */
  end: number;
  text: string;
};

export type Transcription = {
  language: string | null;
  languageProbability: number | null;
  /** seconds of audio */
  duration: number;
  segments: TranscriptionSegment[];
};

export type TranscriptionResponse = { [ModelTask.SPEECH_TO_TEXT]: Transcription };

export type PetRecognitionOptions = ModelOptions & { detectionModelName: string; minScore: number };

export type PetRecognitionRequest = {
  [ModelTask.PET_RECOGNITION]: {
    [ModelType.DETECTION]: ModelOptions & { options: { minScore: number } };
    [ModelType.RECOGNITION]: ModelOptions;
  };
};

/** A dog or cat, boxed as the whole animal */
export interface DetectedPet {
  boundingBox: BoundingBox;
  embedding: string;
  score: number;
  species: PetSpecies;
}

export type PetRecognitionResponse = { [ModelTask.PET_RECOGNITION]: DetectedPet[] } & VisualResponse;

export type ImageAnalysisRequest = Partial<ClipVisualRequest & FacialRecognitionRequest>;
export type ImageAnalysisResponse = Partial<
  { [ModelTask.SEARCH]: string } & { [ModelTask.FACIAL_RECOGNITION]: Face[] | FacesWithCandidates }
> &
  VisualResponse;

export type MachineLearningRequest =
  | ClipVisualRequest
  | ClipTextualRequest
  | FacialRecognitionRequest
  | FaceAttributesRequest
  | OcrRequest
  | TranscriptionRequest
  | PetRecognitionRequest
  | ImageAnalysisRequest;
export type TextEncodingOptions = ModelOptions & { language?: string };

// how long a server that refused the options of a request is asked without them before they are tried again
const OLDER_SERVER_MINUTES = 10;

@Injectable()
export class MachineLearningRepository {
  private healthyMap: Record<string, boolean> = {};
  private olderUntil: Record<string, number> = {};
  private interval?: ReturnType<typeof setInterval>;
  private _config?: MachineLearningConfig;

  private get config(): MachineLearningConfig {
    if (!this._config) {
      throw new Error('Machine learning repository not been setup');
    }

    return this._config;
  }

  constructor(private logger: LoggingRepository) {
    this.logger.setContext(MachineLearningRepository.name);
  }

  setup(config: MachineLearningConfig) {
    this._config = config;
    this.teardown();

    // delete old servers
    for (const url of Object.keys(this.healthyMap)) {
      if (!config.urls.includes(url)) {
        delete this.healthyMap[url];
      }
    }
    this.olderUntil = {};

    if (!config.enabled || !config.availabilityChecks.enabled) {
      return;
    }

    this.tick();
    this.interval = setInterval(
      () => this.tick(),
      Duration.fromObject({ milliseconds: config.availabilityChecks.interval }).as('milliseconds'),
    );
  }

  teardown() {
    if (this.interval) {
      clearInterval(this.interval);
    }
  }

  private tick() {
    for (const url of this.config.urls) {
      void this.check(url);
    }
  }

  private async check(url: string) {
    let isHealthy = false;
    try {
      const response = await fetch(new URL('ping', url), {
        signal: AbortSignal.timeout(this.config.availabilityChecks.timeout),
      });
      if (response.ok) {
        isHealthy = true;
      }
    } catch {
      // nothing to do here
    }

    this.setHealthy(url, isHealthy);
  }

  private setHealthy(url: string, healthy: boolean) {
    if (this.healthyMap[url] !== healthy) {
      this.logger.log(`Machine learning server became ${healthy ? 'healthy' : 'unhealthy'} (${url}).`);
    }

    this.healthyMap[url] = healthy;
  }

  private isHealthy(url: string) {
    if (!this.config.availabilityChecks.enabled) {
      return true;
    }

    return this.healthyMap[url];
  }

  /**
  `long` requests take about as long as their input (speech to text on a CPU can take an hour), so they are sent
  without the 300 s header timeout of fetch and a failure does not mark the server unhealthy.

  `older` is the same request without the options an older service does not know. A server that refuses the request
  is asked again with it, and is asked with it alone for the next minutes.
  A server that refuses a task that `isNew` is an older one, which is still healthy for the other tasks.
  */
  private async predict<T>(
    payload: ModelPayload,
    config: MachineLearningRequest,
    { long = false, older, isNew = false }: { long?: boolean; older?: MachineLearningRequest; isNew?: boolean } = {},
  ): Promise<T> {
    const formData = await this.getFormData(payload, config);
    const olderFormData = older && this.withEntries(formData, older);

    for (const url of [
      // try healthy servers first
      ...this.config.urls.filter((url) => this.isHealthy(url)),
      ...this.config.urls.filter((url) => !this.isHealthy(url)),
    ]) {
      const bodies = olderFormData ? [formData, olderFormData] : [formData];
      const asked = Date.now() < (this.olderUntil[url] ?? 0) ? bodies.slice(-1) : bodies;
      let isRefused = false;
      for (const body of asked) {
        try {
          const response = long
            ? await postWithoutTimeout(new URL('predict', url), body, LONG_REQUEST_TIMEOUT)
            : await fetch(new URL('predict', url), { method: 'POST', body });
          if (response.ok) {
            this.setHealthy(url, true);
            if (body !== asked[0]) {
              this.logger.warn(
                `Machine learning server "${url}" refused the request with its newer options and answered without them. It is asked without them for the next ${OLDER_SERVER_MINUTES} minutes.`,
              );
              this.olderUntil[url] = Date.now() + Duration.fromObject({ minutes: OLDER_SERVER_MINUTES }).toMillis();
            }
            return response.json();
          }

          isRefused = isNew && response.status >= 400 && response.status < 500;
          this.logger.warn(
            `Machine learning request to "${url}" failed with status ${response.status}: ${response.statusText}`,
          );
        } catch (error: Error | unknown) {
          this.logger.warn(`Machine learning request to "${url}" failed`, error);
          break;
        }
      }

      if (!long && !isRefused) {
        this.setHealthy(url, false);
      }
    }

    throw new Error(`Machine learning request '${JSON.stringify(config)}' failed for all URLs`);
  }

  /**
  `candidates` is only answered by a service that turned the image for faces that are not upright: an older service
  ignores the option or refuses the request, and answers the faces alone.
  */
  async detectFaces(
    imagePath: string,
    { modelName, minScore, rotationRetry }: FaceDetectionOptions,
  ): Promise<{ imageHeight: number; imageWidth: number; faces: Face[]; candidates?: FaceCandidate[] }> {
    const request = (turned?: FaceRotationRetryOptions): FacialRecognitionRequest => ({
      [ModelTask.FACIAL_RECOGNITION]: {
        [ModelType.DETECTION]: { modelName, options: { minScore, ...(turned && { rotationRetry: turned }) } },
        [ModelType.RECOGNITION]: { modelName },
      },
    });
    const response = rotationRetry?.enabled
      ? await this.predict<FacialRecognitionResponse>(
          { imagePath },
          request({ minScore: rotationRetry.minScore, minCandidateScore: rotationRetry.minCandidateScore }),
          { older: request() },
        )
      : await this.predict<FacialRecognitionResponse>({ imagePath }, request());
    const found = response[ModelTask.FACIAL_RECOGNITION];
    const { imageHeight, imageWidth } = response;
    return Array.isArray(found)
      ? { imageHeight, imageWidth, faces: found }
      : { imageHeight, imageWidth, faces: found.faces, candidates: found.candidates };
  }

  /**
  Describes the given faces (in request order) and measures the image quality in one request.
  Faces are not detected again.
  */
  async detectFaceAttributes(imagePath: string, { modelName, faces }: FaceAttributesOptions) {
    const request = {
      [ModelTask.FACE_ATTRIBUTES]: { [ModelType.LANDMARKS]: { modelName, options: { faces } } },
      [ModelTask.IMAGE_QUALITY]: { [ModelType.QUALITY]: { modelName: IMAGE_QUALITY_MODEL_NAME } },
    };
    const response = await this.predict<FaceAttributesResponse>({ imagePath }, request);
    return {
      faces: response[ModelTask.FACE_ATTRIBUTES],
      quality: response[ModelTask.IMAGE_QUALITY],
    };
  }

  async detectPets(imagePath: string, { detectionModelName, minScore, modelName }: PetRecognitionOptions) {
    const request = {
      [ModelTask.PET_RECOGNITION]: {
        [ModelType.DETECTION]: { modelName: detectionModelName, options: { minScore } },
        [ModelType.RECOGNITION]: { modelName },
      },
    };
    const { imageHeight, imageWidth, ...response } = await this.predict<PetRecognitionResponse>(
      { imagePath },
      request,
      { isNew: true },
    );
    return { imageHeight, imageWidth, pets: response[ModelTask.PET_RECOGNITION] };
  }

  async encodeImage(imagePath: string, { modelName }: MachineLearningConfig['clip']) {
    const request = { [ModelTask.SEARCH]: { [ModelType.VISUAL]: { modelName } } };
    const response = await this.predict<ClipVisualResponse>({ imagePath }, request);
    return response[ModelTask.SEARCH];
  }

  /**
  Runs smart search encoding and face detection on one in-memory image in a single request. Faces that are not upright
  are looked for like `detectFaces` does, the candidates of an image that is not stored are not answered.
  */
  async analyzeImage(
    image: Buffer,
    { clip, facialRecognition }: { clip?: ModelOptions; facialRecognition?: FaceDetectionOptions },
  ): Promise<{ imageHeight: number; imageWidth: number; clip?: string; faces?: Face[] }> {
    const request = (turned?: FaceRotationRetryOptions): ImageAnalysisRequest => {
      const entries: ImageAnalysisRequest = {};
      if (clip) {
        entries[ModelTask.SEARCH] = { [ModelType.VISUAL]: { modelName: clip.modelName } };
      }

      if (facialRecognition) {
        const { modelName, minScore } = facialRecognition;
        entries[ModelTask.FACIAL_RECOGNITION] = {
          [ModelType.DETECTION]: { modelName, options: { minScore, ...(turned && { rotationRetry: turned }) } },
          [ModelType.RECOGNITION]: { modelName },
        };
      }

      return entries;
    };

    const rotationRetry = facialRecognition?.rotationRetry;
    const response = rotationRetry?.enabled
      ? await this.predict<ImageAnalysisResponse>(
          { image },
          request({ minScore: rotationRetry.minScore, minCandidateScore: rotationRetry.minCandidateScore }),
          { older: request() },
        )
      : await this.predict<ImageAnalysisResponse>({ image }, request());
    const found = response[ModelTask.FACIAL_RECOGNITION];
    return {
      imageHeight: response.imageHeight,
      imageWidth: response.imageWidth,
      clip: response[ModelTask.SEARCH],
      faces: !found || Array.isArray(found) ? found : found.faces,
    };
  }

  async encodeText(text: string, { language, modelName }: TextEncodingOptions) {
    const request = { [ModelTask.SEARCH]: { [ModelType.TEXTUAL]: { modelName, options: { language } } } };
    const response = await this.predict<ClipTextualResponse>({ text }, request);
    return response[ModelTask.SEARCH];
  }

  async ocr(imagePath: string, { modelName, minDetectionScore, minRecognitionScore, maxResolution }: OcrOptions) {
    const request = {
      [ModelTask.OCR]: {
        [ModelType.DETECTION]: { modelName, options: { minScore: minDetectionScore, maxResolution } },
        [ModelType.RECOGNITION]: { modelName, options: { minScore: minRecognitionScore } },
      },
    };
    const response = await this.predict<OcrResponse>({ imagePath }, request);
    return response[ModelTask.OCR];
  }

  /** turns speech into timed text lines, `audio` is any audio file the machine learning service can decode */
  async transcribe(audio: Buffer, { modelName, language, computeType }: TranscriptionOptions) {
    const request = {
      [ModelTask.SPEECH_TO_TEXT]: {
        [ModelType.TRANSCRIPTION]: {
          modelName,
          options: { language: language || null, computeType, vadFilter: true },
        },
      },
    };
    const response = await this.predict<TranscriptionResponse>({ audio }, request, { long: true });
    return response[ModelTask.SPEECH_TO_TEXT];
  }

  private withEntries(formData: FormData, config: MachineLearningRequest): FormData {
    const copy = new FormData();
    for (const [name, value] of formData) {
      copy.append(name, name === 'entries' ? JSON.stringify(config) : value);
    }
    return copy;
  }

  private async getFormData(payload: ModelPayload, config: MachineLearningRequest): Promise<FormData> {
    const formData = new FormData();
    formData.append('entries', JSON.stringify(config));

    if ('imagePath' in payload) {
      const fileBuffer = await readFile(payload.imagePath);
      formData.append('image', new Blob([new Uint8Array(fileBuffer)]));
    } else if ('image' in payload) {
      formData.append('image', new Blob([new Uint8Array(payload.image)]));
    } else if ('text' in payload) {
      formData.append('text', payload.text);
    } else if ('audio' in payload) {
      formData.append('audio', new Blob([new Uint8Array(payload.audio)]));
    } else {
      throw new Error('Invalid input');
    }

    return formData;
  }
}
