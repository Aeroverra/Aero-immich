import { test } from '#test/unit/fixtures.ts';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import PrivateModePinModal from './PrivateModePinModal.svelte';

const enterDescription = () => page.getByText('private_mode_enable_description', { exact: true });
const createDescription = () => page.getByText('private_mode_create_pin_code_description', { exact: true });
const newPinCodeLabel = () => page.getByText('new_pin_code', { exact: true });

test('shows the enter form when the user has a pin code', async ({ data, api }) => {
  data.setAuthStatus({ pinCode: true });

  await render(PrivateModePinModal, { onClose: vi.fn() });

  await expect.element(enterDescription()).toBeVisible();
  await expect.element(newPinCodeLabel()).not.toBeInTheDocument();
  expect(api.getAuthStatus.calls).toHaveLength(1);
});

test('focuses the pin field so the code can be typed right away', async ({ data }) => {
  data.setAuthStatus({ pinCode: true });

  await render(PrivateModePinModal, { onClose: vi.fn() });

  await expect.element(enterDescription()).toBeVisible();
  await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'));
});

test('shows the create form only when the server says there is no pin code', async ({ data }) => {
  data.setAuthStatus({ pinCode: false });

  await render(PrivateModePinModal, { onClose: vi.fn() });

  await expect.element(createDescription()).toBeVisible();
  await expect.element(newPinCodeLabel()).toBeVisible();
  await expect.element(enterDescription()).not.toBeInTheDocument();
});

test('shows neither form while the status is still loading', async ({ api }) => {
  api.on({ getAuthStatus: () => new Promise(() => {}) });

  await render(PrivateModePinModal, { onClose: vi.fn() });

  await expect.element(page.getByRole('dialog')).toBeVisible();
  await expect.element(newPinCodeLabel()).not.toBeInTheDocument();
  await expect.element(enterDescription()).not.toBeInTheDocument();
});

test('closes when the status cannot be loaded', async ({ api, logger }) => {
  const onClose = vi.fn();
  api.on({ getAuthStatus: () => ({ status: 500, json: { message: 'Server error', statusCode: 500 } }) });

  await render(PrivateModePinModal, { onClose });

  await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith());
  await expect.element(newPinCodeLabel()).not.toBeInTheDocument();
  expect(logger.error).toHaveBeenCalledWith(/\[handleError\].*500/);
});
