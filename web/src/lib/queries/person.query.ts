import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import {
  addPersonToAssets,
  createPerson,
  getAllPeople,
  getPerson,
  getPersonAssetCounts,
  getPersonStatistics,
  getUsersForPeople,
  mergePeople,
  reassignFaces,
  removePersonFromAssets,
  removeUsersFromPeople,
  unassignFaces,
  updatePeople,
  updatePerson,
  upsertPeopleUsers,
  type BulkIdResponseDto,
  type PeopleResponseDto,
  type PersonResponseDto,
} from '@immich/sdk';
import { infiniteQueryOptions, queryOptions, type InfiniteData, type MutationMeta } from '@tanstack/svelte-query';

type GetAllPeopleParams = Parameters<typeof getAllPeople>[0];
type GetUsersForPeopleParams = Parameters<typeof getUsersForPeople>[0];

const invalidatePeople = () => queryClient.invalidateQueries({ queryKey: QueryKeys.people() });

export const getAllPeopleQuery = (params: GetAllPeopleParams) =>
  queryOptions({
    queryKey: QueryKeys.peopleList(params),
    queryFn: ({ signal }) => getAllPeople(params, { signal }),
  });

/** Whether there are any pets: a page of one pet with the total */
export const getPetsQuery = () => getAllPeopleQuery({ isPet: true, withHidden: true, size: 1 });

export const getAllPeoplePagesQuery = (params: GetAllPeopleParams) =>
  infiniteQueryOptions({
    queryKey: QueryKeys.peoplePages(params),
    queryFn: ({ pageParam, signal }) => getAllPeople({ ...params, page: pageParam }, { signal }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: ({ hasNextPage }, pages) => (hasNextPage ? pages.length + 1 : undefined),
  });

export const fetchFirstPeoplePage = (params: GetAllPeopleParams) => {
  const options = getAllPeoplePagesQuery(params);
  queryClient.setQueryData(
    options.queryKey,
    (data) => data && { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
  );
  return queryClient.fetchInfiniteQuery({ ...options, staleTime: 0 });
};

export const getPersonQuery = (id: string) =>
  queryOptions({
    queryKey: QueryKeys.person({ id }),
    queryFn: ({ signal }) => getPerson({ id }, { signal }),
  });

export const getPersonStatisticsQuery = (id: string) =>
  queryOptions({
    queryKey: QueryKeys.personStatistics({ id }),
    queryFn: ({ signal }) => getPersonStatistics({ id }, { signal }),
  });

export const getUsersForPeopleQuery = (params: GetUsersForPeopleParams) =>
  queryOptions({
    queryKey: QueryKeys.peopleUsers(params),
    queryFn: ({ signal }) => getUsersForPeople(params, { signal }),
    staleTime: 0,
  });

export const updateCachedPerson = (id: string, update: (person: PersonResponseDto) => PersonResponseDto) => {
  const updatePage = (page: PeopleResponseDto) => ({
    ...page,
    people: page.people.map((person) => (person.id === id ? update(person) : person)),
  });

  queryClient.setQueryData(getPersonQuery(id).queryKey, (person) => person && update(person));
  queryClient.setQueriesData<PeopleResponseDto>(
    { queryKey: QueryKeys.peopleList({}) },
    (data) => data && updatePage(data),
  );
  queryClient.setQueriesData<InfiniteData<PeopleResponseDto>>(
    { queryKey: QueryKeys.peoplePages({}) },
    (data) => data && { ...data, pages: data.pages.map((page) => updatePage(page)) },
  );
};

export const createPersonMutation = (meta?: MutationMeta) =>
  asMutation(createPerson, { onSuccess: invalidatePeople, meta });

export const updatePersonMutation = (meta?: MutationMeta) =>
  asMutation(updatePerson, {
    onSuccess: (response, [{ id, personUpdateDto }]) => {
      const isOtherUser = !!personUpdateDto.userId && personUpdateDto.userId !== authManager.user.id;
      return isOtherUser ? invalidatePeople() : updateCachedPerson(id, () => response);
    },
    meta,
  });

export const updatePeopleMutation = (meta?: MutationMeta) =>
  asMutation(updatePeople, {
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QueryKeys.people(), refetchType: 'none' }),
    meta,
  });

export const mergePeopleMutation = (meta?: MutationMeta) =>
  asMutation(mergePeople, {
    onSuccess: (_, [{ mergePersonDto }]) => {
      for (const id of mergePersonDto.ids.slice(1)) {
        queryClient.removeQueries({ queryKey: QueryKeys.person({ id }) });
      }
      return invalidatePeople();
    },
    meta,
  });

export const reassignFacesMutation = (meta?: MutationMeta) =>
  asMutation(reassignFaces, { onSuccess: invalidatePeople, meta });

export const upsertPeopleUsersMutation = () => asMutation(upsertPeopleUsers, { onSuccess: invalidatePeople });

export const removeUsersFromPeopleMutation = (meta?: MutationMeta) =>
  asMutation(removeUsersFromPeople, { onSuccess: invalidatePeople, meta });

export const getPersonAssetCountsQuery = (assetIds: string[]) =>
  queryOptions({
    queryKey: QueryKeys.personAssetCounts({ assetIds: [...assetIds].sort() }),
    queryFn: ({ signal }) => getPersonAssetCounts({ personAssetCountsDto: { assetIds } }, { signal }),
    gcTime: 0,
  });

/** a person can be on tens of thousands of assets, so they are unassigned a part at a time */
const UNASSIGN_BATCH_SIZE = 1000;

type UnassignFacesOptions = {
  id: string;
  assetIds: string[];
  /** how many of the assets are done, after each part */
  onProgress?: (count: number) => void;
  /** asked before each part */
  isStopped?: () => boolean;
};

/** Takes a person off their faces on the assets. What was done before a part failed is returned along with the error. */
const unassignFacesInBatches = async ({ id, assetIds, onProgress, isStopped }: UnassignFacesOptions) => {
  const result = {
    assetIds: [] as string[],
    results: [] as BulkIdResponseDto[],
    personDeleted: false,
    unmatchableFaces: 0,
    error: undefined as unknown,
  };

  try {
    for (let start = 0; start < assetIds.length && !result.personDeleted && !isStopped?.();) {
      const ids = assetIds.slice(start, start + UNASSIGN_BATCH_SIZE);
      const { results, personDeleted, unmatchableFaces } = await unassignFaces({ id, bulkIdsDto: { ids } });
      result.results.push(...results);
      result.assetIds.push(...results.filter(({ success }) => success).map(({ id }) => id));
      result.personDeleted = personDeleted;
      result.unmatchableFaces += unmatchableFaces;
      start += ids.length;
      onProgress?.(start);
    }
  } catch (error) {
    result.error = error;
  }

  if (result.assetIds.length > 0) {
    eventManager.emit('AssetsPeopleUpdate', result.assetIds);
    eventManager.emit('PersonUnassign', { id, assetIds: result.assetIds, personDeleted: result.personDeleted });
  }
  return result;
};

/** a deleted person is left alone: it can still be on the page, and asking for it again would fail */
const invalidatePeopleExcept = (deletedIds: string[]) =>
  Promise.all([
    queryClient.invalidateQueries({
      queryKey: QueryKeys.people(),
      predicate: ({ queryKey }) => !deletedIds.includes(queryKey[1] as string),
    }),
    queryClient.invalidateQueries({ queryKey: QueryKeys.faces() }),
  ]);

export const unassignFacesMutation = () =>
  asMutation(unassignFacesInBatches, {
    onSettled: (result, _error, [{ id }]) => invalidatePeopleExcept(result?.personDeleted ? [id] : []),
  });

/**
Adds and takes off people on the assets, one request per person; the results of each side. A removal leaves the faces
found in the picture alone, unless they are to be unassigned too.
*/
const updateAssetPeople = async ({
  assetIds,
  addIds,
  removeIds,
  unassign = false,
}: {
  assetIds: string[];
  addIds: string[];
  removeIds: string[];
  unassign?: boolean;
}) => {
  const added: BulkIdResponseDto[] = [];
  for (const id of addIds) {
    added.push(...(await addPersonToAssets({ id, bulkIdsDto: { ids: assetIds } })));
  }
  const removed: BulkIdResponseDto[] = [];
  const deletedIds: string[] = [];
  let unmatchableFaces = 0;
  for (const id of removeIds) {
    if (!unassign) {
      removed.push(...(await removePersonFromAssets({ id, bulkIdsDto: { ids: assetIds } })));
      continue;
    }

    const result = await unassignFacesInBatches({ id, assetIds });
    if (result.error) {
      throw result.error;
    }
    removed.push(...result.results);
    unmatchableFaces += result.unmatchableFaces;
    if (result.personDeleted) {
      deletedIds.push(id);
    }
  }
  return { added, removed, deletedIds, unmatchableFaces };
};

export const updateAssetPeopleMutation = () =>
  asMutation(updateAssetPeople, {
    onSuccess: ({ added, removed }) => {
      const changedIds = new Set([...added, ...removed].filter(({ success }) => success).map(({ id }) => id));
      if (changedIds.size > 0) {
        eventManager.emit('AssetsPeopleUpdate', [...changedIds]);
      }
    },
    onSettled: (result) => invalidatePeopleExcept(result?.deletedIds ?? []),
  });
