import { workflowLogsPageSize } from '#lib/constants.ts';
import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import { findOrFail, removeById, replaceById } from '#lib/utils/array-utils.ts';
import {
  createWorkflow,
  deleteWorkflow,
  getWorkflowForShare,
  getWorkflowLogs,
  getWorkflowTriggers,
  previewWorkflow,
  runWorkflow,
  searchWorkflows,
  updateWorkflow,
  type WorkflowCreateDto,
  type WorkflowResponseDto,
  type WorkflowResult,
} from '@immich/sdk';
import { infiniteQueryOptions, queryOptions } from '@tanstack/svelte-query';

export const searchWorkflowsQuery = () =>
  queryOptions({
    queryKey: QueryKeys.workflows(),
    queryFn: ({ signal }) => searchWorkflows({}, { signal }),
  });

export const getWorkflowQuery = (id: string) =>
  queryOptions({
    ...searchWorkflowsQuery(),
    select: findOrFail(id),
  });

export const getWorkflowForShareQuery = (id: string) =>
  queryOptions({
    queryKey: QueryKeys.workflowShare({ id }),
    queryFn: ({ signal }) => getWorkflowForShare({ id }, { signal }),
  });

export const getWorkflowTriggersQuery = () =>
  queryOptions({
    queryKey: QueryKeys.workflowTriggers(),
    queryFn: ({ signal }) => getWorkflowTriggers({ signal }),
  });

export const getWorkflowLogsQuery = (id: string, result?: WorkflowResult) =>
  infiniteQueryOptions({
    queryKey: QueryKeys.workflowLogs({ id, result }),
    queryFn: ({ pageParam: before, signal }) =>
      getWorkflowLogs({ id, result, before, limit: workflowLogsPageSize }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (entries) => (entries.length < workflowLogsPageSize ? undefined : entries.at(-1)?.at),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

export const previewWorkflowQuery = (id: string, limit: number) =>
  queryOptions({
    queryKey: QueryKeys.workflowPreview({ id, limit }),
    queryFn: ({ signal }) => previewWorkflow({ id, limit }, { signal }),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    meta: { error: { toast: 'errors.unable_to_preview_workflow' } },
  });

export const createWorkflowMutation = () =>
  asMutation(createWorkflow, {
    onSuccess: (workflow) =>
      queryClient.setQueryData(searchWorkflowsQuery().queryKey, (workflows) =>
        workflows ? [...workflows, workflow] : workflows,
      ),
    meta: { success: { toast: true }, error: { toast: 'errors.unable_to_create' } },
  });

/** creates several workflows one after the other, for example every template of a pack */
export const createWorkflowsMutation = () =>
  asMutation(
    async (dtos: WorkflowCreateDto[]) => {
      const workflows: WorkflowResponseDto[] = [];
      for (const workflowCreateDto of dtos) {
        workflows.push(await createWorkflow({ workflowCreateDto }));
      }
      return workflows;
    },
    {
      // also after an error, since the workflows before it were created
      onSettled: () => queryClient.invalidateQueries({ queryKey: searchWorkflowsQuery().queryKey, exact: true }),
      meta: { error: { toast: 'errors.unable_to_create' } },
    },
  );

export const runWorkflowMutation = () =>
  asMutation(runWorkflow, {
    meta: { success: { toast: 'workflow_run_started' }, error: { toast: 'errors.unable_to_run_workflow' } },
  });

export const updateWorkflowMutation = () =>
  asMutation(updateWorkflow, {
    onSuccess: (workflow) => queryClient.setQueryData(searchWorkflowsQuery().queryKey, replaceById(workflow)),
    meta: { success: { toast: 'workflow_update_success' }, error: { toast: 'errors.unable_to_update_workflow' } },
  });

export const deleteWorkflowMutation = () =>
  asMutation(deleteWorkflow, {
    onSuccess: (_, [{ id }]) => {
      queryClient.setQueryData(searchWorkflowsQuery().queryKey, removeById(id));
      queryClient.removeQueries({ queryKey: QueryKeys.workflowShare({ id }) });
    },
    meta: { success: { toast: 'workflow_deleted' }, error: { toast: 'errors.unable_to_delete_workflow' } },
  });
