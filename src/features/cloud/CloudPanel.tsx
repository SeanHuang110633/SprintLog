import { useEffect, useMemo, useState } from 'react';
import type { TrainingRepository } from '../../db/repository';
import type { BackupService } from '../backup/service';
import { CloudApi } from './api';
import { CloudService } from './service';
import type { CloudRestorePreview, RestoreChoice } from './service';
import { programFingerprint, recordFingerprint } from './protocol';

type Props = Readonly<{
  repository: TrainingRepository;
  backup: BackupService;
  refreshToken?: number;
  onRestored?: () => Promise<void>;
  embedded?: boolean;
}>;

export function CloudPanel({ repository, backup, refreshToken, onRestored, embedded = false }: Props) {
  const api = useMemo(() => new CloudApi(), []);
  const service = useMemo(() => new CloudService(repository, backup, api), [repository, backup, api]);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [userId, setUserId] = useState('');
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [preview, setPreview] = useState<CloudRestorePreview | null>(null);
  const [choices, setChoices] = useState<Record<string, RestoreChoice>>({});

  useEffect(() => {
    const refresh = () => setOnline(navigator.onLine);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => { window.removeEventListener('online', refresh); window.removeEventListener('offline', refresh); };
  }, []);

  useEffect(() => {
    let active = true;
    if (!userId) return () => { active = false; };
    void Promise.all([repository.listPrograms(), repository.listAllDailyRecords()]).then(async ([programs, records]) => {
      const versions = await Promise.all([
        ...programs.map(async (item) => (await repository.getCloudVersion(userId, 'program', item.programId))?.fingerprint !== programFingerprint(item.program)),
        ...records.map(async (item) => (await repository.getCloudVersion(userId, 'record', item.programId, item.date))?.fingerprint !== recordFingerprint(item)),
      ]);
      if (active) setPendingCount(versions.filter(Boolean).length);
    });
    return () => { active = false; };
  }, [repository, refreshToken, message, userId]);

  async function verify() {
    setBusy(true); setError('');
    try {
      const snapshot = await api.snapshot();
      setUserId(snapshot.userId);
      setMessage('已連接私人雲端資料庫。');
    } catch (reason) { setError(reason instanceof Error ? reason.message : '雲端連接失敗'); }
    finally { setBusy(false); }
  }

  async function sync() {
    setBusy(true); setError(''); setMessage('正在同步，請保持頁面開啟…');
    try {
      const result = await service.sync();
      setUserId(result.userId);
      if (result.conflicts.length || result.errors.length) {
        setError([...result.conflicts.map((item) => `衝突：${item}`), ...result.errors].join('；'));
      }
      setMessage(`已確認寫入 ${result.programs} 個週期、${result.records} 筆每日紀錄；${result.conflicts.length + result.errors.length} 筆待處理。`);
    } catch (reason) {
      setMessage('');
      setError(reason instanceof Error ? reason.message : '雲端同步失敗');
    } finally { setBusy(false); }
  }

  async function previewCloud() {
    setBusy(true); setError(''); setPreview(null);
    try {
      const result = await service.previewRestore();
      setUserId(result.snapshot.userId);
      setPreview(result);
      setChoices(Object.fromEntries(result.backup.items.map((item) => [
        item.key, item.status === 'new' && !item.contentConflict ? 'cloud' : 'skip',
      ])));
      setMessage('雲端預覽已載入；請逐筆確認。');
    } catch (reason) { setError(reason instanceof Error ? reason.message : '雲端還原預覽失敗'); }
    finally { setBusy(false); }
  }

  async function apply() {
    if (!preview) return;
    setBusy(true); setError('');
    try {
      const result = await service.applyRestore(preview, new Map(Object.entries(choices)));
      setPreview(null);
      await onRestored?.();
      setMessage(`已還原 ${result.importedPrograms} 個週期、${result.importedRecords} 筆紀錄。${result.checkpointId ? '套用前已保存本機快照。' : ''}`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '雲端還原失敗'); }
    finally { setBusy(false); }
  }

  const content = <>
    {embedded ? <h3 id="cloud-heading">私人雲端同步</h3> : <h2 id="cloud-heading">私人雲端同步</h2>}
    <p className="card-copy">訓練先儲存在這台裝置。通過 Cloudflare Access 後，可手動同步到私人資料庫，並在其他裝置預覽還原。</p>
    <div className="button-row">
      <button type="button" onClick={() => { void sync(); }} disabled={busy || !online}>同步訓練紀錄</button>
      <button type="button" className="subtle-button" onClick={() => { void verify(); }} disabled={busy || !online}>檢查雲端連接</button>
      <button type="button" className="subtle-button" onClick={() => { void previewCloud(); }} disabled={busy || !online}>預覽雲端還原</button>
    </div>
    <div className="status-meta">
      {userId && <p className="muted">已登入：{userId}</p>}
      <p className="muted">本機待同步：{pendingCount === null ? '連線後檢查' : `${pendingCount} 項`}。雲端衝突會停止覆寫。</p>
    </div>
    {!online && <p role="status" className="notice">目前離線。本機紀錄仍可編輯，連線後再同步。</p>}
    {preview && <div className="restore-preview">
      <h4>雲端還原預覽</h4>
      <p className="muted">採用雲端會覆蓋對應本機項目，套用前保留快照；保留本機會在下次同步寫入雲端。</p>
      {preview.backup.items.map((item) => <label className="restore-item" key={item.key}>
        <span>{item.kind === 'program' ? '週期' : '日期'}：{item.label}（{item.contentConflict ? '原定課表不同，需新 ID' : item.status === 'new' ? '本機沒有' : item.status === 'identical' ? '內容相同' : '內容不同'}）</span>
        <select aria-label={`${item.label} 的還原選擇`} value={choices[item.key] ?? 'skip'}
          disabled={item.contentConflict} onChange={(event) => setChoices((current) => ({ ...current, [item.key]: event.target.value as RestoreChoice }))}>
          <option value="skip">暫不處理</option>
          {!item.contentConflict && <option value="cloud">採用雲端</option>}
          {item.status !== 'new' && !item.contentConflict && <option value="local">保留本機</option>}
        </select>
      </label>)}
      <div className="button-row">
        <button type="button" onClick={() => { void apply(); }} disabled={busy}>套用選擇</button>
        <button type="button" className="subtle-button" onClick={() => setPreview(null)} disabled={busy}>取消</button>
      </div>
    </div>}
    {error && <p role="alert" className="error-box">{error}</p>}
    {message && <p role="status" className="success-box">{message}</p>}
  </>;

  if (embedded) return <div className="data-sync-section" aria-labelledby="cloud-heading">{content}</div>;
  return <section className="panel" aria-labelledby="cloud-heading">{content}</section>;
}
