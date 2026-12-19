import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { getAlbumInfoQuery } from '#lib/queries/album.query.ts';
import { queryClient } from '#lib/queries/client.ts';
import { Route } from '#lib/route.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { isHttpError } from '@immich/sdk';
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load = (async ({ params, url }) => {
  await authenticate(url);

  let album;
  try {
    album = await queryClient.query({ ...getAlbumInfoQuery(params.albumId), staleTime: 0 });
  } catch (error) {
    // a private album is hidden as a whole while the mode is off: the server answers 400 and the list is the way out
    if (isHttpError(error) && error.status === 400 && !privateModeManager.enabled) {
      redirect(307, Route.albums());
    }
    throw error;
  }

  return {
    meta: {
      title: album.albumName,
    },
  };
}) satisfies PageLoad;
