import { useEffect, useMemo, useState } from 'react';
import type { TrainingRepository } from '../../db/repository';
import { GoogleAuth, loadGoogleIdentity } from './googleAuth';
import { GoogleApiError, GoogleSheetsApi } from './googleApi';
import { loadGooglePicker, pickSpreadsheet } from './googlePicker';

type Props = Readonly<{ repository: TrainingRepository }>;
const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() ?? '';
const apiKey = import.meta.env.VITE_GOOGLE_API_KEY?.trim() ?? '';
const appId = import.meta.env.VITE_GOOGLE_APP_ID?.trim() ?? '';
const configured = Boolean(clientId && clientId !== 'YOUR_GOOGLE_OAUTH_CLIENT_ID');

export function GoogleConnectionPanel({ repository }: Props) {
  const auth = useMemo(() => new GoogleAuth(clientId), []);
  const api = useMemo(() => new GoogleSheetsApi(), []);
  const [ready, setReady] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [spreadsheetId, setSpreadsheetId] = useState<string | null>(null);
  const [connectionLoaded, setConnectionLoaded] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    void repository.getSpreadsheetId().then((id) => {
      if (!active) return;
      setSpreadsheetId(id);
      setConnectionLoaded(true);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : '無法讀取試算表連接');
    });
    if (configured) void loadGoogleIdentity().then(() => {
      if (!active) return;
      auth.initialize();
      setReady(true);
    }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Google 授權載入失敗'); });
    return () => { active = false; };
  }, [repository, auth]);

  function handleError(reason: unknown) {
    if (reason instanceof GoogleApiError && reason.kind === 'unauthorized') {
      auth.clearToken();
      setAuthorized(false);
    }
    setError(reason instanceof Error ? reason.message : 'Google 連接失敗');
  }

  function authorize() {
    setBusy(true);
    setError('');
    // This call stays directly in the click handler; GIS opens its dialog here.
    void auth.authorizeFromClick().then(() => {
      setAuthorized(true);
      setMessage('已取得暫時授權。重新整理後需再次授權。');
    }).catch(handleError).finally(() => setBusy(false));
  }

  async function create() {
    if (!connectionLoaded || spreadsheetId || busy) return;
    const token = auth.getToken();
    if (!token) { setAuthorized(false); setError('授權已逾期，請重新連線'); return; }
    setBusy(true);
    setError('');
    try {
      const result = await api.createPrivateSpreadsheet(token);
      await repository.setSpreadsheetId(result.spreadsheetId);
      setSpreadsheetId(result.spreadsheetId);
      setTitle(result.properties?.title ?? '重練訓練紀錄');
      setMessage('私人試算表已建立並連接。尚未同步訓練資料。');
    } catch (reason) { handleError(reason); }
    finally { setBusy(false); }
  }

  async function verify() {
    if (!spreadsheetId || busy) return;
    const token = auth.getToken();
    if (!token) { setAuthorized(false); setError('授權已逾期，請重新連線'); return; }
    setBusy(true);
    setError('');
    try {
      const result = await api.getSpreadsheet(token, spreadsheetId);
      setTitle(result.properties?.title ?? null);
      setMessage('已確認可存取試算表。');
    } catch (reason) { handleError(reason); }
    finally { setBusy(false); }
  }

  async function pickExisting() {
    if (!connectionLoaded || busy || !apiKey || !appId) return;
    const token = auth.getToken();
    if (!token) { setAuthorized(false); setError('授權已逾期，請重新連線'); return; }
    if (spreadsheetId && !window.confirm('確定改連另一份試算表？本機資料不會刪除。')) return;
    setBusy(true);
    setError('');
    try {
      await loadGooglePicker();
      const id = await pickSpreadsheet(token, apiKey, appId);
      if (!id) { setMessage('已取消選取'); return; }
      const result = await api.getSpreadsheet(token, id);
      await repository.setSpreadsheetId(result.spreadsheetId);
      setSpreadsheetId(result.spreadsheetId);
      setTitle(result.properties?.title ?? null);
      setMessage('已連接選取的試算表。尚未同步訓練資料。');
    } catch (reason) { handleError(reason); }
    finally { setBusy(false); }
  }

  return <section className="panel" aria-labelledby="google-heading">
    <h2 id="google-heading">Google 試算表連接</h2>
    <p className="card-copy">本機紀錄可先獨立使用。連接後仍需手動同步；Google 授權僅保留於此頁記憶體。</p>
    {!configured && <p className="notice">尚未設定公開 OAuth Client ID。請依 Story 09 文件設定 Google Cloud 專案與本機環境變數。</p>}
    {configured && <>
      <div className="button-row">
        <button type="button" onClick={authorize} disabled={!ready || busy}>{ready ? authorized ? '重新授權 Google' : '授權 Google' : '正在載入 Google 授權…'}</button>
        {connectionLoaded && !spreadsheetId && <button type="button" onClick={() => { void create(); }} disabled={!authorized || busy}>建立私人試算表</button>}
        {spreadsheetId && <button type="button" onClick={() => { void verify(); }} disabled={!authorized || busy}>檢查已連接檔案</button>}
        {apiKey && appId && <button className="subtle-button" type="button" onClick={() => { void pickExisting(); }} disabled={!connectionLoaded || !authorized || busy}>透過 Google Picker 選取既有試算表</button>}
      </div>
      {spreadsheetId && <p className="muted">已儲存試算表連接{title ? `：${title}` : ''}。重新授權後可檢查存取權。</p>}
      {(!apiKey || !appId) && <p className="muted">如需連接既有試算表，還需設定 Picker API key 與 Cloud project number。</p>}
    </>}
    {error && <p role="alert" className="error-box">{error}</p>}
    {message && <p role="status" className="success-box">{message}</p>}
  </section>;
}
