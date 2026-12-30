import { useEffect, useState } from 'react';
import type { ChangeEvent } from 'react';
import { BACKUP_KIND_LABELS, type BackupPreview, type BackupService } from './service';

type Props = Readonly<{ service: BackupService; onImported: () => Promise<void>; beforeImport?: () => boolean; embedded?: boolean }>;

function downloadJson(name: string, json: string) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function BackupPanel({ service, onImported, beforeImport, embedded = false }: Props) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [errors, setErrors] = useState<readonly string[]>([]);
  const [message, setMessage] = useState('');
  const [checkpoints, setCheckpoints] = useState<readonly { backupId: string; createdAt: string }[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void service.listCheckpoints().then(
      (items) => { if (active) setCheckpoints(items); },
      (reason: unknown) => { if (active) setErrors([reason instanceof Error ? reason.message : '無法讀取本機快照']); },
    );
    return () => { active = false; };
  }, [service]);

  async function exportBackup() {
    setBusy(true);
    try {
      downloadJson(`sprintlog-backup-${new Date().toISOString().slice(0, 10)}.json`, await service.exportJson());
      setErrors([]);
      setMessage('備份檔已準備下載。請妥善保存。');
    } catch (reason) {
      setErrors([reason instanceof Error ? reason.message : '匯出備份失敗']);
    } finally { setBusy(false); }
  }

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      setText(await file.text());
      setPreview(null);
      setErrors([]);
    } catch { setErrors(['無法讀取備份檔案']); }
  }

  async function validate() {
    setBusy(true);
    try {
      const result = await service.previewImport(text);
      if ('errors' in result) {
        setPreview(null);
        setErrors(result.errors.map((error) => `${error.path}：${error.reason}`));
        return;
      }
      setPreview(result);
      setSelected(result.items.filter((item) => item.status === 'new').map((item) => item.key));
      setErrors([]);
      setMessage('');
    } catch (reason) {
      setErrors([reason instanceof Error ? reason.message : '無法預覽備份']);
    } finally { setBusy(false); }
  }

  async function apply() {
    if (!preview || busy) return;
    if (beforeImport && !beforeImport()) return;
    const overwritingUnsynced = preview.items.some((item) => selected.includes(item.key) && item.localUnsynced);
    if (overwritingUnsynced && !window.confirm('選取項目包含本機尚未同步的修改，確定以備份內容覆蓋？')) return;
    setBusy(true);
    try {
      const result = await service.applyImport(preview, selected);
      setCheckpoints(await service.listCheckpoints());
      await onImported();
      setPreview(null);
      setErrors([]);
      const parts = [
        `${result.importedPrograms} 個課表`,
        `${result.importedRecords} 筆每日紀錄`,
      ];
      if (result.importedExercises > 0) parts.push(`${result.importedExercises} 個自訂動作`);
      if (result.importedMappings > 0) parts.push(`${result.importedMappings} 筆動作對應`);
      setMessage(`已匯入 ${parts.join('、')}；套用前的本機快照已保存。`);
    } catch (reason) {
      setErrors([reason instanceof Error ? reason.message : '匯入失敗，請重試']);
      try { setCheckpoints(await service.listCheckpoints()); } catch { /* Keep the import error visible. */ }
    } finally { setBusy(false); }
  }

  async function downloadCheckpoint(backupId: string) {
    try {
      const json = await service.getCheckpoint(backupId);
      if (!json) throw new Error('找不到本機快照');
      downloadJson(`sprintlog-before-import-${backupId}.json`, json);
    } catch (reason) {
      setErrors([reason instanceof Error ? reason.message : '下載快照失敗']);
    }
  }

  const content = <>
    {embedded ? <h3 id="backup-heading">本機備份</h3> : <h2 id="backup-heading">本機備份</h2>}
    <p className="card-copy">匯出週期與每日紀錄的 JSON。匯入前會逐筆預覽；套用前另存一份目前本機資料快照。</p>
    <div className="button-row">
      <button type="button" className={embedded ? 'subtle-button' : undefined} onClick={exportBackup} disabled={busy}>下載目前備份</button>
    </div>
    <details className="import-details">
      <summary>匯入備份</summary>
      <div className="form-grid">
        <label>選擇備份 JSON 檔案<input type="file" accept=".json,application/json" onChange={readFile} /></label>
        <label>或貼上備份 JSON<textarea rows={6} value={text} onChange={(event) => { setText(event.target.value); setPreview(null); }} /></label>
        <button type="button" onClick={validate} disabled={busy}>驗證並比較備份</button>
      </div>
      {preview && <div className="preview" aria-label="備份差異預覽">
        <h3>備份項目</h3>
        <p>新項目預設勾選；有差異的項目需由你逐筆選擇。相同項目會跳過。</p>
        {preview.hasUnsyncedConflicts && (
          <p className="notice">⚠ 部分有差異的項目在本機尚有未同步修改，覆蓋前請務必確認。</p>
        )}
        {preview.items.map((item) => <label className="backup-item" key={item.key}>
          <input type="checkbox" checked={selected.includes(item.key)}
            disabled={item.kind === 'program' && item.status === 'identical'}
            onChange={(event) => setSelected((current) => event.target.checked
              ? [...current, item.key] : current.filter((key) => key !== item.key))} />
          <span>{BACKUP_KIND_LABELS[item.kind]}：{item.label}（{item.status === 'new' ? '新增' : item.status === 'conflict' ? (item.localUnsynced ? '有差異 · 本機未同步' : '有差異') : '相同'}）</span>
        </label>)}
        <button type="button" onClick={apply} disabled={busy || selected.length === 0}>套用選取項目</button>
      </div>}
    </details>
    {errors.length > 0 && <div role="alert" className="error-box">{errors.map((error) => <p key={error}>{error}</p>)}</div>}
    {message && <p role="status" className="success-box">{message}</p>}
    {checkpoints.length > 0 && <details className="import-details">
      <summary>匯入前快照（{checkpoints.length}）</summary>
      {checkpoints.map((item) => <div className="checkpoint-item" key={item.backupId}>
        <span>{new Date(item.createdAt).toLocaleString('zh-TW')}</span>
        <button type="button" className="subtle-button" onClick={() => { void downloadCheckpoint(item.backupId); }}>下載匯入前快照</button>
      </div>)}
    </details>}
  </>;

  if (embedded) return <div className="data-sync-section" aria-labelledby="backup-heading">{content}</div>;
  return <section className="panel" aria-labelledby="backup-heading">{content}</section>;
}
