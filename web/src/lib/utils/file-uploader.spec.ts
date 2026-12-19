import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { uploadManager } from '#lib/managers/upload-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { uploadAssetsStore } from '#lib/stores/upload.ts';
import { UploadState } from '#lib/types.ts';
import { uploadRequest } from '#lib/utils.ts';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { setPage } from '#test/unit/mocks/app-state.svelte.ts';
import { AssetMediaStatus, AssetUploadAction, type AssetMediaResponseDto } from '@immich/sdk';
import { modalManager } from '@immich/ui';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { fileUploadHandler, openFilePicker } from './file-uploader';

vi.mock('#lib/utils.ts', { spy: true });

describe('fileUploader error handling', () => {
  const newFile = () => new File(['content'], `${crypto.randomUUID()}.jpg`, { type: 'image/jpeg' });
  const mockUserObject = factory.user();
  const mockError = new Error('Upload failed');
  const mockUploadResponse = { id: 'mock-id', status: AssetMediaStatus.Created } as AssetMediaResponseDto;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(uploadManager, 'getExtensions').mockReturnValue(['.jpg']);
    uploadAssetsStore.reset();
    queryClient.clear();
  });

  for (const [name, mockUser] of [
    ['logged-in users', true],
    ['anonymous users', false],
  ] as const) {
    describe(`for ${name}`, () => {
      beforeEach(() => {
        if (mockUser) {
          authManager.setUser(mockUserObject);
        }
      });

      test(`should transition successful uploads to done`, async () => {
        vi.mocked(uploadRequest).mockResolvedValue({ status: 200, data: mockUploadResponse });

        await fileUploadHandler({ files: [newFile()] });

        const items = get(uploadAssetsStore);
        expect(items.length).toBe(1);
        expect(items[0].state).toBe(UploadState.DONE);
      });

      test('should capture errors', async ({ logger }) => {
        vi.mocked(uploadRequest).mockRejectedValue(mockError);

        await fileUploadHandler({ files: [newFile()] });

        const items = get(uploadAssetsStore);
        expect(items.length).toBe(1);
        expect(items[0].state).toBe(UploadState.ERROR);
        expect(logger.error).toHaveBeenCalledWith(/Upload failed/);
      });
    });
  }

  test('reports a duplicate without uploading it', async ({ api }) => {
    authManager.setUser(mockUserObject);
    const file = newFile();
    api.on({
      checkBulkUpload: () => ({
        json: {
          results: [{ id: file.name, action: AssetUploadAction.Reject, assetId: 'existing-id', isTrashed: true }],
        },
      }),
    });

    await fileUploadHandler({ files: [file] });

    const [item] = get(uploadAssetsStore);
    expect(item.state).toBe(UploadState.DUPLICATED);
    expect(item.assetId).toBe('existing-id');
    expect(item.isTrashed).toBe(true);
    expect(api.checkBulkUpload).toHaveBeenCalledWith({
      body: { assets: [{ id: file.name, checksum: expect.any(String) }] },
    });
    expect(uploadRequest).not.toHaveBeenCalled();
  });

  test('uploads the file when the duplicate check fails', async ({ api, logger }) => {
    authManager.setUser(mockUserObject);
    api.on({ checkBulkUpload: () => ({ status: 500, json: { message: 'Server error', statusCode: 500 } }) });
    vi.mocked(uploadRequest).mockResolvedValue({ status: 201, data: mockUploadResponse });

    await fileUploadHandler({ files: [newFile()] });

    const [item] = get(uploadAssetsStore);
    expect(item.state).toBe(UploadState.DONE);
    expect(uploadRequest).toHaveBeenCalled();
    expect(api.checkBulkUpload).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(/Error calculating sha1/);
    expect(logger.error).not.toHaveBeenCalledWith(/handleError/);
  });

  test('skips the duplicate check for shared links', async ({ api }) => {
    setPage({ route: { id: '/(user)/share/[key]/[[photos=photos]]/[[assetId=id]]' }, params: { key: 'shared-key' } });
    vi.mocked(uploadRequest).mockResolvedValue({ status: 201, data: mockUploadResponse });

    await fileUploadHandler({ files: [newFile()] });

    const [item] = get(uploadAssetsStore);
    expect(item.state).toBe(UploadState.DONE);
    expect(api.checkBulkUpload).not.toHaveBeenCalled();
  });

  test('should suppress errors on logout', async () => {
    authManager.setUser(mockUserObject);
    authManager.setPreferences(factory.preferences());
    vi.mocked(uploadRequest).mockImplementationOnce(() => {
      queryClient.clear();
      return Promise.reject(mockError);
    });

    await fileUploadHandler({ files: [newFile()] });

    const items = get(uploadAssetsStore);
    expect(items.length).toBe(1);
    expect(items[0].state).toBe(UploadState.STARTED);
  });
});

describe('openFilePicker', () => {
  test('attaches the file input to the document until files are chosen', async () => {
    const file = new File(['content'], 'photo.jpg', { type: 'image/jpeg' });
    const picked = openFilePicker({ extensions: ['.jpg'] });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');

    expect(input).not.toBeNull();
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input!.files = transfer.files;
    input!.dispatchEvent(new Event('change'));

    await expect(picked).resolves.toEqual([file]);
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});

describe('fileUploader private assets', () => {
  const newFile = () => new File(['content'], `${crypto.randomUUID()}.jpg`, { type: 'image/jpeg' });
  const created = () => ({ id: crypto.randomUUID(), status: AssetMediaStatus.Created }) as AssetMediaResponseDto;
  const duplicate = (id: string) => ({ id, status: AssetMediaStatus.Duplicate }) as AssetMediaResponseDto;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(uploadManager, 'getExtensions').mockReturnValue(['.jpg']);
    uploadAssetsStore.reset();
    queryClient.clear();
    authManager.setUser(factory.user());
    // resetPage() cannot reset the class-based page state, so undo the shared link route set by an earlier test
    setPage({ route: { id: null }, params: {} });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('uploading into a shared album', () => {
    test('asks first when the upload resolves to an existing private asset', async ({ data, api }) => {
      const existing = factory.asset({ isPrivate: true });
      const album = factory.album({ shared: true, isPrivate: false });
      data.addAssets(existing);
      data.addAlbums(album);
      vi.mocked(uploadRequest).mockResolvedValue({ status: 200, data: duplicate(existing.id) });
      const showDialog = vi
        .spyOn(modalManager, 'showDialog')
        .mockReturnValue(Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>);

      await fileUploadHandler({ files: [newFile()], albumId: album.id });

      expect(showDialog).toHaveBeenCalledOnce();
      expect(showDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: expect.stringContaining('add_to_album_shared_private_prompt'),
          confirmText: 'add_to_album_private_confirm',
        }),
      );
      expect(api.addAssetsToAlbum).toHaveBeenCalledWith({
        params: { id: album.id },
        body: { ids: [existing.id], confirmPrivate: true },
      });
    });

    test('does not ask for a new upload', async ({ data, api }) => {
      const album = factory.album({ shared: true, isPrivate: false });
      data.addAlbums(album);
      const response = created();
      vi.mocked(uploadRequest).mockResolvedValue({ status: 201, data: response });
      const showDialog = vi.spyOn(modalManager, 'showDialog');

      await fileUploadHandler({ files: [newFile()], albumId: album.id });

      expect(showDialog).not.toHaveBeenCalled();
      expect(api.addAssetsToAlbum).toHaveBeenCalledWith({ params: { id: album.id }, body: { ids: [response.id] } });
    });

    test('keeps the upload but leaves the album alone when the warning is cancelled', async ({ data, api }) => {
      const existing = factory.asset({ isPrivate: true });
      const album = factory.album({ shared: true, isPrivate: false });
      data.addAssets(existing);
      data.addAlbums(album);
      vi.mocked(uploadRequest).mockResolvedValue({ status: 200, data: duplicate(existing.id) });
      vi.spyOn(modalManager, 'showDialog').mockReturnValue(
        Promise.resolve(false) as ReturnType<typeof modalManager.showDialog>,
      );

      await fileUploadHandler({ files: [newFile()], albumId: album.id });

      const [item] = get(uploadAssetsStore);
      expect(item.state).toBe(UploadState.DUPLICATED);
      expect(api.addAssetsToAlbum).not.toHaveBeenCalled();
    });
  });

  describe('uploading into a private album', () => {
    test('asks once for the whole batch and then uploads every file', async ({ data, api }) => {
      const album = factory.album({ albumName: 'Secret', isPrivate: true });
      data.addAlbums(album);
      const [first, second] = [created(), created()];
      vi.mocked(uploadRequest)
        .mockResolvedValueOnce({ status: 201, data: first })
        .mockResolvedValueOnce({ status: 201, data: second });
      const showDialog = vi
        .spyOn(modalManager, 'showDialog')
        .mockReturnValue(Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>);

      await fileUploadHandler({ files: [newFile(), newFile()], albumId: album.id });

      expect(showDialog).toHaveBeenCalledOnce();
      expect(showDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: expect.stringContaining('upload_to_private_album_prompt'),
          confirmText: 'upload_to_private_album_confirm',
        }),
      );
      expect(uploadRequest).toHaveBeenCalledTimes(2);
      expect(api.addAssetsToAlbum).toHaveBeenCalledWith({
        params: { id: album.id },
        body: { ids: [first.id], confirmPrivate: true },
      });
      expect(api.addAssetsToAlbum).toHaveBeenCalledWith({
        params: { id: album.id },
        body: { ids: [second.id], confirmPrivate: true },
      });
    });

    test('uploads nothing when the batch is cancelled', async ({ data, api }) => {
      const album = factory.album({ isPrivate: true });
      data.addAlbums(album);
      vi.spyOn(modalManager, 'showDialog').mockReturnValue(
        Promise.resolve(false) as ReturnType<typeof modalManager.showDialog>,
      );

      const result = await fileUploadHandler({ files: [newFile(), newFile()], albumId: album.id });

      expect(result).toEqual([]);
      expect(uploadRequest).not.toHaveBeenCalled();
      expect(api.addAssetsToAlbum).not.toHaveBeenCalled();
      expect(get(uploadAssetsStore)).toHaveLength(0);
    });

    test('folds the shared warning into the batch dialog and does not ask again per file', async ({ data, api }) => {
      const existing = factory.asset({ isPrivate: true });
      const album = factory.album({ albumName: 'Secret', isPrivate: true, shared: true });
      data.addAssets(existing);
      data.addAlbums(album);
      vi.mocked(uploadRequest).mockResolvedValue({ status: 200, data: duplicate(existing.id) });
      const showDialog = vi
        .spyOn(modalManager, 'showDialog')
        .mockReturnValue(Promise.resolve(true) as ReturnType<typeof modalManager.showDialog>);

      await fileUploadHandler({ files: [newFile()], albumId: album.id });

      expect(showDialog).toHaveBeenCalledOnce();
      expect(showDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: expect.stringMatching(/upload_to_private_album_prompt.*add_to_album_shared_private_prompt/),
        }),
      );
      expect(api.addAssetsToAlbum).toHaveBeenCalledWith({
        params: { id: album.id },
        body: { ids: [existing.id], confirmPrivate: true },
      });
    });
  });
});
