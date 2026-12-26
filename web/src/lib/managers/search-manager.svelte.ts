import { MediaType, QueryType, validQueryTypes } from '#lib/constants.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { Route } from '#lib/route.ts';
import type { SearchFilter } from '#lib/types.ts';
import { asLocalTimeISO, parseUtcDate } from '#lib/utils/date-time.ts';
import { AssetTypeEnum, AssetVisibility, type MetadataSearchDto, type SmartSearchDto } from '@immich/sdk';
import { DateTime } from 'luxon';
import { SvelteSet } from 'svelte/reactivity';
import { goto } from '$app/navigation';

const QUERY_TYPE_STORAGE_KEY = 'searchQueryType';

class SearchManager {
  #filter = $state<SearchFilter>(this.#fromQuery({}));
  /** suggestions loaded before this moment may name something that is hidden now */
  suggestionsChangedAt = $state(0);

  constructor() {
    eventManager.on({
      // the server rejects an explicit private filter while the mode is off, and keeping it would leak the choice
      PrivateModeChange: (enabled) => {
        this.suggestionsChangedAt = Date.now();
        if (!enabled) {
          this.#filter.isPrivate = undefined;
        }
      },
    });
  }

  get filter() {
    return this.#filter;
  }

  reset() {
    this.#filter = this.#fromQuery({});
  }

  setQuery(query: MetadataSearchDto | SmartSearchDto) {
    this.#filter = this.#fromQuery(query);
  }

  setQueryType(queryType: SearchFilter['queryType']) {
    this.#filter.queryType = queryType;
    localStorage.setItem(QUERY_TYPE_STORAGE_KEY, queryType);
  }

  async submit() {
    await goto(Route.search(this.#toQuery()));
  }

  #fromQuery(searchQuery: MetadataSearchDto | SmartSearchDto): SearchFilter {
    let query = 'query' in searchQuery && searchQuery.query ? searchQuery.query : '';
    let queryType = query ? QueryType.SMART : this.#defaultQueryType();

    if ('originalFileName' in searchQuery && searchQuery.originalFileName) {
      query = searchQuery.originalFileName;
      queryType = QueryType.METADATA;
    }

    if ('originalPath' in searchQuery && searchQuery.originalPath) {
      query = searchQuery.originalPath;
      queryType = QueryType.FULL_PATH;
    }

    if ('description' in searchQuery && searchQuery.description) {
      query = searchQuery.description;
      queryType = QueryType.DESCRIPTION;
    }

    if (searchQuery.ocr) {
      query = searchQuery.ocr;
      queryType = QueryType.OCR;
    }

    if (searchQuery.transcript) {
      query = searchQuery.transcript;
      queryType = QueryType.TRANSCRIPT;
    }

    return {
      query,
      ocr: searchQuery.ocr,
      queryType,
      queryAssetId: 'queryAssetId' in searchQuery ? searchQuery.queryAssetId : undefined,
      personIds: new SvelteSet('personIds' in searchQuery ? searchQuery.personIds : []),
      excludePersonIds: new SvelteSet('excludePersonIds' in searchQuery ? searchQuery.excludePersonIds : []),
      onlyPersonIds: searchQuery.onlyPersonIds,
      hasPeople: searchQuery.hasPeople,
      hasNamedFaces: searchQuery.hasNamedFaces,
      hasUnnamedFaces: searchQuery.hasUnnamedFaces,
      tagIds:
        'tagIds' in searchQuery
          ? searchQuery.tagIds === null
            ? null
            : new SvelteSet(searchQuery.tagIds)
          : new SvelteSet(),
      excludeTagIds: new SvelteSet('excludeTagIds' in searchQuery ? searchQuery.excludeTagIds : []),
      albumIds: new SvelteSet('albumIds' in searchQuery ? searchQuery.albumIds : []),
      excludeAlbumIds: new SvelteSet('excludeAlbumIds' in searchQuery ? searchQuery.excludeAlbumIds : []),
      location: {
        country: this.#withNullAsEmptyString(searchQuery.country),
        state: this.#withNullAsEmptyString(searchQuery.state),
        city: this.#withNullAsEmptyString(searchQuery.city),
      },
      camera: {
        make: this.#withNullAsEmptyString(searchQuery.make),
        model: this.#withNullAsEmptyString(searchQuery.model),
        lensModel: this.#withNullAsEmptyString(searchQuery.lensModel),
      },
      date: {
        takenAfter: searchQuery.takenAfter ? this.#toStartOfDayDate(searchQuery.takenAfter) : undefined,
        takenBefore: searchQuery.takenBefore ? this.#toStartOfDayDate(searchQuery.takenBefore) : undefined,
        uploadedAfter: searchQuery.uploadedAfter ? this.#fromLocalDayISO(searchQuery.uploadedAfter) : undefined,
        uploadedBefore: searchQuery.uploadedBefore ? this.#fromLocalDayISO(searchQuery.uploadedBefore) : undefined,
      },
      display: {
        isArchive: searchQuery.visibility === AssetVisibility.Archive,
        isFavorite: searchQuery.isFavorite ?? false,
        isNotFavorite: searchQuery.isFavorite === false,
        isNotInAlbum: 'isNotInAlbum' in searchQuery && (searchQuery.isNotInAlbum ?? false),
      },
      mediaType:
        searchQuery.type === AssetTypeEnum.Image
          ? MediaType.Image
          : searchQuery.type === AssetTypeEnum.Video
            ? MediaType.Video
            : MediaType.All,
      minDuration: 'minDuration' in searchQuery ? searchQuery.minDuration : undefined,
      maxDuration: 'maxDuration' in searchQuery ? searchQuery.maxDuration : undefined,
      rating: searchQuery.rating,
      isPrivate: privateModeManager.enabled ? searchQuery.isPrivate : undefined,
    };
  }

  #toQuery(): MetadataSearchDto | SmartSearchDto {
    let type: AssetTypeEnum | undefined = undefined;
    if (this.filter.mediaType === MediaType.Image) {
      type = AssetTypeEnum.Image;
    } else if (this.filter.mediaType === MediaType.Video) {
      type = AssetTypeEnum.Video;
    }

    const query = this.filter.query || undefined;

    return {
      query: this.filter.queryType === 'smart' ? query : undefined,
      queryAssetId: this.filter.queryAssetId || undefined,
      ocr: this.filter.queryType === 'ocr' ? query : undefined,
      transcript: this.filter.queryType === 'transcript' ? query : undefined,
      originalFileName: this.filter.queryType === 'metadata' ? query : undefined,
      description: this.filter.queryType === 'description' ? query : undefined,
      originalPath: this.filter.queryType === 'fullPath' ? this.filter.query.trim() || undefined : undefined,
      country: this.#emptyStringToNull(this.filter.location.country),
      state: this.#emptyStringToNull(this.filter.location.state),
      city: this.#emptyStringToNull(this.filter.location.city),
      make: this.#emptyStringToNull(this.filter.camera.make),
      model: this.#emptyStringToNull(this.filter.camera.model),
      lensModel: this.#emptyStringToNull(this.filter.camera.lensModel),
      takenAfter: this.filter.date.takenAfter
        ? asLocalTimeISO(this.filter.date.takenAfter.startOf('day') as DateTime<true>)
        : undefined,
      takenBefore: this.filter.date.takenBefore
        ? asLocalTimeISO(this.filter.date.takenBefore.endOf('day') as DateTime<true>)
        : undefined,
      uploadedAfter: this.filter.date.uploadedAfter
        ? this.#toLocalDayISO(this.filter.date.uploadedAfter, 'start')
        : undefined,
      uploadedBefore: this.filter.date.uploadedBefore
        ? this.#toLocalDayISO(this.filter.date.uploadedBefore, 'end')
        : undefined,
      visibility: this.filter.display.isArchive ? AssetVisibility.Archive : undefined,
      isFavorite: this.filter.display.isFavorite || (this.filter.display.isNotFavorite ? false : undefined),
      isNotInAlbum: this.filter.display.isNotInAlbum || undefined,
      // assets outside every album are in none of these albums
      albumIds:
        !this.filter.display.isNotInAlbum && this.filter.albumIds.size > 0 ? [...this.filter.albumIds] : undefined,
      excludeAlbumIds:
        !this.filter.display.isNotInAlbum && this.filter.excludeAlbumIds.size > 0
          ? [...this.filter.excludeAlbumIds]
          : undefined,
      // an asset without faces, or without anyone named, shows none of the picked people
      personIds: this.#withPickedPeople() ? [...this.filter.personIds] : undefined,
      onlyPersonIds: this.#withPickedPeople() ? this.filter.onlyPersonIds : undefined,
      excludePersonIds:
        this.#peopleApply() && this.filter.excludePersonIds.size > 0 ? [...this.filter.excludePersonIds] : undefined,
      hasPeople: this.filter.hasPeople,
      // an asset without any face has no named and no unnamed face either
      hasNamedFaces: this.filter.hasPeople === false ? undefined : this.filter.hasNamedFaces,
      hasUnnamedFaces: this.filter.hasPeople === false ? undefined : this.filter.hasUnnamedFaces,
      tagIds: this.filter.tagIds === null ? null : this.filter.tagIds.size > 0 ? [...this.filter.tagIds] : undefined,
      minDuration: this.filter.minDuration,
      maxDuration: this.filter.maxDuration,
      // untagged assets carry no tag to leave out
      excludeTagIds:
        this.filter.tagIds !== null && this.filter.excludeTagIds.size > 0 ? [...this.filter.excludeTagIds] : undefined,
      type,
      rating: this.filter.rating,
      isPrivate: privateModeManager.enabled ? this.filter.isPrivate : undefined,
    };
  }

  #withPickedPeople() {
    return this.#peopleApply() && this.filter.personIds.size > 0;
  }

  #peopleApply() {
    return this.filter.hasPeople !== false && this.filter.hasNamedFaces !== false;
  }

  #withNullAsEmptyString<T>(value: T | null) {
    return value === null ? '' : value;
  }

  #emptyStringToNull(value: string | undefined) {
    return value === '' ? null : value;
  }

  #toStartOfDayDate(dateString: string) {
    return parseUtcDate(dateString)?.startOf('day') || undefined;
  }

  // an upload date is a real moment, so a picked day runs from local midnight to local midnight
  #toLocalDayISO(date: DateTime, edge: 'start' | 'end') {
    const day = DateTime.local(date.year, date.month, date.day);
    return (edge === 'start' ? day.startOf('day') : day.endOf('day')).toUTC().toISO() ?? undefined;
  }

  // back to the picked day, in the UTC form the date pickers use
  #fromLocalDayISO(dateString: string) {
    const local = DateTime.fromISO(dateString).toLocal();
    return local.isValid ? DateTime.utc(local.year, local.month, local.day) : undefined;
  }

  #defaultQueryType(): QueryType {
    const storedQueryType = localStorage.getItem(QUERY_TYPE_STORAGE_KEY) as QueryType;
    return validQueryTypes.has(storedQueryType) ? storedQueryType : QueryType.SMART;
  }
}

export const searchManager = new SearchManager();
