import { useEffect, useMemo, useState } from 'react';
import type { TrainingRepository } from '../../db/repository';
import type { BackupService } from '../backup/service';
import { GoogleAuth, loadGoogleIdentity } from './googleAuth';
import { GoogleApiError, GoogleSheetsApi } from './googleApi';
import { loadGooglePicker, pickSpreadsheet } from './googlePicker';
import { SyncService } from './syncService';
import { RestoreService } from './restoreService';
import type { RestoreChoice, RestorePreview } from './restoreService';

type Props = Readonly<{ repository: TrainingRepository; backup: BackupService; refreshToken?: number; onRestored?: () => Promise<void>; migrationOnly?: boolean }>;
const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() ?? '';
const apiKey = import.meta.env.VITE_GOOGLE_API_KEY?.trim() ?? '';
const appId = import.meta.env.VITE_GOOGLE_APP_ID?.trim() ?? '';
const configured = Boolean(clientId && clientId !== 'YOUR_GOOGLE_OAUTH_CLIENT_ID');

export function GoogleConnectionPanel({ repository, backup, refreshToken, onRestored, migrationOnly = false }: Props) {
  const auth = useMemo(() => new GoogleAuth(clientId), []);
  const api = useMemo(() => new GoogleSheetsApi(), []);
  const sync = useMemo(() => new SyncService(repository), [repository]);
  const restore = useMemo(() => new RestoreService(repository, backup), [repository, backup]);
  const [ready, setReady] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [spreadsheetId, setSpreadsheetId] = useState<string | null>(null);
  const [connectionLoaded, setConnectionLoaded] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pendingCount, setPendingCount] = useState(0);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [restoreChoices, setRestoreChoices] = useState<Record<string, RestoreChoice>>({});

  useEffect(() => {
    const refreshOnline = () => setOnline(navigator.onLine);
    window.addEventListener('online', refreshOnline);
    window.addEventListener('offline', refreshOnline);
    return () => { window.removeEventListener('online', refreshOnline); window.removeEventListener('offline', refreshOnline); };
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([repository.listPrograms(), repository.listAllDailyRecords()]).then(([programs, records]) => {
      if (active) setPendingCount(programs.filter((item) => item.metadataSyncStatus !== 'synced').length
        + records.filter((item) => item.syncStatus !== 'synced').length);
    });
    return () => { active = false; };
  }, [repository, refreshToken, message]);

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
      setRestorePreview(null);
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
      setRestorePreview(null);
      setTitle(result.properties?.title ?? null);
      setMessage('已連接選取的試算表。尚未同步訓練資料。');
    } catch (reason) { handleError(reason); }
    finally { setBusy(false); }
  }

  async function syncNow() {
    if (!spreadsheetId || busy) return;
    const token = auth.getToken();
    if (!token) { setAuthorized(false); setError('授權已逾期，請重新連線'); return; }
    setBusy(true); setError(''); setMessage('正在同步，請保持此頁開啟…');
    try {
      const result = await sync.sync(spreadsheetId, token);
      if (result.errors.length || result.conflicts.length) {
        setError([...result.conflicts.map((item) => `衝突：${item}`), ...result.errors].join('；'));
      }
      setMessage(`已確認 ${result.programs} 個週期、${result.records} 筆每日紀錄寫入 Google；${result.conflicts.length + result.errors.length} 筆待處理。`);
    } catch (reason) { handleError(reason); setMessage(''); }
    finally { setBusy(false); }
  }

  async function previewCloud() {
    if (!spreadsheetId || busy) return;
    const token = auth.getToken();
    if (!token) { setAuthorized(false); setError('授權已逾期，請重新連線'); return; }
    setBusy(true); setError(''); setRestorePreview(null);
    try {
      const preview = await restore.preview(spreadsheetId, token);
      setRestorePreview(preview);
      setRestoreChoices(Object.fromEntries(preview.backup.items.map((item) => [item.key, item.status === 'new' ? 'cloud' : 'skip'])));
      setMessage('雲端預覽已載入；請逐筆確認要採用雲端或保留本機。');
    } catch (reason) { handleError(reason); }
    finally { setBusy(false); }
  }

  async function applyCloud() {
    if (!spreadsheetId || !restorePreview || busy) return;
    const token = auth.getToken();
    if (!token) { setAuthorized(false); setError('授權已逾期，請重新連線'); return; }
    setBusy(true); setError('');
    try {
      const result = await restore.apply(spreadsheetId, token, restorePreview, new Map(Object.entries(restoreChoices)));
      setRestorePreview(null);
      await onRestored?.();
      setMessage(`雲端還原完成：${result.importedPrograms} 個週期、${result.importedRecords} 筆紀錄。${result.checkpointId ? '已保留套用前的本機資料快照。' : ''}`);
    } catch (reason) { handleError(reason); }
    finally { setBusy(false); }
  }

  return <section className="panel" aria-labelledby="google-heading">
    <h2 id="google-heading">{migrationOnly ? '舊 Google 資料遷移' : 'Google 試算表連接'}</h2>
    <p className="card-copy">{migrationOnly ? '若舊試算表有這台裝置缺少的紀錄，可在此預覽並還原到本機，之後再同步到 Cloudflare。請先下載本機 JSON 備份。此工具不會再寫入 Google。' : '本機紀錄可先獨立使用。連接後仍需手動同步；Google 授權僅保留於此頁記憶體。'}</p>
    {!configured && <p className="notice">尚未設定公開 OAuth Client ID。請依 Story 09 文件設定 Google Cloud 專案與本機環境變數。</p>}
    {configured && <>
      <div className="button-row">
        <button type="button" onClick={authorize} disabled={!ready || busy}>{ready ? authorized ? '重新授權 Google' : '授權 Google' : '正在載入 Google 授權…'}</button>
        {!migrationOnly && connectionLoaded && !spreadsheetId && <button type="button" onClick={() => { void create(); }} disabled={!authorized || busy}>建立私人試算表</button>}
        {spreadsheetId && <button type="button" onClick={() => { void verify(); }} disabled={!authorized || busy}>檢查已連接檔案</button>}
        {!migrationOnly && spreadsheetId && <button type="button" onClick={() => { void syncNow(); }} disabled={!authorized || busy || !online}>同步訓練紀錄</button>}
        {spreadsheetId && <button type="button" onClick={() => { void previewCloud(); }} disabled={!authorized || busy || !online}>預覽雲端還原</button>}
        {apiKey && appId && <button className="subtle-button" type="button" onClick={() => { void pickExisting(); }} disabled={!connectionLoaded || !authorized || busy}>透過 Google Picker 選取既有試算表</button>}
      </div>
      {spreadsheetId && <p className="muted">已儲存試算表連接{title ? `：${title}` : ''}。重新授權後可檢查存取權。</p>}
      {!migrationOnly && spreadsheetId && <p className="muted">待同步：{pendingCount} 項。同步是手動操作；雲端衝突會停止覆寫。</p>}
      {!online && <p role="status" className="notice">目前離線。本機紀錄仍可編輯，連線後再同步。</p>}
      {restorePreview && <div className="restore-preview">
        <h3>雲端還原預覽</h3>
        <p className="muted">選擇採用雲端會覆蓋對應本機項目，套用前會建立本機快照。選擇保留本機後，下次同步會將本機版本寫入雲端。</p>
        {restorePreview.backup.items.map((item) => <label className="restore-item" key={item.key}>
          <span>{item.kind === 'program' ? '週期' : '日期'}：{item.label}（{item.contentConflict ? '課表結構不同，需另用新 ID' : item.status === 'new' ? '本機沒有' : item.status === 'identical' ? '內容相同' : '內容不同'}）</span>
          <select aria-label={`${item.label} 的還原選擇`} value={restoreChoices[item.key] ?? 'skip'}
            disabled={item.contentConflict} onChange={(event) => setRestoreChoices((current) => ({ ...current, [item.key]: event.target.value as RestoreChoice }))}>
            <option value="skip">暫不處理</option>
            {!item.contentConflict && <option value="cloud">採用雲端</option>}
            {item.status !== 'new' && !item.contentConflict && <option value="local">保留本機</option>}
          </select>
        </label>)}
        <div className="button-row"><button type="button" onClick={() => { void applyCloud(); }} disabled={busy}>套用選擇</button>
          <button type="button" className="subtle-button" onClick={() => setRestorePreview(null)} disabled={busy}>取消</button></div>
      </div>}
      {(!apiKey || !appId) && <p className="muted">如需連接既有試算表，還需設定 Picker API key 與 Cloud project number。</p>}
    </>}
    {error && <p role="alert" className="error-box">{error}</p>}
    {message && <p role="status" className="success-box">{message}</p>}
  </section>;
}
