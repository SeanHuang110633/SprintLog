import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TrainingRepository } from '../../db/repository';
import { BACKUP_KIND_LABELS, type BackupService } from '../backup/service';
import { CloudApi } from './api';
import { CloudService } from './service';
import type { CloudConnectResult, CloudPendingSummary, CloudRestorePreview, RestoreChoice } from './service';

type Props = Readonly<{
  repository: TrainingRepository;
  backup: BackupService;
  api?: CloudApi;
  workspaceLocked?: boolean;
  refreshToken?: number;
  onRestored?: () => Promise<void>;
  onAccountChanged?: () => Promise<void>;
  embedded?: boolean;
}>;

export function CloudPanel({
  repository,
  backup,
  api: externalApi,
  workspaceLocked = false,
  refreshToken,
  onRestored,
  onAccountChanged,
  embedded = false,
}: Props) {
  const api = useMemo(() => externalApi ?? new CloudApi(), [externalApi]);
  const service = useMemo(() => new CloudService(repository, backup, api), [repository, backup, api]);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [userId, setUserId] = useState('');
  const [localOwnerUserId, setLocalOwnerUserId] = useState<string | null>(null);
  const [pendingBind, setPendingBind] = useState<CloudConnectResult | null>(null);
  const [pending, setPending] = useState<CloudPendingSummary | null>(null);
  const [preview, setPreview] = useState<CloudRestorePreview | null>(null);
  const [choices, setChoices] = useState<Record<string, RestoreChoice>>({});

  useEffect(() => {
    const refresh = () => setOnline(navigator.onLine);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => { window.removeEventListener('online', refresh); window.removeEventListener('offline', refresh); };
  }, []);

  // Load persisted local owner so offline users still see their bound account & pending counts.
  useEffect(() => {
    let active = true;
    void repository.getLocalOwnerUserId().then((owner) => {
      if (!active) return;
      setLocalOwnerUserId(owner);
      if (owner && !userId && !workspaceLocked) setUserId(owner);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [repository, refreshToken, userId, workspaceLocked]);

  const refreshPending = useCallback(async (uid: string) => {
    if (!uid) return;
    const summary = await service.getPendingSyncSummary(uid);
    setPending(summary);
  }, [service]);

  useEffect(() => {
    let active = true;
    if (!userId || workspaceLocked) return () => { active = false; };
    void service.getPendingSyncSummary(userId).then((summary) => {
      if (active) setPending(summary);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [service, refreshToken, message, userId, workspaceLocked]);

  async function applyConnectionState(conn: CloudConnectResult): Promise<boolean> {
    setUserId(conn.userId);
    setLocalOwnerUserId(conn.localOwnerUserId);
    if (conn.accountSwitched) {
      await onAccountChanged?.();
    }
    if (conn.status === 'needs_bind') {
      setPendingBind(conn);
      setMessage('');
      return false;
    }
    setPendingBind(null);
    if (conn.status === 'account_mismatch') {
      setMessage('');
      setError(`目前登入帳戶（${conn.userId}）與本機訓練資料擁有者（${conn.localOwnerUserId}）不一致，已切換動作資料庫視圖並阻止跨帳戶同步或還原。`);
      await refreshPending(conn.userId);
      return false;
    }
    await refreshPending(conn.userId);
    return true;
  }

  async function verify() {
    setBusy(true); setError('');
    try {
      const conn = await service.connect();
      const ready = await applyConnectionState(conn);
      if (ready) {
        setMessage(`已連接私人雲端資料庫（${conn.userId}）。`);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '雲端連接失敗');
    } finally { setBusy(false); }
  }

  async function confirmBind(migrateDefaultLocalData: boolean) {
    if (!pendingBind) return;
    setBusy(true); setError('');
    try {
      if (migrateDefaultLocalData) {
        const bound = await service.confirmBindLocalWorkspace(pendingBind.userId, { migrateDefaultLocalData: true });
        setPendingBind(null);
        setLocalOwnerUserId(bound.localOwnerUserId);
        setUserId(bound.userId);
        await onAccountChanged?.();
        await refreshPending(bound.userId);
        setMessage(`已將本機資料綁定至 ${bound.userId}，現在可手動同步到雲端。`);
      } else {
        await service.switchExerciseContextWithoutBinding(pendingBind.userId);
        setPendingBind(null);
        await onAccountChanged?.();
        await refreshPending(pendingBind.userId);
        setMessage(`已切換動作資料庫至 ${pendingBind.userId}；未綁定的舊本機資料保持原狀且不會自動上傳。`);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '綁定帳戶失敗');
    } finally { setBusy(false); }
  }

  async function sync() {
    setBusy(true); setError(''); setMessage('正在同步，請保持頁面開啟…');
    try {
      const conn = await service.connect();
      const ready = await applyConnectionState(conn);
      if (!ready) {
        setMessage('');
        return;
      }
      const result = await service.sync();
      setUserId(result.userId);
      await onAccountChanged?.();
      await refreshPending(result.userId);
      if (result.conflicts.length || result.errors.length) {
        setError([...result.conflicts.map((item) => `衝突 · ${item}`), ...result.errors].join('；'));
      }
      const pendingIssues = result.conflicts.length + result.errors.length;
      setMessage(
        `已確認寫入：${result.programs} 個課表、${result.records} 筆每日紀錄、${result.exercises} 個自訂動作、${result.mappings} 筆動作對應；${pendingIssues} 筆待處理。`,
      );
    } catch (reason) {
      setMessage('');
      setError(reason instanceof Error ? reason.message : '雲端同步失敗');
    } finally { setBusy(false); }
  }

  async function previewCloud() {
    setBusy(true); setError(''); setPreview(null);
    try {
      const conn = await service.connect();
      const ready = await applyConnectionState(conn);
      if (!ready) return;
      const result = await service.previewRestore();
      setUserId(result.snapshot.userId);
      setPreview(result);
      setChoices(Object.fromEntries(result.backup.items.map((item) => [
        item.key, item.status === 'new' && !item.contentConflict ? 'cloud' : 'skip',
      ])));
      setMessage('雲端預覽已載入；請逐筆確認。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '雲端還原預覽失敗');
    } finally { setBusy(false); }
  }

  async function apply() {
    if (!preview) return;
    setBusy(true); setError('');
    try {
      const result = await service.applyRestore(preview, new Map(Object.entries(choices)));
      setPreview(null);
      await onRestored?.();
      if (userId) await refreshPending(userId);
      setMessage(
        `已還原：${result.importedPrograms} 個課表、${result.importedRecords} 筆每日紀錄、${result.importedExercises} 個自訂動作、${result.importedMappings} 筆動作對應。${result.checkpointId ? '套用前已保存本機快照。' : ''}`,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '雲端還原失敗');
    } finally { setBusy(false); }
  }

  const pendingDetail = pending === null
    ? '連線後檢查'
    : pending.total === 0
      ? '0 項（已全部同步）'
      : `${pending.total} 項（課表 ${pending.programs} · 每日紀錄 ${pending.records} · 自訂動作 ${pending.exercises} · 動作對應 ${pending.mappings}）`;

  const content = <>
    {embedded ? <h3 id="cloud-heading">私人雲端同步</h3> : <h2 id="cloud-heading">私人雲端同步</h2>}
    <p className="card-copy">訓練先儲存在這台裝置。通過 Cloudflare Access 後，可手動同步到私人資料庫，並在其他裝置預覽還原。</p>
    <div className="button-row">
      <button type="button" onClick={() => { void sync(); }} disabled={busy || !online}>同步訓練紀錄</button>
      <button type="button" className="subtle-button" onClick={() => { void verify(); }} disabled={busy || !online}>檢查雲端連接</button>
      <button type="button" className="subtle-button" onClick={() => { void previewCloud(); }} disabled={busy || !online}>預覽雲端還原</button>
    </div>
    <div className="status-meta">
      {userId && <p className="muted">目前帳戶：{userId}{localOwnerUserId && localOwnerUserId !== userId ? `（本機資料擁有者：${localOwnerUserId}）` : ''}</p>}
      <p className="muted">本機待同步：{pendingDetail}。雲端衝突會停止覆寫。</p>
    </div>
    {pendingBind && (
      <div className="cycle-choice-box" role="region" aria-label="首次帳戶綁定確認">
        <h4>確認綁定本機既有資料</h4>
        <p className="muted">
          本機目前有未綁定帳戶的離線資料（課表 {pendingBind.unboundSummary?.programs ?? 0} · 每日紀錄 {pendingBind.unboundSummary?.records ?? 0} · 自訂動作 {pendingBind.unboundSummary?.exercises ?? 0} · 動作對應 {pendingBind.unboundSummary?.mappings ?? 0}）。
          為避免跨帳戶誤上傳，請確認是否將這些資料歸屬至目前登入帳戶 <strong>{pendingBind.userId}</strong>。
        </p>
        <div className="button-row">
          <button type="button" onClick={() => { void confirmBind(true); }} disabled={busy}>確認綁定至 {pendingBind.userId}</button>
          <button type="button" className="subtle-button" onClick={() => { void confirmBind(false); }} disabled={busy}>僅切換動作庫帳戶（不合併舊資料）</button>
        </div>
      </div>
    )}
    {!online && <p role="status" className="notice">目前離線。已綁定的本機紀錄與自訂動作仍可正常操作，連線後再同步。</p>}
    {preview && <div className="restore-preview">
      <h4>雲端還原預覽</h4>
      <p className="muted">採用雲端會覆蓋對應本機項目，套用前保留快照；保留本機會在下次同步寫入雲端。</p>
      {preview.backup.items.map((item) => <label className="restore-item" key={item.key}>
        <span>{BACKUP_KIND_LABELS[item.kind]}：{item.label}（{item.contentConflict ? '原定課表不同，需新 ID' : item.status === 'new' ? '本機沒有' : item.status === 'identical' ? '內容相同' : '內容不同'}）</span>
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
