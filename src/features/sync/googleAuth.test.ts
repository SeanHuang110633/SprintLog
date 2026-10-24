import { expect, it, vi } from 'vitest';
import { DRIVE_FILE_SCOPE, GoogleAuth } from './googleAuth';

it('requests only drive.file from a user click and keeps a short-lived token in memory', async () => {
  let callback: (response: { access_token?: string; expires_in?: number; scope?: string; error?: string }) => void = () => {};
  let time = 100_000;
  const requestAccessToken = vi.fn();
  const initTokenClient = vi.fn((options: { callback: typeof callback }) => {
    callback = options.callback;
    return { requestAccessToken };
  });
  const auth = new GoogleAuth('public-client-id', () => time);
  auth.initialize({ initTokenClient, hasGrantedAllScopes: (response, scope) => response.scope === scope });
  expect(initTokenClient).toHaveBeenCalledWith(expect.objectContaining({ client_id: 'public-client-id', scope: DRIVE_FILE_SCOPE }));
  expect(requestAccessToken).not.toHaveBeenCalled();
  const pending = auth.authorizeFromClick();
  expect(requestAccessToken).toHaveBeenCalledWith({ prompt: 'consent' });
  callback({ access_token: 'temporary-token', expires_in: 120, scope: DRIVE_FILE_SCOPE });
  await expect(pending).resolves.toBe('temporary-token');
  expect(auth.getToken()).toBe('temporary-token');
  time += 91_000;
  expect(auth.getToken()).toBeNull();
});

it('handles cancelled, denied and popup-closed authorization without a token', async () => {
  let callback: (response: { error?: string }) => void = () => {};
  let errorCallback: (error: { type: string }) => void = () => {};
  const auth = new GoogleAuth('public-client-id');
  auth.initialize({
    initTokenClient: (options) => {
      callback = options.callback;
      errorCallback = options.error_callback;
      return { requestAccessToken: () => undefined };
    },
    hasGrantedAllScopes: () => false,
  });
  const denied = auth.authorizeFromClick();
  callback({ error: 'access_denied' });
  await expect(denied).rejects.toThrow('已取消');
  const closed = auth.authorizeFromClick();
  errorCallback({ type: 'popup_closed' });
  await expect(closed).rejects.toThrow('已關閉');
  expect(auth.getToken()).toBeNull();
});
