import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { getTakeoutExport } from '@immich/sdk';
import type { PageLoad } from './$types';

export const load = (async ({ url, params }) => {
  await authenticate(url);
  const takeoutExport = await getTakeoutExport({ id: params.exportId });
  const $t = await getFormatter();

  return {
    takeoutExport,
    meta: {
      title: $t('takeout_export'),
    },
  };
}) satisfies PageLoad;
