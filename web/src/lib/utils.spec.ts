import en from '#i18n/en.json';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { viewManager } from '#lib/managers/view-manager.svelte.ts';
import {
  AbortError,
  getAssetUrl,
  getLinkProps,
  getPeopleThumbnailUrl,
  memoryLaneTitle,
  semverToName,
  uploadRequest,
} from '#lib/utils.ts';
import { validThumbhash } from '#test/common/factories.ts';
import { factory } from '#test/unit/factories.ts';
import { AssetTypeEnum, MemoryType, type MemoryResponseDto } from '@immich/sdk';
import { addMessages, init } from 'svelte-i18n';
import { get } from 'svelte/store';

class FakeXhr {
  static instances: FakeXhr[] = [];
  method?: string;
  url?: string;
  responseType = '';
  response: unknown;
  status = 200;
  readyState = 4;
  statusText = 'OK';
  sentBody: unknown;
  requestHeaders: Record<string, string> = {};
  aborted = false;
  upload = { addEventListener: vi.fn() };
  #listeners: Record<string, (event: unknown) => void> = {};

  constructor() {
    FakeXhr.instances.push(this);
  }

  addEventListener(type: string, handler: (event: unknown) => void) {
    this.#listeners[type] = handler;
  }

  setRequestHeader(name: string, value: string) {
    this.requestHeaders[name] = value;
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  send(body: unknown) {
    this.sentBody = body;
  }

  abort() {
    this.aborted = true;
    this.#listeners.abort?.({});
  }

  emitLoad(response: unknown, status = 200) {
    this.status = status;
    this.response = response;
    this.#listeners.load?.({});
  }
}

describe('utils', () => {
  describe(uploadRequest.name, () => {
    beforeEach(() => {
      FakeXhr.instances = [];
      vi.stubGlobal('XMLHttpRequest', FakeXhr as unknown as typeof XMLHttpRequest);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('sends custom headers and a Blob body', async () => {
      const blob = new Blob(['chunk'], { type: 'application/octet-stream' });
      const promise = uploadRequest({
        url: '/takeouts/uploads/1',
        method: 'PUT',
        data: blob,
        headers: { 'Content-Type': 'application/octet-stream', 'Upload-Offset': '10' },
      });

      const xhr = FakeXhr.instances[0];
      expect(xhr.method).toBe('PUT');
      expect(xhr.requestHeaders['Content-Type']).toBe('application/octet-stream');
      expect(xhr.requestHeaders['Upload-Offset']).toBe('10');
      expect(xhr.sentBody).toBe(blob);

      xhr.emitLoad({ offset: 15 });
      await expect(promise).resolves.toEqual({ data: { offset: 15 }, status: 200 });
    });

    it('rejects with AbortError when its signal aborts', async () => {
      const controller = new AbortController();
      const promise = uploadRequest({
        url: '/takeouts/uploads/1',
        method: 'PUT',
        data: new Blob(['x']),
        signal: controller.signal,
      });

      const xhr = FakeXhr.instances[0];
      controller.abort();
      expect(xhr.aborted).toBe(true);
      await expect(promise).rejects.toBeInstanceOf(AbortError);
    });

    it('rejects immediately when the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(
        uploadRequest({ url: '/x', method: 'PUT', data: new Blob(['x']), signal: controller.signal }),
      ).rejects.toBeInstanceOf(AbortError);
    });
  });

  describe(getAssetUrl.name, () => {
    const image = { originalPath: 'image.jpg', originalMimeType: 'image/jpeg', type: AssetTypeEnum.Image };
    const gif = { originalPath: 'image.gif', originalMimeType: 'image/gif', type: AssetTypeEnum.Image };
    const animatedGif = { ...gif, duration: 2000 };
    const animatedWebp = {
      originalPath: 'image.webp',
      originalMimeType: 'image/webp',
      type: AssetTypeEnum.Image,
      duration: 2000,
    };
    const video = { originalPath: 'video.mp4', originalMimeType: 'video/mp4', type: AssetTypeEnum.Video };
    const preview = (id: string) => `/api/assets/${id}/thumbnail?size=preview&c=${validThumbhash}&edited=true`;
    const original = (id: string) => `/api/assets/${id}/original?c=${validThumbhash}&edited=true`;

    it.each([
      { name: 'a static image', overrides: image, expected: preview },
      { name: 'a static gif', overrides: gif, expected: preview },
      { name: 'a static webp', overrides: { ...animatedWebp, duration: undefined }, expected: preview },
      { name: 'an animated gif', overrides: animatedGif, expected: original },
      { name: 'an animated webp', overrides: animatedWebp, expected: original },
      { name: 'a video', overrides: video, expected: preview },
    ])('serves the preview or the original for $name', ({ overrides, expected }) => {
      const asset = factory.asset(overrides);

      expect(getAssetUrl({ asset })).toBe(expected(asset.id));
    });

    it('serves the original for a video when forced', () => {
      const asset = factory.asset(video);

      expect(getAssetUrl({ asset, forceOriginal: true })).toBe(original(asset.id));
    });

    it.each([
      { name: 'a static image with download and metadata allowed', overrides: gif, link: {}, expected: preview },
      {
        name: 'an animated gif with download and metadata allowed',
        overrides: animatedGif,
        link: {},
        expected: original,
      },
      {
        name: 'an animated gif when download is not allowed',
        overrides: animatedGif,
        link: { allowDownload: false },
        expected: preview,
      },
      {
        name: 'an animated gif when metadata is hidden',
        overrides: animatedGif,
        link: { showMetadata: false },
        expected: preview,
      },
    ])('on a shared link serves the preview or the original for $name', ({ overrides, link, expected }) => {
      const asset = factory.asset(overrides);
      const sharedLink = factory.sharedLink({ ...link, assets: [asset] });

      expect(getAssetUrl({ asset, sharedLink })).toBe(expected(asset.id));
    });
  });

  describe(getPeopleThumbnailUrl.name, () => {
    const person = factory.person({ updatedAt: '2026-10-01T00:00:00.000Z' });

    afterEach(() => {
      viewManager.active = { viewId: null, view: null, expiresAt: null };
      privateModeManager.enabled = false;
    });

    it('should keep the plain url without a view or private mode', () => {
      expect(getPeopleThumbnailUrl(person)).toBe(
        `/api/people/${person.id}/thumbnail?updatedAt=2026-10-01T00%3A00%3A00.000Z`,
      );
    });

    it('should pass the asset the person is shown with', () => {
      expect(getPeopleThumbnailUrl(person, 'asset-1')).toContain('assetId=asset-1');
    });

    it('should change the url with the active view and private mode', () => {
      viewManager.active = { viewId: 'view-1', view: null, expiresAt: null };
      expect(getPeopleThumbnailUrl(person)).toContain('c=view-1');

      privateModeManager.enabled = true;
      expect(getPeopleThumbnailUrl(person)).toContain('c=view-1-private');

      viewManager.active = { viewId: null, view: null, expiresAt: null };
      expect(getPeopleThumbnailUrl(person)).toContain('c=default-private');
    });
  });

  describe('semverToName', () => {
    it('should not append release candidate tag if prelease is not set', () => {
      expect(semverToName({ major: 3, minor: 0, patch: 0, prerelease: null, featureLevel: 1 })).toEqual('v3.0.0');
    });

    it('should append release candidate if set', () => {
      expect(semverToName({ major: 3, minor: 0, patch: 0, prerelease: 0, featureLevel: 1 })).toEqual('v3.0.0-rc.0');
    });
  });

  describe('memoryLaneTitle', () => {
    beforeAll(async () => {
      addMessages('en', en);
      await init({ fallbackLocale: 'en', initialLocale: 'en' });
    });

    const birthday = (data: Partial<MemoryResponseDto['data']>, memoryAt = '2026-09-22T00:00:00.000Z') =>
      get(memoryLaneTitle)({
        type: MemoryType.Birthday,
        memoryAt,
        data: { year: 1990, personName: 'Alex', ...data },
      } as MemoryResponseDto);

    it('should name the person whose birthday it is', () => {
      expect(birthday({ year: 1990 })).toBe("Alex's birthday");
    });

    it('should not depend on the age, which the viewer shows per photo', () => {
      expect(birthday({ year: 2025 })).toBe("Alex's birthday");
      expect(birthday({ year: 2026 }, '2027-01-04T00:00:00.000Z')).toBe("Alex's birthday");
    });

    it('should fall back when the person has no name', () => {
      expect(birthday({ personName: undefined })).toBe('Unknown');
    });
  });

  describe(getLinkProps.name, () => {
    it('should pass the href of a link action', () => {
      expect(getLinkProps({ title: 'Edit', href: '/edit' })).toEqual({ href: '/edit' });
    });

    it('should not add an href to a button action', () => {
      expect(getLinkProps({ title: 'Delete', onAction: () => {} })).toEqual({});
    });
  });
});
