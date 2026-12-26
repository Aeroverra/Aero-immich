import { executeMutation } from '#lib/queries/client.ts';
import type { CreateMutationOptions } from '@tanstack/svelte-query';
import { noop } from 'lodash-es';

let pending: Promise<unknown> = Promise.resolve();

/**
Decisions show at once and are saved in the background, one after the other,
so that undoing the last one can never overtake it.
*/
export const enqueue = <T>(action: () => Promise<T>): Promise<T> => {
  const next = pending.then(action);
  pending = next.catch(noop);
  return next;
};

/** resolves once every decision so far is saved */
export const settleReview = async () => {
  await pending;
};

/** runs a mutation and tells whether it worked; a failure shows its own message */
export const succeeds = async <TData, TError, TVariables, TContext>(
  options: () => CreateMutationOptions<TData, TError, TVariables, TContext>,
  variables: TVariables,
): Promise<boolean> => {
  let isDone = false;
  await executeMutation(
    options as () => CreateMutationOptions<unknown, unknown, TVariables>,
    ...([variables, { onSuccess: () => void (isDone = true) }] as never),
  );
  return isDone;
};
