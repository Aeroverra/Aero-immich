import { TakeoutUploadManager, isTakeoutArchiveName } from '#lib/managers/takeout-upload-manager.svelte.ts';
import { uploadRequest } from '#lib/utils.ts';
import { test } from '#test/unit/fixtures.ts';
import type { TakeoutUploadDto } from '@immich/sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/utils.ts', { spy: true });

const uploadRequestMock = vi.mocked(uploadRequest);

const fileName = 'takeout-20260914T211500Z-1-001.tgz';

const session = (overrides: Partial<TakeoutUploadDto> = {}): TakeoutUploadDto => ({
  id: 'upload-1',
  fileName,
  size: 100,
  offset: 0,
  chunkSize: 100,
  stale: false,
  ...overrides,
});

const makeFile = (name: string, size: number): File => {
  const file = new File([new Uint8Array(size)], name, { type: 'application/octet-stream' });
  Object.defineProperty(file, 'size', { value: size });
  return file;
};

describe('isTakeoutArchiveName', () => {
  it('accepts valid takeout archive names', () => {
    expect(isTakeoutArchiveName('takeout-20260914T211500Z-1-001.tgz')).toBe(true);
    expect(isTakeoutArchiveName('takeout-20260915T001353Z-001.zip')).toBe(true);
    expect(isTakeoutArchiveName('takeout-20260915T001353Z-001.tar.gz')).toBe(true);
  });

  it('rejects other names', () => {
    expect(isTakeoutArchiveName('photo.jpg')).toBe(false);
    expect(isTakeoutArchiveName('takeout-20260914T211500Z-1-001.part')).toBe(false);
  });
});

describe('TakeoutUploadManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('refuses files whose name is not a takeout archive', async ({ api }) => {
    const manager = new TakeoutUploadManager();
    await manager.add([makeFile('holiday.jpg', 10)]);
    expect(manager.items).toHaveLength(0);
    expect(api.createTakeoutUpload).not.toHaveBeenCalled();
  });

  test('uploads a file in chunks until the offset reaches the size', async ({ api }) => {
    api.on({ createTakeoutUpload: () => ({ json: session({ size: 250 }) }) });

    let offset = 0;
    uploadRequestMock.mockImplementation(({ headers }) => {
      const requestOffset = Number(headers?.['Upload-Offset'] ?? '0');
      offset = Math.min(requestOffset + 100, 250);
      return Promise.resolve({
        data: { id: 'upload-1', offset, chunkSize: 100, size: 250, stale: false, fileName: 'x' },
        status: 200,
      });
    });

    const manager = new TakeoutUploadManager();
    await manager.add([makeFile(fileName, 250)]);

    await expect.poll(() => manager.items[0]?.status).toBe('completed');
    expect(api.createTakeoutUpload).toHaveBeenCalledWith({ body: { fileName, size: 250 } });
    expect(uploadRequestMock).toHaveBeenCalledTimes(3);
    expect(manager.items[0].offset).toBe(250);
  });

  test('adopts the server offset on a 409 conflict', async ({ api }) => {
    api.on({
      createTakeoutUpload: () => ({ json: session() }),
      getTakeoutUpload: () => ({ json: session({ offset: 100 }) }),
    });

    let calls = 0;
    uploadRequestMock.mockImplementation(() => {
      calls++;
      if (calls === 1) {
        return Promise.reject(Object.assign(new Error('conflict'), { statusCode: 409 }));
      }
      return Promise.resolve({
        data: { id: 'upload-1', offset: 100, chunkSize: 100, size: 100, stale: false, fileName: 'x' },
        status: 200,
      });
    });

    const manager = new TakeoutUploadManager();
    await manager.add([makeFile(fileName, 100)]);

    await expect.poll(() => manager.items[0]?.status).toBe('completed');
    expect(api.createTakeoutUpload).toHaveBeenCalledWith({ body: { fileName, size: 100 } });
    expect(api.getTakeoutUpload).toHaveBeenCalledWith({ params: { id: 'upload-1' } });
    expect(manager.items[0].offset).toBe(100);
  });
});
