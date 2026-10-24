type PickerResult = { action?: string; docs?: { id?: string; mimeType?: string }[] };
type PickerBuilder = {
  addView: (view: unknown) => PickerBuilder;
  setOAuthToken: (token: string) => PickerBuilder;
  setDeveloperKey: (key: string) => PickerBuilder;
  setAppId: (id: string) => PickerBuilder;
  setCallback: (callback: (result: PickerResult) => void) => PickerBuilder;
  build: () => { setVisible: (visible: boolean) => void };
};
type PickerApi = { PickerBuilder: new () => PickerBuilder; DocsView: new (viewId: string) => { setMimeTypes: (mime: string) => unknown; setMode: (mode: string) => unknown }; DocsViewMode: { LIST: string }; ViewId: { SPREADSHEETS: string }; Action: { PICKED: string; CANCEL: string } };
type Gapi = { load: (name: string, callback: () => void) => void };
const globals = window as Window & { google?: { picker?: PickerApi }; gapi?: Gapi };

let pickerLoader: Promise<void> | undefined;
export function loadGooglePicker(): Promise<void> {
  if (globals.google?.picker) return Promise.resolve();
  if (!pickerLoader) pickerLoader = new Promise((resolve, reject) => {
    const onGapi = () => {
      if (!globals.gapi) { pickerLoader = undefined; reject(new Error('Google Picker 無法載入')); return; }
      globals.gapi.load('picker', () => {
        if (globals.google?.picker) resolve();
        else { pickerLoader = undefined; reject(new Error('Google Picker 無法載入')); }
      });
    };
    if (globals.gapi) { onGapi(); return; }
    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.async = true;
    script.onload = onGapi;
    script.onerror = () => { pickerLoader = undefined; reject(new Error('Google Picker 無法載入，請檢查網路')); };
    document.head.append(script);
  });
  return pickerLoader;
}

export function pickSpreadsheet(token: string, apiKey: string, appId: string, picker: PickerApi = globals.google!.picker!): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const view = new picker.DocsView(picker.ViewId.SPREADSHEETS);
    view.setMimeTypes('application/vnd.google-apps.spreadsheet');
    view.setMode(picker.DocsViewMode.LIST);
    new picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(token)
      .setDeveloperKey(apiKey)
      .setAppId(appId)
      .setCallback((result) => {
        if (result.action === picker.Action.CANCEL) { resolve(null); return; }
        if (result.action !== picker.Action.PICKED) return;
        const file = result.docs?.[0];
        if (!file?.id || file.mimeType !== 'application/vnd.google-apps.spreadsheet') {
          reject(new Error('請選擇 Google 試算表'));
          return;
        }
        resolve(file.id);
      })
      .build().setVisible(true);
  });
}
