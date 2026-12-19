import WorkflowRunModal from '#lib/modals/WorkflowRunModal.svelte';
import { factory } from '#test/unit/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import type { Mock } from '#test/unit/mocks/mock.ts';
import type { WorkflowPreviewResponseDto } from '@immich/sdk';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

const summary = () => page.getByTestId('workflow-run-summary');
const submit = (name: string) => page.getByRole('button', { name, exact: true });

const setup = async (
  { api, settle }: Pick<Mock, 'api' | 'settle'>,
  preview: Partial<WorkflowPreviewResponseDto>,
  props: { hasChanges?: boolean } = {},
) => {
  const workflow = factory.workflow({ name: 'TikTok saves', logging: false });
  api.on({
    previewWorkflow: () => ({
      json: { total: 0, scanned: 0, matched: 0, complete: true, filters: 1, assetIds: [], ...preview },
    }),
    runWorkflow: () => ({ status: 204 }),
  });
  const onClose = vi.fn();
  await render(WorkflowRunModal, { workflow, onClose, ...props });
  await settle();
  expect(api.previewWorkflow).toHaveBeenCalledWith({ params: { id: workflow.id, limit: 12 } });
  return { workflow, onClose };
};

test('shows what matches and runs the workflow on it', async ({ api, settle }) => {
  const { workflow, onClose } = await setup(
    { api, settle },
    { total: 40, scanned: 40, matched: 2, assetIds: ['match-1', 'match-2'] },
  );

  await expect.element(summary()).toHaveTextContent('workflow_run_matches');
  expect(
    page
      .getByRole('link')
      .elements()
      .map((link) => link.getAttribute('href')),
  ).toEqual(['/photos/match-1', '/photos/match-2']);
  // the hint follows the description in the same line
  await expect.element(page.getByText(/workflow_run_logging_hint/)).toBeVisible();

  await submit('workflow_run_submit').click();
  await settle();

  expect(api.runWorkflow).toHaveBeenCalledWith({ params: { id: workflow.id } });
  expect(onClose).toHaveBeenCalledWith(true);
});

test('says when only the newest items were checked', async ({ api, settle }) => {
  await setup({ api, settle }, { total: 5000, scanned: 1200, matched: 3, complete: false, assetIds: ['a', 'b', 'c'] });

  await expect.element(summary()).toHaveTextContent('workflow_run_matches_partial');
  await expect.element(submit('workflow_run_submit_all')).toBeEnabled();
});

test('cannot run when nothing matches', async ({ api, settle }) => {
  const { onClose } = await setup({ api, settle }, { total: 40, scanned: 40, matched: 0 });

  await expect.element(summary()).toHaveTextContent('workflow_run_none');
  await expect.element(submit('workflow_run_submit')).toBeDisabled();
  expect(onClose).not.toHaveBeenCalled();
});

test('warns that unsaved changes are not part of the run', async ({ api, settle }) => {
  await setup(
    { api, settle },
    { total: 2, scanned: 2, matched: 2, filters: 0, assetIds: ['a', 'b'] },
    { hasChanges: true },
  );

  await expect.element(page.getByText('workflow_run_unsaved')).toBeVisible();
  await expect.element(summary()).toHaveTextContent('workflow_run_no_filters');
});
