import { expect, it } from 'vitest';
import { pickSpreadsheet } from './googlePicker';

it('accepts only a spreadsheet selected through Picker and treats cancel as no change', async () => {
  let callback: (result: { action?: string; docs?: { id?: string; mimeType?: string }[] }) => void = () => {};
  let mime = '';
  const picker = {
    DocsView: class { setMimeTypes(value: string) { mime = value; } setMode() { return this; } },
    DocsViewMode: { LIST: 'list' },
    ViewId: { SPREADSHEETS: 'spreadsheets' },
    Action: { PICKED: 'picked', CANCEL: 'cancel' },
    PickerBuilder: class {
      addView() { return this; }
      setOAuthToken() { return this; }
      setDeveloperKey() { return this; }
      setAppId() { return this; }
      setCallback(value: typeof callback) { callback = value; return this; }
      build() { return { setVisible: () => undefined }; }
    },
  };
  const selected = pickSpreadsheet('token', 'key', 'app', picker);
  expect(mime).toBe('application/vnd.google-apps.spreadsheet');
  callback({ action: 'picked', docs: [{ id: 'selected-id', mimeType: mime }] });
  await expect(selected).resolves.toBe('selected-id');
  const cancelled = pickSpreadsheet('token', 'key', 'app', picker);
  callback({ action: 'cancel' });
  await expect(cancelled).resolves.toBeNull();
  const wrongType = pickSpreadsheet('token', 'key', 'app', picker);
  callback({ action: 'picked', docs: [{ id: 'other', mimeType: 'text/plain' }] });
  await expect(wrongType).rejects.toThrow('請選擇 Google 試算表');
});
