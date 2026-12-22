import type { AssetV1, AssetV1Person } from '@immich/plugin-sdk';

type Asset = AssetV1['asset'];
type PlaceholderValue = string | null | undefined;

/** how many names one run of a step can make from a name with placeholders */
export const MAX_NAMES_PER_RUN = 20;
const MAX_VALUE_LENGTH = 100;

const localDatePattern = /^(\d{4})-(\d{2})-(\d{2})/;

const datePart = (asset: Asset, index: 1 | 2 | 3) => localDatePattern.exec(String(asset.localDateTime ?? ''))?.[index];
const names = (people?: AssetV1Person[]) => (people ?? []).map(({ name }) => name);

const camera = ({ exifInfo }: Asset) => {
  const make = exifInfo?.make?.trim() ?? '';
  const model = exifInfo?.model?.trim() ?? '';
  // most models already start with the make ("Canon EOS R5"), some do not ("Apple" + "iPhone 15")
  return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
};

const types: Record<string, string> = { IMAGE: 'Image', VIDEO: 'Video', AUDIO: 'Audio', OTHER: 'Other' };

const placeholders: Record<string, (asset: Asset) => PlaceholderValue[]> = {
  year: (asset) => [datePart(asset, 1)],
  month: (asset) => [datePart(asset, 2)],
  day: (asset) => [datePart(asset, 3)],
  city: (asset) => [asset.exifInfo?.city],
  state: (asset) => [asset.exifInfo?.state],
  country: (asset) => [asset.exifInfo?.country],
  type: (asset) => [types[asset.type]],
  camera: (asset) => [camera(asset)],
  person: (asset) => names(asset.people),
  personAdded: (asset) => names(asset.peopleAdded),
  personRemoved: (asset) => names(asset.peopleRemoved),
};

export const placeholderNames = Object.keys(placeholders);

// only the placeholders above are filled in: other text in braces is part of the name, as it always was
const placeholderPattern = new RegExp(String.raw`\{\s*(${placeholderNames.join('|')})\s*\}`, 'g');

/** a value can not open another level of a nested name, and is short enough to stay readable */
const cleanValue = (value: PlaceholderValue) =>
  [
    ...String(value ?? '')
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\//g, '-')
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, MAX_VALUE_LENGTH)
    .join('')
    .trim();

/**
The names a name with placeholders stands for with this asset, or undefined for a name without placeholders (also a
name with other text in braces, like "a{b}"). A placeholder with several values (the people of an asset) gives one name
per value, a placeholder without a value gives no name at all.
*/
export const resolveNames = (template: string, asset: Asset): string[] | undefined => {
  const keys = [...new Set([...template.matchAll(placeholderPattern)].map(([, key]) => key))];
  if (keys.length === 0) {
    return;
  }

  let combinations: Array<Record<string, string>> = [{}];
  for (const key of keys) {
    const values = [...new Set(placeholders[key](asset).map((value) => cleanValue(value)))].filter(Boolean);
    combinations = combinations
      .flatMap((combination) => values.map((value) => ({ ...combination, [key]: value })))
      .slice(0, MAX_NAMES_PER_RUN);
  }

  const resolved = combinations.map((combination) =>
    template.replace(placeholderPattern, (_, key: string) => combination[key]).trim(),
  );

  return [...new Set(resolved)].filter(Boolean);
};

/** like resolveNames, with the levels of a nested tag as the server stores them */
export const resolveTagNames = (template: string, asset: Asset) =>
  resolveNames(template, asset)
    ?.map((name) =>
      name
        .split('/')
        .map((part) => part.trim())
        .filter(Boolean)
        .join('/'),
    )
    .filter(Boolean);
