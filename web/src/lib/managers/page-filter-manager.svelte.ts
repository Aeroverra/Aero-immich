import { currentUrlWithoutAsset } from '#lib/utils/navigation.ts';
import {
  PAGE_FILTER_PARAM,
  isPageFilterEmpty,
  parsePageFilter,
  serializePageFilter,
  type PageFilter,
} from '#lib/utils/page-filter.ts';
import { goto } from '$app/navigation';
import { page } from '$app/state';

export type PageFilterScope = {
  /** what the filter searches in, e.g. the name of the album */
  title: string;
  /** there is no wider timeline to look in */
  isEverything?: boolean;
  albumId?: string;
  personId?: string;
  tagId?: string;
};

/**
The filter of the timeline that is on screen. It lives in the URL, so it survives a reload, opening an asset and
going back, and a link to it can be shared. Leaving the page leaves the filter behind.
*/
class PageFilterManager {
  #scopes = $state<PageFilterScope[]>([]);
  /** the filter being navigated to, so quick changes in a row build on each other */
  #pending = $state<{ value: string | undefined }>();

  /** JSON encoded filter, undefined when nothing is filtered */
  value = $derived.by(() => {
    const value = this.#pending ? this.#pending.value : page.url.searchParams.get(PAGE_FILTER_PARAM);
    return serializePageFilter(parsePageFilter(value));
  });
  filter: PageFilter = $derived(parsePageFilter(this.value));
  isActive = $derived(this.value !== undefined);

  /** the timeline on screen that can be filtered, if there is one */
  scope = $derived(this.#scopes.at(-1));
  isAvailable = $derived(this.#scopes.length > 0);

  /** Called by a filterable timeline while it is mounted */
  register(scope: PageFilterScope) {
    this.#scopes.push(scope);
    const registered = this.#scopes.at(-1);
    return () => {
      this.#scopes = this.#scopes.filter((item) => item !== registered);
    };
  }

  /**
  Replace the filter.
  @param assetId close the asset viewer, and scroll to this asset
  */
  async set(filter: PageFilter, { assetId }: { assetId?: string } = {}) {
    const pending = { value: serializePageFilter(filter) };
    const url = new URL(assetId ? currentUrlWithoutAsset() : page.url.href, page.url.href);
    url.searchParams.delete('at');
    if (pending.value === undefined) {
      url.searchParams.delete(PAGE_FILTER_PARAM);
    } else {
      url.searchParams.set(PAGE_FILTER_PARAM, pending.value);
    }
    if (assetId) {
      url.searchParams.set('at', assetId);
    }

    this.#pending = pending;
    const current = this.#pending;
    try {
      await goto(url, { replace: !assetId, reset: false });
    } finally {
      if (this.#pending === current) {
        this.#pending = undefined;
      }
    }
  }

  /** Change some conditions and keep the others, an undefined condition is removed */
  update(changes: PageFilter, options?: { assetId?: string }) {
    return this.set({ ...this.filter, ...changes }, options);
  }

  clear() {
    return isPageFilterEmpty(this.filter) ? Promise.resolve() : this.set({});
  }
}

export const pageFilterManager = new PageFilterManager();
