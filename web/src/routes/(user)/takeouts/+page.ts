import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { getTakeoutOverview } from '@immich/sdk';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  const overview = await getTakeoutOverview();
  const $t = await getFormatter();

  return {
    overview,
    meta: {
      title: $t('takeouts'),
    },
  };
}) satisfies PageLoad;
