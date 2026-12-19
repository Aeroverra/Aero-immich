import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
import { test } from '#test/unit/fixtures.ts';

describe('PrivateModeManager', () => {
  const onPrivateModeChange = vi.fn();
  let unsubscribe: () => void;

  beforeEach(() => {
    onPrivateModeChange.mockClear();
    privateModeManager.reset();
    unsubscribe = eventManager.on({ PrivateModeChange: onPrivateModeChange });
  });

  afterEach(() => {
    unsubscribe();
    privateModeManager.reset();
  });

  describe('load', () => {
    test('does nothing when not authenticated', async ({ api }) => {
      await privateModeManager.load();

      expect(api.getAuthStatus).not.toHaveBeenCalled();
      expect(privateModeManager.enabled).toBe(false);
    });

    test('reads the session status', async ({ data }) => {
      data.setAuthStatus({ privateMode: true, privateModeExpiresAt: '2030-01-01T00:00:00.000Z', pinCode: true });
      await authManager.load();

      await privateModeManager.load();

      expect(privateModeManager.enabled).toBe(true);
      expect(privateModeManager.expiresAt).toBe('2030-01-01T00:00:00.000Z');
      expect(privateModeManager.hasPinCode).toBe(true);
    });

    test('does not emit on the very first load, even when the mode is already on', async ({ data }) => {
      data.setAuthStatus({ privateMode: true });
      await authManager.load();

      await privateModeManager.load();

      expect(privateModeManager.enabled).toBe(true);
      expect(onPrivateModeChange).not.toHaveBeenCalled();
    });

    test('emits PrivateModeChange when the state flips', async ({ data }) => {
      await authManager.load();
      await privateModeManager.load();

      data.setAuthStatus({ privateMode: true });
      await privateModeManager.load();

      expect(onPrivateModeChange).toHaveBeenCalledExactlyOnceWith(true);
    });

    test('does not emit when the state is unchanged', async () => {
      await authManager.load();

      await privateModeManager.load();
      await privateModeManager.load();

      expect(onPrivateModeChange).not.toHaveBeenCalled();
      expect(privateModeManager.hasPinCode).toBe(false);
    });
  });

  describe('enable', () => {
    test('sends the pin code and reloads the status', async ({ api }) => {
      await authManager.load();

      await privateModeManager.enable('123456');

      expect(api.enablePrivateMode).toHaveBeenCalledWith({ body: { pinCode: '123456' } });
      expect(privateModeManager.enabled).toBe(true);
      expect(onPrivateModeChange).toHaveBeenCalledExactlyOnceWith(true);
    });

    test('propagates a wrong pin code error without changing state', async ({ api }) => {
      await authManager.load();
      api.on({ enablePrivateMode: () => ({ status: 400, json: { message: 'Wrong PIN code', statusCode: 400 } }) });

      await expect(privateModeManager.enable('000000')).rejects.toThrow();

      expect(api.enablePrivateMode).toHaveBeenCalledWith({ body: { pinCode: '000000' } });
      expect(privateModeManager.enabled).toBe(false);
      expect(onPrivateModeChange).not.toHaveBeenCalled();
    });
  });

  describe('invalidate', () => {
    test('emits the current state, like a toggle', async ({ data }) => {
      data.setAuthStatus({ privateMode: true });
      await authManager.load();
      await privateModeManager.load();

      privateModeManager.invalidate();

      expect(onPrivateModeChange).toHaveBeenCalledExactlyOnceWith(true);
      expect(privateModeManager.enabled).toBe(true);
    });

    test('does nothing before the first status load', () => {
      privateModeManager.invalidate();

      expect(onPrivateModeChange).not.toHaveBeenCalled();
    });
  });

  describe('disable', () => {
    test('turns the mode off and emits the change', async ({ api, data }) => {
      data.setAuthStatus({ privateMode: true, privateModeExpiresAt: '2030-01-01T00:00:00.000Z' });
      await authManager.load();
      await privateModeManager.load();

      await privateModeManager.disable();

      expect(api.disablePrivateMode).toHaveBeenCalled();
      expect(privateModeManager.enabled).toBe(false);
      expect(privateModeManager.expiresAt).toBeUndefined();
      expect(onPrivateModeChange).toHaveBeenCalledExactlyOnceWith(false);
    });
  });

  describe('events', () => {
    test('refreshes the status when the session is locked', async ({ data }) => {
      await authManager.load();
      await privateModeManager.load();
      data.setAuthStatus({ privateMode: true });

      eventManager.emit('SessionLocked');

      await vi.waitFor(() => expect(privateModeManager.enabled).toBe(true));
    });

    test('resets on logout', async ({ data }) => {
      data.setAuthStatus({ privateMode: true, pinCode: true });
      await authManager.load();
      await privateModeManager.load();

      eventManager.emit('AuthLogout');

      expect(privateModeManager.enabled).toBe(false);
      expect(privateModeManager.hasPinCode).toBe(false);
    });
  });
});
