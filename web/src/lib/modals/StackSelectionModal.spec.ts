import { test } from '#test/unit/fixtures.ts';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import StackSelectionModal from './StackSelectionModal.svelte';

const button = (name: string) => page.getByRole('button', { name, exact: true });

test('explains how many stacks the selection holds', async () => {
  await render(StackSelectionModal, { stackCount: 2, onClose: vi.fn() });

  await expect.element(page.getByText('stack_actions_prompt_title', { exact: true })).toBeVisible();
  await expect.element(page.getByText('stack_actions_prompt_description', { exact: true })).toBeVisible();
});

test('keeps the top items only', async () => {
  const onClose = vi.fn();
  await render(StackSelectionModal, { stackCount: 1, onClose });

  await button('stack_actions_mode_primary').click();

  expect(onClose).toHaveBeenCalledExactlyOnceWith({ includeStacked: false, remember: false });
});

test('includes the stacked items and remembers the choice', async () => {
  const onClose = vi.fn();
  await render(StackSelectionModal, { stackCount: 1, onClose });

  await page.getByLabelText('stack_actions_remember', { exact: true }).click();
  await button('stack_actions_mode_stack').click();

  expect(onClose).toHaveBeenCalledExactlyOnceWith({ includeStacked: true, remember: true });
});

test('cancels when closed', async () => {
  const onClose = vi.fn();
  await render(StackSelectionModal, { stackCount: 1, onClose });

  await button('close').click();

  expect(onClose).toHaveBeenCalledExactlyOnceWith();
});
