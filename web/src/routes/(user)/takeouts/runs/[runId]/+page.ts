import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { getTakeoutRun } from '@immich/sdk';
import type { PageLoad } from './$types';

export const load = (async ({ url, params }) => {
  await authenticate(url);
  const run = await getTakeoutRun({ id: params.runId });
  const $t = await getFormatter();

  return {
    run,
    meta: {
      title: $t('takeout_run_import'),
    },
  };
}) satisfies PageLoad;
