import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { getTakeoutSettings } from '@immich/sdk';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  const settings = await getTakeoutSettings();
  const $t = await getFormatter();

  return {
    settings,
    meta: {
      title: $t('takeout_settings'),
    },
  };
}) satisfies PageLoad;
