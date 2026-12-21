import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { TakeoutLargerVersionFilter, getTakeoutLargerVersions } from '@immich/sdk';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  const largerVersions = await getTakeoutLargerVersions({ status: TakeoutLargerVersionFilter.Pending });
  const $t = await getFormatter();

  return {
    largerVersions,
    meta: {
      title: $t('takeout_larger_versions'),
    },
  };
}) satisfies PageLoad;
