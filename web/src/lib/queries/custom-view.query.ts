import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import {
  createCustomView,
  deleteCustomView,
  getActiveCustomView,
  getCustomViews,
  updateCustomView,
  type CustomViewResponseDto,
} from '@immich/sdk';
import { queryOptions } from '@tanstack/svelte-query';

const invalidateCustomViews = () => queryClient.invalidateQueries({ queryKey: QueryKeys.customViews() });

// the server lists private views only while private mode is unlocked, and a switched view can time out or be
// deleted on another device, so the views are always fetched again. `tagId` lists the views with a rule on that tag,
// `assetId` the views that show that asset
export const getCustomViewsQuery = (params: { tagId?: string; assetId?: string } = {}) =>
  queryOptions({
    queryKey: QueryKeys.customViewList(params),
    queryFn: ({ signal }) => getCustomViews(params, { signal }),
    staleTime: 0,
  });

export const getActiveCustomViewQuery = () =>
  queryOptions({
    queryKey: QueryKeys.activeCustomView(),
    queryFn: ({ signal }) => getActiveCustomView({ signal }),
    staleTime: 0,
  });

export const createCustomViewMutation = () =>
  asMutation(createCustomView, {
    onSuccess: invalidateCustomViews,
    meta: { error: { toast: 'errors.unable_to_save_custom_view' } },
  });

export const updateCustomViewMutation = () =>
  asMutation(updateCustomView, {
    onSuccess: invalidateCustomViews,
    meta: { error: { toast: 'errors.unable_to_save_custom_view' } },
  });

// saves the order of every view that moved, one at a time; the list is fetched again even when one of them fails
const reorderCustomViews = async (views: CustomViewResponseDto[]) => {
  for (const [order, view] of views.entries()) {
    if (view.order !== order) {
      await updateCustomView({ id: view.id, customViewUpdateDto: { order } });
    }
  }
};

export const reorderCustomViewsMutation = () =>
  asMutation(reorderCustomViews, {
    onSettled: invalidateCustomViews,
    meta: { error: { toast: 'errors.unable_to_save_custom_view' } },
  });

export const deleteCustomViewMutation = () =>
  asMutation(deleteCustomView, {
    onSuccess: invalidateCustomViews,
    meta: { error: { toast: 'errors.unable_to_delete_custom_view' } },
  });
