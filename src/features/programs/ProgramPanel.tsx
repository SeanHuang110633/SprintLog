import { useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import type { StoredProgram } from '../../db/schema';
import { MUSCLE_GROUPS } from '../../domain/types';
import type { ProgramPreview } from './service';
import { ProgramService } from './service';

const MUSCLE_LABELS: Record<(typeof MUSCLE_GROUPS)[number], string> = {
  chest: '胸', back: '背', biceps: '二頭', triceps: '三頭',
  quads: '股四頭', hamstrings: '腿後', shoulders: '肩', core: '核心',
};

const EXAMPLE_PROGRAM = JSON.stringify({
  schemaVersion: 1,
  programId: 'my-program-2026-10',
  name: '四週重訓',
  goal: '穩定增加訓練量',
  startDate: '2026-10-05',
  endDate: '2026-11-01',
  sessions: [{
    sessionId: 'week1-lower', date: '2026-10-05', title: '下肢 A',
    exercises: [{
      exerciseId: 'squat-1', exerciseKey: 'barbell_squat', name: '深蹲',
      primaryMuscle: 'quads', plannedGroups: [{ sets: 4, reps: 8, weightKg: 80 }],
    }],
  }],
}, null, 2);

type Props = Readonly<{
  service: ProgramService;
  programs: readonly StoredProgram[];
  activeProgramId: string | null;
  onChange: () => Promise<void>;
  beforeProgramChange?: () => boolean;
}>;

export function ProgramPanel({ service, programs, activeProgramId, onChange, beforeProgramChange }: Props) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<ProgramPreview | null>(null);
  const [errors, setErrors] = useState<readonly string[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const active = programs.find((entry) => entry.programId === activeProgramId);

  function validate(event: FormEvent) {
    event.preventDefault();
    const result = service.previewJson(text);
    setMessage('');
    if (!result.success) {
      setPreview(null);
      setErrors(result.errors.map((error) => `${error.path}：${error.reason}`));
      return;
    }
    setPreview(result.preview ?? null);
    setErrors([]);
  }

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      setText(await file.text());
      setPreview(null);
      setErrors([]);
    } catch {
      setErrors(['無法讀取 JSON 檔案']);
    }
  }

  async function confirmImport() {
    if (!preview || busy) return;
    setBusy(true);
    try {
      const result = await service.confirmImport(preview);
      if (result === 'conflict') {
        setErrors(['此 programId 已有不同課表；請在 JSON 中使用新的 programId，重新驗證後匯入。']);
        return;
      }
      await onChange();
      setMessage(result === 'duplicate' ? '相同課表已存在，沒有重複匯入。' : '課表已匯入並保存在本機。');
      setPreview(null);
    } catch (reason) {
      setErrors([reason instanceof Error ? reason.message : '匯入失敗，請重試']);
    } finally {
      setBusy(false);
    }
  }

  async function chooseProgram(event: ChangeEvent<HTMLSelectElement>) {
    if (beforeProgramChange && !beforeProgramChange()) {
      event.target.value = activeProgramId ?? '';
      return;
    }
    setBusy(true);
    try {
      await service.setActiveProgramId(event.target.value);
      await onChange();
      setErrors([]);
    } catch (reason) {
      setErrors([reason instanceof Error ? reason.message : '切換週期失敗']);
    } finally {
      setBusy(false);
    }
  }

  async function updateMetadata(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!active) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    try {
      await service.updateMetadata(active.programId, {
        name: String(data.get('name') ?? ''), goal: String(data.get('goal') ?? ''),
      });
      await onChange();
      setErrors([]);
      setMessage('週期名稱與目標已保存，待同步。');
    } catch (reason) {
      setErrors([reason instanceof Error ? reason.message : '保存失敗']);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="program-heading">
      <h2 id="program-heading">訓練週期</h2>
      {programs.length > 0 && <>
        <label htmlFor="program-select">目前週期</label>
        <select id="program-select" value={activeProgramId ?? ''} onChange={chooseProgram} disabled={busy}>
          {programs.map((entry) => <option key={entry.programId} value={entry.programId}>{entry.program.name}</option>)}
        </select>
      </>}
      {active && <div className="program-current">
        <p>{active.program.startDate} ～ {active.program.endDate}</p>
        {active.metadataSyncStatus === 'dirty' && <p className="muted">名稱／目標尚未同步</p>}
        <form onSubmit={updateMetadata} key={active.programId} className="form-grid">
          <label>週期名稱<input name="name" required defaultValue={active.program.name} /></label>
          <label>訓練目標<input name="goal" defaultValue={active.program.goal} /></label>
          <button type="submit" disabled={busy}>保存名稱與目標</button>
        </form>
      </div>}
      <details className="import-details" open={programs.length === 0}>
        <summary>匯入 JSON 課表</summary>
        <form onSubmit={validate} className="form-grid">
          <label>選擇 JSON 檔案<input type="file" accept=".json,application/json" onChange={readFile} /></label>
          <label>或貼上 JSON 內容<textarea rows={7} value={text} onChange={(event) => { setText(event.target.value); setPreview(null); }} /></label>
          <button type="submit">驗證並預覽</button>
        </form>
        <details><summary>查看格式範例</summary><pre className="example-json">{EXAMPLE_PROGRAM}</pre></details>
        {preview && <div className="preview" aria-label="課表預覽">
          <h3>{preview.program.name}</h3>
          <p>{preview.program.startDate} ～ {preview.program.endDate} · {preview.trainingDays} 個訓練日 · {preview.exerciseCount} 個動作</p>
          {preview.weeklyTargets.map((week) => <p key={week.startDate}>
            {week.startDate}：{MUSCLE_GROUPS.map((muscle) => `${MUSCLE_LABELS[muscle]} ${week.setsByMuscle[muscle]}`).join(' · ')}
          </p>)}
          <button type="button" onClick={confirmImport} disabled={busy}>確認匯入</button>
        </div>}
      </details>
      {errors.length > 0 && <div role="alert" className="error-box">{errors.map((error) => <p key={error}>{error}</p>)}</div>}
      {message && <p role="status" className="success-box">{message}</p>}
    </section>
  );
}
