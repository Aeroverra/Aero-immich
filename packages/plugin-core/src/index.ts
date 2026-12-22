import { wrapper } from '@immich/plugin-sdk';
import { AssetVisibility } from '@immich/sdk';
import type { Manifest } from '../dist/index.d.ts';
import { resolveNames, resolveTagNames } from './names.js';

type MatchValueConfig = {
  pattern?: string;
  matchType?: 'contains' | 'exact' | 'regex' | 'startsWith' | 'missing' | 'present';
  caseSensitive?: boolean;
  inverse?: boolean;
};

type ListMatching = 'all' | 'any' | 'none';

const listMatching = <T>(matching: ListMatching, items: T[], isMatch: (item: T) => boolean) => {
  switch (matching) {
    case 'any': {
      return items.some((item) => isMatch(item));
    }

    case 'all': {
      return items.every((item) => isMatch(item));
    }

    case 'none': {
      return !items.some((item) => isMatch(item));
    }
  }
};

/** whether the value matches, or undefined for an unknown match type */
const matchValue = (value: string | null, config: MatchValueConfig): boolean | undefined => {
  const { pattern = '', matchType = 'contains', caseSensitive = false } = config;

  if (value === null) {
    return matchType === 'missing';
  }

  if (matchType === 'regex') {
    // the pattern is not lowercased: that would turn escapes like \D, \S or \W into \d, \s and \w
    return new RegExp(pattern, caseSensitive ? '' : 'i').test(value);
  }

  const searchName = caseSensitive ? value : value.toLowerCase();
  const searchPattern = caseSensitive ? pattern : pattern.toLowerCase();

  switch (matchType) {
    case 'contains': {
      return searchName.includes(searchPattern);
    }

    case 'exact': {
      return searchName === searchPattern;
    }

    case 'startsWith': {
      return searchName.startsWith(searchPattern);
    }

    case 'present': {
      return true;
    }

    case 'missing': {
      // value is not null at this point
      return false;
    }

    default: {
      return undefined;
    }
  }
};

const matchValueResult = (value: string | null, config: MatchValueConfig) => {
  const matched = matchValue(value, config);
  if (matched === undefined) {
    return {};
  }

  return { workflow: { continue: matched !== !!config.inverse } };
};

const parseAspectRatio = (value: string | undefined) => {
  const match = /^\s*(\d+(?:\.\d+)?)\s*[:/x]\s*(\d+(?:\.\d+)?)\s*$/i.exec(value ?? '');
  if (!match) {
    return;
  }

  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? width / height : undefined;
};

type Handlers = Parameters<typeof wrapper<Manifest>>[0];

type FilterResponse = { workflow?: { continue?: boolean } } | undefined;

/** lets through what the filter stops and stops what it lets through, when the step asks for the inverse */
const invertible =
  <Payload extends { config: { inverse?: boolean } }, Response extends FilterResponse>(
    filter: (payload: Payload) => Response,
  ) =>
  (payload: Payload): Response => {
    const response = filter(payload);
    const matched = response?.workflow?.continue;
    if (!payload.config.inverse || typeof matched !== 'boolean') {
      return response;
    }

    return { ...response, workflow: { ...response?.workflow, continue: !matched } } as Response;
  };

type FilterGroupStep = { method?: string; config?: Record<string, unknown> | null };

const PLUGIN_NAME = 'immich-plugin-core';

/** the methods a filter group can hold: the filters of this plugin, including other groups */
const groupFilterNames = new Set<string>([
  'assetFileFilter',
  'assetLocationFilter',
  'assetExifFilter',
  'assetOcrFilter',
  'assetDimensionFilter',
  'assetDateFilter',
  'assetMissingTimeZoneFilter',
  'assetTagFilter',
  'assetPersonFilter',
  'assetPeopleChangeFilter',
  'assetTypeFilter',
  'assetFilterGroup',
] satisfies Array<keyof Handlers>);

const handlers: Handlers = {
  assetAddTags: ({ config, data, functions }) => {
    const names = config.tagName ? resolveTagNames(config.tagName, data.asset) : undefined;
    if (names) {
      // a name with placeholders differs per asset, so nothing is kept in the step: only what the asset lacks is added
      const assetTagIds = new Set(data.asset.tags.map((tag) => tag.id));
      const assetTagValues = new Set(data.asset.tags.map((tag) => tag.value));
      const missingNames = names.filter((name) => !assetTagValues.has(name));
      const created = missingNames.length > 0 ? functions.upsertTags({ tags: missingNames }) : [];
      const tagIds = [...config.tags, ...created.map((tag) => tag.id)].filter((id) => !assetTagIds.has(id));
      if (tagIds.length > 0) {
        functions.bulkTagAssets({ assetIds: [data.asset.id], tagIds });
      }

      return {};
    }

    if (config.tags.length === 0) {
      if (!config.tagName) {
        return {};
      }

      // creates the tag (and its parents) the first time, then the step keeps using its id
      const [tag] = functions.upsertTags({ tags: [config.tagName] });
      if (!tag) {
        return {};
      }

      config.tags.push(tag.id);
    }

    functions.bulkTagAssets({ assetIds: [data.asset.id], tagIds: config.tags });
    return {};
  },

  assetRemoveTags: ({ config, data, functions }) => {
    if (config.tags.length > 0) {
      functions.bulkUntagAssets({ assetIds: [data.asset.id], tagIds: config.tags });
    }

    return {};
  },

  assetPersonTags: ({ config, data, functions }) => {
    // without people there is nothing to decide on, and the tags of every asset would be removed
    if (config.people.length === 0) {
      return {};
    }

    if (config.tags.length === 0) {
      if (!config.tagName) {
        return {};
      }

      // creates the tag (and its parents) the first time, then the step keeps using its id
      const [tag] = functions.upsertTags({ tags: [config.tagName] });
      if (!tag) {
        return {};
      }

      config.tags.push(tag.id);
    }

    const assetPersonIds = new Set((data.asset.people ?? []).map((person) => person.id));
    const assetTagIds = new Set(data.asset.tags.map((tag) => tag.id));
    const matched = listMatching(config.matching === 'all' ? 'all' : 'any', config.people, (id) =>
      assetPersonIds.has(id),
    );

    // the host is only called when the asset is not in the wanted state yet
    if (matched && config.tags.some((id) => !assetTagIds.has(id))) {
      functions.bulkTagAssets({ assetIds: [data.asset.id], tagIds: config.tags });
    } else if (!matched && config.tags.some((id) => assetTagIds.has(id))) {
      functions.bulkUntagAssets({ assetIds: [data.asset.id], tagIds: config.tags });
    }

    return {};
  },

  assetAddToAlbums: ({ config, data, functions }) => {
    const assetId = data.asset.id;

    const names = config.albumName ? resolveNames(config.albumName, data.asset) : undefined;
    if (names) {
      // a name with placeholders differs per asset, so the albums are looked up by name every time
      const albumIds = [...config.albumIds];
      for (const albumName of names) {
        const [existing] = functions.searchAlbums({ name: albumName });
        if (existing) {
          albumIds.push(existing.id);
        } else {
          functions.createAlbum({ albumName, assetIds: [assetId] });
        }
      }

      if (albumIds.length === 1) {
        functions.addAssetsToAlbum(albumIds[0], [assetId]);
      } else if (albumIds.length > 1) {
        functions.addAssetsToAlbums({ albumIds, assetIds: [assetId] });
      }

      return {};
    }

    if (config.albumIds.length === 0) {
      if (!config.albumName) {
        return {};
      }

      const [existing] = functions.searchAlbums({ name: config.albumName });
      if (!existing) {
        const created = functions.createAlbum({ albumName: config.albumName, assetIds: [assetId] });
        config.albumIds.push(created.id);
        return {};
      }

      config.albumIds.push(existing.id);
    }

    if (config.albumIds.length === 1) {
      functions.addAssetsToAlbum(config.albumIds[0], [assetId]);
      return {};
    }

    functions.addAssetsToAlbums({ albumIds: config.albumIds, assetIds: [assetId] });
    return {};
  },

  assetArchive: ({ config, data }) => {
    if (!config.inverse && data.asset.visibility !== AssetVisibility.Archive) {
      return { changes: { asset: { visibility: AssetVisibility.Archive } } };
    }

    if (config.inverse && data.asset.visibility === AssetVisibility.Archive) {
      return { changes: { asset: { visibility: AssetVisibility.Timeline } } };
    }

    return {};
  },

  assetFavorite: ({ config, data }) => {
    const target = config.inverse ? false : true;
    if (target !== data.asset.isFavorite) {
      return {
        changes: {
          asset: { isFavorite: target },
        },
      };
    }
  },

  assetFileFilter: ({ data, config }) =>
    matchValueResult(config.usePath ? data.asset.originalPath : data.asset.originalFileName, config),

  assetLocationFilter: invertible(({ config, data }) => {
    if (
      (config.region?.country && config.region.country !== data.asset.exifInfo?.country) ||
      (config.region?.state && config.region.state !== data.asset.exifInfo?.state) ||
      (config.region?.city && config.region.city !== data.asset.exifInfo?.city)
    ) {
      return { workflow: { continue: false } };
    }

    const configLat = config.coordinate?.latitude;
    const configLon = config.coordinate?.longitude;

    if (configLat === undefined || configLon === undefined) {
      return { workflow: { continue: true } };
    }

    const assetLat = data.asset.exifInfo?.latitude;
    const assetLon = data.asset.exifInfo?.longitude;

    if (assetLat === undefined || assetLat === null || assetLon === undefined || assetLon === null) {
      return { workflow: { continue: false } };
    }

    const earthDiameter = 12742;
    const deg = Math.PI / 180;
    const delta = Math.asin(
      Math.sqrt(
        Math.pow(Math.sin((assetLat * deg - configLat * deg) / 2), 2) +
          Math.cos(assetLat * deg) *
            Math.cos(configLat * deg) *
            Math.pow(Math.sin((assetLon * deg - configLon * deg) / 2), 2),
      ),
    );

    return { workflow: { continue: earthDiameter * delta <= (config.coordinate?.radius ?? 0) } };
  }),

  assetExifFilter: ({ config, data }) => {
    let value = data.asset.exifInfo?.[config.property];

    // Empty EXIF value is treated as missing to mirror behavior of the web UI
    return matchValueResult(value === null || value === undefined || value === '' ? null : String(value), config);
  },

  assetFilterGroup: invertible((payload) => {
    const filters = (payload.config.filters ?? []) as FilterGroupStep[];
    const passes = ({ method = '', config }: FilterGroupStep) => {
      const [pluginName, methodName] = method.split('#');
      if (pluginName !== PLUGIN_NAME || !groupFilterNames.has(methodName)) {
        throw new Error(`A filter group can only hold filters of ${PLUGIN_NAME}, not "${method}"`);
      }

      const handler = handlers[methodName as keyof Handlers] as (
        input: typeof payload,
      ) => ReturnType<Handlers['assetFilterGroup']>;
      const response = handler({ ...payload, config: (config ?? {}) as typeof payload.config });
      return response?.workflow?.continue !== false;
    };

    // like a workflow without filters, a group without filters lets every asset through
    let matched = true;
    if (filters.length > 0) {
      switch (payload.config.mode ?? 'any') {
        case 'all': {
          matched = filters.every((filter) => passes(filter));
          break;
        }

        case 'none': {
          matched = !filters.some((filter) => passes(filter));
          break;
        }

        default: {
          matched = filters.some((filter) => passes(filter));
        }
      }
    }

    return { workflow: { continue: matched } };
  }),

  assetDateFilter: invertible(({ config, data }) => {
    const assetDate = new Date(data.asset.localDateTime);
    let startDate = new Date(config.startDate.year, config.startDate.month - 1, config.startDate.day);
    let endDate = new Date(config.endDate.year, config.endDate.month - 1, config.endDate.day + 1);

    if (config.recurring) {
      startDate.setFullYear(assetDate.getFullYear());
      endDate.setFullYear(assetDate.getFullYear());

      if (endDate < startDate) {
        if (assetDate > endDate) {
          endDate.setFullYear(endDate.getFullYear() + 1);
        } else {
          startDate.setFullYear(startDate.getFullYear() - 1);
        }
      }
    }

    return { workflow: { continue: assetDate >= startDate && assetDate < endDate } };
  }),

  assetLock: ({ config, data }) => {
    if (!config.inverse && data.asset.visibility !== AssetVisibility.Locked) {
      return { changes: { asset: { visibility: AssetVisibility.Locked } } };
    }

    if (config.inverse && data.asset.visibility === AssetVisibility.Locked) {
      return { changes: { asset: { visibility: AssetVisibility.Timeline } } };
    }

    return {};
  },

  assetMissingTimeZoneFilter: ({ config, data }) => {
    const hasTimeZone = !!data.asset?.exifInfo?.timeZone;
    const needsTimeZone = config.inverse ? true : false;
    return { workflow: { continue: hasTimeZone === needsTimeZone } };
  },

  assetOcrFilter: ({ config, data }) => {
    const minY = config.minY ?? 0;
    const maxY = config.maxY ?? 1;
    const entries = (data.asset.ocr ?? []).filter((ocr) => {
      // where the top edge of the text is, from 0 (top of the image) to 1 (bottom)
      const top = Math.min(ocr.y1, ocr.y2, ocr.y3, ocr.y4);
      return ocr.textScore >= (config.minScore ?? 0) && top >= minY && top <= maxY;
    });

    let matched: boolean;
    if (config.matchType === 'present') {
      matched = entries.length > 0;
    } else if (config.matchType === 'missing') {
      matched = entries.length === 0;
    } else {
      const texts =
        config.matchScope === 'full' ? [entries.map((ocr) => ocr.text).join(' ')] : entries.map((ocr) => ocr.text);
      matched = texts.some((text) => matchValue(text, config));
    }

    return { workflow: { continue: matched !== !!config.inverse } };
  },

  assetDimensionFilter: ({ config, data }) => {
    const width = data.asset.width ?? data.asset.exifInfo?.exifImageWidth;
    const height = data.asset.height ?? data.asset.exifInfo?.exifImageHeight;

    let matched = !!width && !!height;
    if (matched && width && height) {
      const orientation = config.orientation ?? 'any';
      if (orientation === 'portrait') {
        matched = height > width;
      } else if (orientation === 'landscape') {
        matched = width > height;
      } else if (orientation === 'square') {
        matched = width === height;
      }

      const ratio = parseAspectRatio(config.aspectRatio);
      if (matched && ratio) {
        const tolerance = (config.tolerance ?? 1) / 100;
        matched = Math.abs(width / height / ratio - 1) <= tolerance;
      }
    }

    return { workflow: { continue: matched !== !!config.inverse } };
  },

  assetTagFilter: invertible(({ config, data }) => {
    const assetTagIds = new Set(data.asset.tags.map((tag) => tag.id));
    const assetTagValues = data.asset.tags.map((tag) => tag.value);
    const isTagStringMatch = (tagValue: string) =>
      assetTagValues.some((value) => value === tagValue || value.startsWith(`${tagValue}/`));

    const idsMatch = listMatching(config.matching, config.tags ?? [], (id) => assetTagIds.has(id));
    const valuesMatch = listMatching(config.matching, config.tagValues ?? [], isTagStringMatch);

    if (config.matching === 'any' && (idsMatch || valuesMatch)) {
      return { workflow: { continue: true } };
    }

    return { workflow: { continue: idsMatch && valuesMatch } };
  }),

  assetPersonFilter: invertible(({ config, data }) => {
    const assetPersonIds = new Set((data.asset.people ?? []).map((person) => person.id));
    const people = config.people ?? [];
    const matching = config.matching ?? 'any';

    // without a list the filter is about having people at all
    if (people.length === 0) {
      return { workflow: { continue: matching === 'none' ? assetPersonIds.size === 0 : assetPersonIds.size > 0 } };
    }

    return { workflow: { continue: listMatching(matching, people, (id) => assetPersonIds.has(id)) } };
  }),

  assetPeopleChangeFilter: invertible(({ config, data }) => {
    const change = config.change ?? 'added';
    const people = new Set(config.people ?? []);
    // only the AssetPeopleChanged trigger tells who was added or removed
    const changed = [
      ...(change === 'removed' ? [] : (data.asset.peopleAdded ?? [])),
      ...(change === 'added' ? [] : (data.asset.peopleRemoved ?? [])),
    ];
    const isMatch = changed.some(
      (person) => (!config.namedOnly || person.name !== '') && (people.size === 0 || people.has(person.id)),
    );

    return { workflow: { continue: isMatch } };
  }),

  assetTypeFilter: invertible(({ config, data }) => {
    return { workflow: { continue: config.allowedTypes.includes(data.asset.type) } };
  }),

  assetVisibility: ({ config }) => ({
    changes: { asset: { visibility: config.visibility as AssetVisibility } },
  }),

  webhook: ({ config, data, functions, type, trigger }) => {
    const headers: Record<string, string> = {};

    if (config.headerName && config.headerValue) {
      headers[config.headerName] = config.headerValue;
    }

    headers['Content-Type'] = 'application/json';

    functions.httpRequest(config.url, {
      method: config.method ?? 'POST',
      body: JSON.stringify({
        type,
        trigger,
        data,
      }),
      headers,
    });

    return {};
  },
};

const methods = wrapper<Manifest>(handlers);

const {
  assetAddTags,
  assetRemoveTags,
  assetPersonTags,
  assetAddToAlbums,
  assetArchive,
  assetFavorite,
  assetFileFilter,
  assetLocationFilter,
  assetExifFilter,
  assetDateFilter,
  assetLock,
  assetMissingTimeZoneFilter,
  assetOcrFilter,
  assetDimensionFilter,
  assetFilterGroup,
  assetTagFilter,
  assetPersonFilter,
  assetPeopleChangeFilter,
  assetTypeFilter,
  assetVisibility,
  webhook,

  // should be empty. ensures that every field is destructured
  ...rest
} = methods;

export {
  assetAddTags,
  assetRemoveTags,
  assetPersonTags,
  assetAddToAlbums,
  assetArchive,
  assetFavorite,
  assetFileFilter,
  assetLocationFilter,
  assetExifFilter,
  assetDateFilter,
  assetLock,
  assetMissingTimeZoneFilter,
  assetOcrFilter,
  assetDimensionFilter,
  assetFilterGroup,
  assetTagFilter,
  assetPersonFilter,
  assetPeopleChangeFilter,
  assetTypeFilter,
  assetVisibility,
  webhook,
};

'All methods must be destructured and exported' satisfies string & typeof rest;
