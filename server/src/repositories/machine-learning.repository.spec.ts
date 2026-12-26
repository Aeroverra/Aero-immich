import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { IncomingMessage, Server, createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaults } from 'src/dtos/config.dto.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MachineLearningRepository } from 'src/repositories/machine-learning.repository.js';
import { automock } from 'test/utils.js';

const readBody = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString();
};

const detectPets = (sut: MachineLearningRepository, folder: string) =>
  sut.detectPets(join(folder, 'preview.jpeg'), defaults.machineLearning.petRecognition);

describe(MachineLearningRepository.name, () => {
  let sut: MachineLearningRepository;
  let logger: LoggingRepository;
  let server: Server;
  let status: number;
  let refused: string | undefined;
  let requests: string[];
  let received: string;
  let reply: unknown;
  let folder: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      void readBody(request).then((body) => {
        received = body;
        requests.push(body);
        response.writeHead(refused && body.includes(refused) ? 500 : status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(reply));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    folder = await mkdtemp(join(tmpdir(), 'immich-ml-'));
    await writeFile(join(folder, 'preview.jpeg'), 'preview image');
  });

  afterAll(async () => {
    server.close();
    await rm(folder, { recursive: true });
  });

  beforeEach(() => {
    status = 200;
    refused = undefined;
    requests = [];
    received = '';
    reply = { 'speech-to-text': { language: 'en', segments: [] } };
    logger = automock(LoggingRepository, { args: [undefined, { getEnv: () => ({}) }], strict: false });
    sut = new MachineLearningRepository(logger);
    const { port } = server.address() as AddressInfo;
    sut.setup({
      ...defaults.machineLearning,
      urls: [`http://127.0.0.1:${port}/`],
      availabilityChecks: { ...defaults.machineLearning.availabilityChecks, enabled: false },
    });
  });

  afterEach(() => {
    sut.teardown();
    vi.restoreAllMocks();
  });

  describe('transcribe', () => {
    it('should send the audio as a form and return the transcription', async () => {
      await expect(
        sut.transcribe(Buffer.from('opus audio'), { modelName: 'large-v3-turbo', language: '', computeType: 'auto' }),
      ).resolves.toEqual({ language: 'en', segments: [] });

      expect(received).toContain('opus audio');
      expect(received).toContain('"speech-to-text"');
    });

    it('should not mark the server unhealthy when a transcription fails', async () => {
      status = 500;

      await expect(
        sut.transcribe(Buffer.from('opus audio'), { modelName: 'large-v3-turbo', language: '', computeType: 'auto' }),
      ).rejects.toThrow('failed for all URLs');

      expect(logger.log).not.toHaveBeenCalledWith(expect.stringContaining('unhealthy'));
    });
  });

  describe('detectFaces', () => {
    const face = { boundingBox: { x1: 1, y1: 2, x2: 3, y2: 4 }, embedding: '[1, 2, 3]', score: 0.9 };
    const candidate = {
      boundingBox: { x1: 5, y1: 6, x2: 7, y2: 8 },
      score: 0.5,
      landmarks: [
        [1, 1],
        [2, 1],
        [1.5, 2],
        [1, 3],
        [2, 3],
      ],
      angle: 90,
    };
    const rotationRetry = { enabled: true, minScore: 0.6, minCandidateScore: 0.2 };
    const detect = () =>
      sut.detectFaces(join(folder, 'preview.jpeg'), { modelName: 'buffalo_l', minScore: 0.7, rotationRetry });

    it('should ask for turned faces and return the candidates of a service that looked for them', async () => {
      reply = { 'facial-recognition': { faces: [face], candidates: [candidate] }, imageHeight: 100, imageWidth: 200 };

      await expect(
        sut.detectFaces(join(folder, 'preview.jpeg'), { modelName: 'buffalo_l', minScore: 0.7, rotationRetry }),
      ).resolves.toEqual({ imageHeight: 100, imageWidth: 200, faces: [face], candidates: [candidate] });

      expect(received).toContain('preview image');
      expect(received).toContain('"options":{"minScore":0.7,"rotationRetry":{"minScore":0.6,"minCandidateScore":0.2}}');
    });

    it('should return no candidates for an older service that answers the faces alone', async () => {
      reply = { 'facial-recognition': [face], imageHeight: 100, imageWidth: 200 };

      await expect(
        sut.detectFaces(join(folder, 'preview.jpeg'), { modelName: 'buffalo_l', minScore: 0.7, rotationRetry }),
      ).resolves.toEqual({ imageHeight: 100, imageWidth: 200, faces: [face] });
    });

    it('should not ask for turned faces when that is off', async () => {
      reply = { 'facial-recognition': [face], imageHeight: 100, imageWidth: 200 };

      await sut.detectFaces(join(folder, 'preview.jpeg'), {
        modelName: 'buffalo_l',
        minScore: 0.7,
        rotationRetry: { ...rotationRetry, enabled: false },
      });

      expect(received).toContain('"options":{"minScore":0.7}');
      expect(received).not.toContain('rotationRetry');
    });

    it('should ask a service that refuses to look for turned faces again without that', async () => {
      refused = 'rotationRetry';
      reply = { 'facial-recognition': [face], imageHeight: 100, imageWidth: 200 };

      await expect(
        sut.detectFaces(join(folder, 'preview.jpeg'), { modelName: 'buffalo_l', minScore: 0.7, rotationRetry }),
      ).resolves.toEqual({ imageHeight: 100, imageWidth: 200, faces: [face] });

      expect(requests).toHaveLength(2);
      expect(requests[0]).toContain('rotationRetry');
      expect(requests[1]).toContain('preview image');
      expect(requests[1]).toContain('"options":{"minScore":0.7}');
      expect(logger.log).not.toHaveBeenCalledWith(expect.stringContaining('unhealthy'));
    });

    it('should leave a service that refused to look for turned faces alone with that for a while', async () => {
      const now = vi.spyOn(Date, 'now');
      const start = Date.now();
      refused = 'rotationRetry';
      reply = { 'facial-recognition': [face], imageHeight: 100, imageWidth: 200 };

      await detect();
      await detect();

      expect(requests).toHaveLength(3);
      expect(requests[2]).not.toContain('rotationRetry');

      // the service was replaced by one that looks for turned faces
      refused = undefined;
      reply = { 'facial-recognition': { faces: [face], candidates: [] }, imageHeight: 100, imageWidth: 200 };
      now.mockReturnValue(start + 9 * 60 * 1000);
      await expect(detect()).resolves.toEqual({ imageHeight: 100, imageWidth: 200, faces: [face], candidates: [] });
      expect(requests[3]).not.toContain('rotationRetry');

      now.mockReturnValue(start + 11 * 60 * 1000);
      await expect(detect()).resolves.toEqual({ imageHeight: 100, imageWidth: 200, faces: [face], candidates: [] });
      expect(requests).toHaveLength(5);
      expect(requests[4]).toContain('rotationRetry');
    });

    it('should mark a service unhealthy that fails with and without looking for turned faces', async () => {
      status = 500;

      await expect(
        sut.detectFaces(join(folder, 'preview.jpeg'), { modelName: 'buffalo_l', minScore: 0.7, rotationRetry }),
      ).rejects.toThrow('failed for all URLs');

      expect(requests).toHaveLength(2);
      expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('unhealthy'));

      status = 200;
      reply = { 'facial-recognition': { faces: [face], candidates: [] }, imageHeight: 100, imageWidth: 200 };
      await sut.detectFaces(join(folder, 'preview.jpeg'), { modelName: 'buffalo_l', minScore: 0.7, rotationRetry });

      expect(requests).toHaveLength(3);
      expect(requests[2]).toContain('rotationRetry');
    });
  });

  describe('analyzeImage', () => {
    const face = { boundingBox: { x1: 1, y1: 2, x2: 3, y2: 4 }, embedding: '[1, 2, 3]', score: 0.9 };
    const clip = { modelName: 'ViT-B-32__openai' };
    const rotationRetry = { enabled: true, minScore: 0.6, minCandidateScore: 0.2 };
    const facialRecognition = { modelName: 'buffalo_l', minScore: 0.7, rotationRetry };
    const frame = Buffer.from('video frame');

    it('should ask for turned faces in a frame and leave the candidates out', async () => {
      reply = {
        clip: '[0.1, 0.2]',
        'facial-recognition': { faces: [face], candidates: [{ ...face, score: 0.4, angle: 90 }] },
        imageHeight: 100,
        imageWidth: 200,
      };

      await expect(sut.analyzeImage(frame, { clip, facialRecognition })).resolves.toEqual({
        imageHeight: 100,
        imageWidth: 200,
        clip: '[0.1, 0.2]',
        faces: [face],
      });

      expect(received).toContain('video frame');
      expect(received).toContain('"clip":{"visual":{"modelName":"ViT-B-32__openai"}}');
      expect(received).toContain('"options":{"minScore":0.7,"rotationRetry":{"minScore":0.6,"minCandidateScore":0.2}}');
    });

    it('should return the faces of an older service that answers them alone', async () => {
      reply = { 'facial-recognition': [face], imageHeight: 100, imageWidth: 200 };

      await expect(sut.analyzeImage(frame, { facialRecognition })).resolves.toEqual({
        imageHeight: 100,
        imageWidth: 200,
        clip: undefined,
        faces: [face],
      });
      expect(received).not.toContain('"clip"');
    });

    it('should not ask for turned faces in a frame when that is off', async () => {
      reply = { 'facial-recognition': [face], imageHeight: 100, imageWidth: 200 };

      await sut.analyzeImage(frame, {
        facialRecognition: { ...facialRecognition, rotationRetry: { ...rotationRetry, enabled: false } },
      });

      expect(received).toContain('"options":{"minScore":0.7}');
      expect(received).not.toContain('rotationRetry');
    });

    it('should ask a service that refuses to look for turned faces again without that', async () => {
      refused = 'rotationRetry';
      reply = { clip: '[0.1, 0.2]', 'facial-recognition': [face], imageHeight: 100, imageWidth: 200 };

      await expect(sut.analyzeImage(frame, { clip, facialRecognition })).resolves.toEqual({
        imageHeight: 100,
        imageWidth: 200,
        clip: '[0.1, 0.2]',
        faces: [face],
      });

      expect(requests).toHaveLength(2);
      expect(requests[1]).toContain('video frame');
      expect(requests[1]).toContain('"clip":{"visual":{"modelName":"ViT-B-32__openai"}}');
      expect(requests[1]).toContain('"options":{"minScore":0.7}');
      expect(logger.log).not.toHaveBeenCalledWith(expect.stringContaining('unhealthy'));
    });

    it('should return no faces when only the frame itself is embedded', async () => {
      reply = { clip: '[0.1, 0.2]', imageHeight: 100, imageWidth: 200 };

      await expect(sut.analyzeImage(frame, { clip })).resolves.toEqual({
        imageHeight: 100,
        imageWidth: 200,
        clip: '[0.1, 0.2]',
        faces: undefined,
      });
      expect(received).not.toContain('facial-recognition');
    });
  });

  describe('detectPets', () => {
    it('should ask for the pets of an image with both models', async () => {
      reply = { 'pet-recognition': [], imageHeight: 10, imageWidth: 20 };

      await expect(detectPets(sut, folder)).resolves.toEqual({ pets: [], imageHeight: 10, imageWidth: 20 });
      expect(received).toContain(
        JSON.stringify({
          'pet-recognition': {
            detection: { modelName: 'rfdetr-small', options: { minScore: 0.5 } },
            recognition: { modelName: 'pet-recognition-large' },
          },
        }),
      );
    });

    it.each([
      { code: 422, isUnhealthy: false },
      { code: 500, isUnhealthy: true },
    ])(
      'should fail, and only leave a service that does not know pets healthy: $code',
      async ({ code, isUnhealthy }) => {
        status = code;

        await expect(detectPets(sut, folder)).rejects.toThrow('failed for all URLs');
        expect(vi.mocked(logger.log).mock.calls.some(([message]) => message.includes('unhealthy'))).toBe(isUnhealthy);
      },
    );
  });

  it('should mark the server unhealthy when another request fails', async () => {
    status = 500;

    await expect(sut.encodeText('a dog', { modelName: 'ViT-B-32__openai' })).rejects.toThrow('failed for all URLs');

    expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('unhealthy'));
  });
});
