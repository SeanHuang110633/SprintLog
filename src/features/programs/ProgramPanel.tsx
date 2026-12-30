import { useMemo, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { BUILTIN_STRENGTH_EXERCISES } from '../../data/builtinExercises';
import { groupProgramsByCycle } from '../../db/repository';
import type { CreateExerciseInput, CycleSummary } from '../../db/repository';
import type { StoredProgram } from '../../db/schema';
import type { ExerciseResolutionDecision, ExerciseResolutionItem } from '../../domain/exerciseResolution';
import { getCycleId, getTrainingType, isRunningProgram, MUSCLE_GROUPS, MUSCLE_LABELS } from '../../domain/types';
import type { ExerciseDefinition, MuscleGroup } from '../../domain/types';
import { ExercisePicker } from '../exercises/ExercisePicker';
import type { ProgramPreview } from './service';
import { ProgramService } from './service';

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
  cycles?: readonly CycleSummary[];
  activeProgramId: string | null;
  activeCycleId?: string | null;
  exerciseLibrary?: readonly ExerciseDefinition[];
  recentExerciseKeys?: readonly string[];
  onCreateCustomExercise?: (input: CreateExerciseInput) => Promise<ExerciseDefinition>;
  onChange: () => Promise<void>;
  beforeProgramChange?: () => boolean;
}>;

export function ProgramPanel({
  service,
  programs,
  cycles: externalCycles,
  activeProgramId,
  activeCycleId: externalCycleId,
  exerciseLibrary = BUILTIN_STRENGTH_EXERCISES,
  recentExerciseKeys = [],
  onCreateCustomExercise,
  onChange,
  beforeProgramChange,
}: Props) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<ProgramPreview | null>(null);
  const [cycleMode, setCycleMode] = useState<'join_existing' | 'create_new'>('create_new');
  const [targetCycleId, setTargetCycleId] = useState('');
  const [importSourceActuals, setImportSourceActuals] = useState(true);
  const [overwriteActualIds, setOverwriteActualIds] = useState<readonly string[]>([]);
  const [mainDistanceChoices, setMainDistanceChoices] = useState<Record<string, 'computed' | 'declared'>>({});
  const [exerciseDecisions, setExerciseDecisions] = useState<Record<string, ExerciseResolutionDecision>>({});
  const [pickerItem, setPickerItem] = useState<ExerciseResolutionItem | null>(null);
  const [errors, setErrors] = useState<readonly string[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const cycles = useMemo(() => externalCycles ?? groupProgramsByCycle(programs), [externalCycles, programs]);
  const activeCycle = useMemo(() => {
    if (externalCycleId) {
      const found = cycles.find((c) => c.cycleId === externalCycleId);
      if (found) return found;
    }
    if (activeProgramId) {
      const entry = programs.find((p) => p.programId === activeProgramId);
      if (entry) {
        const cid = getCycleId(entry.program);
        const found = cycles.find((c) => c.cycleId === cid);
        if (found) return found;
      }
    }
    return cycles[0] ?? null;
  }, [cycles, externalCycleId, activeProgramId, programs]);

  const active = useMemo(() => {
    if (!activeCycle) return undefined;
    return activeCycle.programs.find((p) => p.programId === activeProgramId) ?? activeCycle.programs[0];
  }, [activeCycle, activeProgramId]);

  function validate(event: FormEvent) {
    event.preventDefault();
    setMessage('');
    const syncResult = service.previewJson(text);
    const onlyMissingKeyErrors = !syncResult.success
      && syncResult.errors.length > 0
      && syncResult.errors.every((e) => e.path.endsWith('.exerciseKey'));

    if (!syncResult.success && !onlyMissingKeyErrors) {
      setPreview(null);
      setErrors(syncResult.errors.map((error) => `${error.path}：${error.reason}`));
      return;
    }
    if (syncResult.success) {
      const basePreview = syncResult.preview!;
      setPreview(basePreview);
      setErrors([]);
    }

    void service.previewImportJson(text).then((asyncResult) => {
      if (!asyncResult.success) {
        setPreview(null);
        setErrors(asyncResult.errors.map((error) => `${error.path}：${error.reason}`));
        return;
      }
      const nextPreview = asyncResult.preview;
      setPreview(nextPreview);
      setErrors([]);
      if (nextPreview.recommendedCycleId && nextPreview.cycleCandidates.some((c) => c.cycleId === nextPreview.recommendedCycleId)) {
        setCycleMode('join_existing');
        setTargetCycleId(nextPreview.recommendedCycleId);
      } else {
        setCycleMode('create_new');
        setTargetCycleId(nextPreview.cycleCandidates[0]?.cycleId ?? '');
      }
      setImportSourceActuals(true);
      setOverwriteActualIds([]);
      setExerciseDecisions({});
      setMainDistanceChoices(Object.fromEntries(
        nextPreview.distanceChecks.filter((c) => c.mismatch).map((c) => [c.sessionId, c.mainDistanceSource ?? 'computed']),
      ));
    }).catch((reason: unknown) => {
      setErrors([reason instanceof Error ? reason.message : '無法比對現有課表']);
    });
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
    if (preview.diff.status === 'conflict') {
      setErrors(preview.diff.conflicts.length > 0
        ? preview.diff.conflicts
        : ['此 programId 已有不同課表；請在 JSON 中使用新的 programId，重新驗證後匯入。']);
      return;
    }
    const pendingResolutionItems = preview.exerciseResolution?.items.filter((item) => item.status === 'needs_confirmation') ?? [];
    const unresolved = pendingResolutionItems.filter((item) => !exerciseDecisions[item.groupId]);
    if (unresolved.length > 0) {
      setErrors([`尚有 ${unresolved.length} 個待確認動作未處理：${unresolved.map((u) => u.sourceName || u.sourceKey).join('、')}`]);
      return;
    }
    setBusy(true);
    try {
      const result = await service.confirmStructuredImport(preview, {
        cycleMode: preview.cycleCandidates.length > 0 ? cycleMode : 'create_new',
        targetCycleId: cycleMode === 'join_existing' ? targetCycleId : undefined,
        importSourceActuals,
        allowPlanUpdate: preview.trainingType === 'running',
        resolveActualConflict: overwriteActualIds.length > 0 ? 'overwrite' : 'keep_existing',
        overwriteActualSessionIds: overwriteActualIds,
        mainDistanceChoices,
        exerciseDecisions: new Map(Object.entries(exerciseDecisions)),
      });
      if (result.status === 'conflict') {
        setErrors(['此 programId 已有不同課表；請在 JSON 中使用新的 programId，重新驗證後匯入。']);
        return;
      }
      await onChange();
      if (result.status === 'duplicate' && result.importedActuals === 0) {
        if (result.skippedActualConflicts.length > 0) {
          setMessage(`課表無變更，並依預設保留 ${result.skippedActualConflicts.length} 筆既有實跑紀錄（${result.skippedActualConflicts.join('、')}）。`);
        } else {
          setMessage('相同課表已存在，沒有重複匯入。');
        }
      } else {
        const parts = [result.status === 'updated' ? '課表已更新並保存在本機' : '課表已匯入並保存在本機'];
        if (result.retainedSessionIds.length > 0) parts.push(`已保留 ${result.retainedSessionIds.length} 筆既有課次`);
        if (result.importedActuals > 0) parts.push(`已匯入／更新 ${result.importedActuals} 筆附帶實跑紀錄`);
        if (result.skippedActualConflicts.length > 0) {
          parts.push(`已保留 ${result.skippedActualConflicts.length} 筆既有實跑紀錄（${result.skippedActualConflicts.join('、')}）`);
        }
        setMessage(`${parts.join('；')}。`);
      }
      setPreview(null);
    } catch (reason) {
      setErrors([reason instanceof Error ? reason.message : '匯入失敗，請重試']);
    } finally {
      setBusy(false);
    }
  }

  async function chooseCycle(event: ChangeEvent<HTMLSelectElement>) {
    if (beforeProgramChange && !beforeProgramChange()) {
      event.target.value = activeCycle?.cycleId ?? '';
      return;
    }
    setBusy(true);
    try {
      await service.setActiveCycleId(event.target.value);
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

  const runningFieldNotes = activeCycle?.programs
    .filter((entry) => isRunningProgram(entry.program))
    .flatMap((entry) => (isRunningProgram(entry.program) ? entry.program.fieldNotes ?? [] : [])) ?? [];

  const pendingResolutionItems = preview?.exerciseResolution?.items.filter((item) => item.status === 'needs_confirmation') ?? [];
  const unresolvedResolutionCount = pendingResolutionItems.filter((item) => !exerciseDecisions[item.groupId]).length;

  function setDecision(groupId: string, decision: ExerciseResolutionDecision) {
    setExerciseDecisions((curr) => ({ ...curr, [groupId]: decision }));
    setErrors([]);
  }

  function describeDecision(decision: ExerciseResolutionDecision | undefined): string {
    if (!decision) return '尚未確認';
    if (decision.action === 'create_new') {
      return `建立新動作「${decision.name ?? '新動作'}」`;
    }
    const target = exerciseLibrary.find((ex) => ex.exerciseKey === decision.targetExerciseKey);
    const label = target ? `${target.name}（${target.exerciseKey}）` : decision.targetExerciseKey;
    return `${decision.reactivate ? '重新啟用並沿用：' : '對應既有動作：'}${label}`;
  }

  return (
    <section className="panel" aria-labelledby="program-heading">
      <h2 id="program-heading">訓練週期</h2>
      {cycles.length > 0 && <>
        <label htmlFor="program-select">目前週期</label>
        <select id="program-select" value={activeCycle?.cycleId ?? ''} onChange={chooseCycle} disabled={busy}>
          {cycles.map((cycle) => {
            const types = Array.from(new Set(cycle.programs.map((p) => (
              getTrainingType(p.program) === 'running' ? '跑動' : '重訓'
            )))).join('＋');
            const suffix = cycle.programs.length > 1 ? `（${types}）` : '';
            return <option key={cycle.cycleId} value={cycle.cycleId}>{cycle.name}{suffix}</option>;
          })}
        </select>
      </>}
      {activeCycle && active && <div className="program-current">
        <p>{activeCycle.startDate} ～ {activeCycle.endDate}</p>
        {activeCycle.programs.length > 1 && (
          <ul className="cycle-sources" aria-label="週期包含來源計畫">
            {activeCycle.programs.map((entry) => (
              <li key={entry.programId}>
                <span className="pill-badge">{getTrainingType(entry.program) === 'running' ? '跑動' : '重訓'}</span>
                <span>{entry.program.name}（{entry.program.sessions.length} 課次）</span>
              </li>
            ))}
          </ul>
        )}
        {runningFieldNotes.length > 0 && (
          <details>
            <summary>跑動課表欄位說明（{runningFieldNotes.length}）</summary>
            <ul className="group-summary">
              {runningFieldNotes.map((note, idx) => <li key={idx}>{note}</li>)}
            </ul>
          </details>
        )}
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
          <button type="submit" disabled={busy}>驗證並預覽</button>
        </form>
        <details><summary>查看格式範例</summary><pre className="example-json">{EXAMPLE_PROGRAM}</pre></details>
        {preview && <div className="preview" aria-label="課表預覽">
          <h3>
            {preview.program.name}
            <span className="pill-badge">{preview.trainingType === 'running' ? '跑動課表' : '重訓課表'}</span>
          </h3>
          <p>
            {preview.program.startDate} ～ {preview.program.endDate} · {preview.trainingDays} 個訓練日 · {preview.exerciseCount} 個動作
            {preview.trainingType === 'running' ? ` · ${preview.sessionCount} 堂跑課` : ''}
            {preview.plannedMainDistance?.kind === 'fixed' ? ` · 預計主跑量 ${preview.plannedMainDistance.meters} m` : ''}
            {preview.plannedMainDistance?.kind === 'range'
              ? ` · 預計主跑量 ${preview.plannedMainDistance.minMeters}–${preview.plannedMainDistance.maxMeters} m` : ''}
            {preview.missingPlanDatesCount > 0 ? ` · ${preview.missingPlanDatesCount} 個未確認日期` : ''}
          </p>

          <p className="muted">
            變更摘要：新增 {preview.diff.addedSessions.length} · 更新 {preview.diff.updatedSessions.length} · 未變更 {preview.diff.unchangedSessions.length}
            {preview.diff.omittedExistingSessions.length > 0 ? ` · 保留既有課次 ${preview.diff.omittedExistingSessions.length}` : ''}
            {preview.diff.conflicts.length > 0 ? ` · 衝突 ${preview.diff.conflicts.length}` : ''}
            {preview.diff.warnings.length > 0 ? ` · 警告 ${preview.diff.warnings.length}` : ''}
          </p>

          {preview.diff.omittedExistingSessions.length > 0 && (
            <div className="cycle-choice-box">
              <h4>將保留的既有課次（{preview.diff.omittedExistingSessions.length} 筆）</h4>
              <ul className="group-summary">
                {preview.diff.omittedExistingSessions.map((label) => <li key={label}>{label}</li>)}
              </ul>
            </div>
          )}

          {preview.cycleCandidates.length > 0 && (
            <div className="cycle-choice-box">
              <h4>週期歸屬確認</h4>
              <label className="backup-item">
                <input
                  type="radio"
                  name="cycle-mode"
                  checked={cycleMode === 'join_existing'}
                  onChange={() => {
                    setCycleMode('join_existing');
                    if (!targetCycleId) setTargetCycleId(preview.recommendedCycleId ?? preview.cycleCandidates[0]?.cycleId ?? '');
                  }}
                />
                <span>加入既有週期{preview.recommendedCycleId ? '（日期一致，建議合併同週期）' : ''}</span>
              </label>
              {cycleMode === 'join_existing' && (
                <select
                  aria-label="選擇要加入的既有週期"
                  value={targetCycleId}
                  onChange={(event) => setTargetCycleId(event.target.value)}
                >
                  {preview.cycleCandidates.map((c) => (
                    <option key={c.cycleId} value={c.cycleId}>
                      {c.name}（{c.startDate} ～ {c.endDate}）{c.exactDateMatch ? ' [日期相符]' : c.dateCompatible ? '' : ' [日期不重疊]'}
                    </option>
                  ))}
                </select>
              )}
              <label className="backup-item">
                <input
                  type="radio"
                  name="cycle-mode"
                  checked={cycleMode === 'create_new'}
                  onChange={() => setCycleMode('create_new')}
                />
                <span>建立新週期（獨立顯示）</span>
              </label>
            </div>
          )}

          {preview.sourceActuals.length > 0 && (
            <div className="cycle-choice-box">
              <h4>附帶實跑紀錄（{preview.sourceActuals.length} 筆）</h4>
              <ul className="group-summary">
                {preview.sourceActuals.map((item) => (
                  <li key={item.sessionId}>
                    {item.date} {item.title}：{item.summary}
                    {item.unmappedReason ? `（⚠ ${item.unmappedReason}）` : ''}
                    {item.hasConflict ? '（與既有實跑不同）' : item.alreadyImported ? '（已匯入）' : ''}
                  </li>
                ))}
              </ul>
              <label className="backup-item">
                <input
                  type="checkbox"
                  checked={importSourceActuals}
                  onChange={(event) => setImportSourceActuals(event.target.checked)}
                />
                <span>確認一併匯入上述附帶實跑紀錄</span>
              </label>
              {preview.sourceActuals.some((item) => item.hasConflict) && importSourceActuals && (
                <div>
                  <p className="muted">以下衝突項目預設保留本機現有實跑；僅勾選欲以匯入檔案覆蓋的日期（套用前自動保存快照）：</p>
                  {preview.sourceActuals.filter((item) => item.hasConflict).map((item) => (
                    <label className="backup-item" key={`ow-${item.sessionId}`}>
                      <input
                        type="checkbox"
                        checked={overwriteActualIds.includes(item.sessionId)}
                        onChange={(event) => setOverwriteActualIds((curr) => (
                          event.target.checked
                            ? [...curr, item.sessionId]
                            : curr.filter((id) => id !== item.sessionId)
                        ))}
                      />
                      <span>覆蓋 {item.date}（{item.title}）的既有實跑紀錄</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          {preview.distanceChecks.filter((c) => c.mismatch && c.computed.kind === 'fixed').map((check) => (
            <div className="cycle-choice-box" key={check.sessionId}>
              <p>
                <strong>主跑量差異警告</strong>：{check.date} {check.title} 宣告 {check.declaredMainDistanceM} m，重算為 {check.computed.kind === 'fixed' ? check.computed.meters : '?'} m
              </p>
              <select
                aria-label={`${check.date} 主跑量採用值`}
                value={mainDistanceChoices[check.sessionId] ?? 'computed'}
                onChange={(event) => setMainDistanceChoices((curr) => ({
                  ...curr,
                  [check.sessionId]: event.target.value as 'computed' | 'declared',
                }))}
              >
                <option value="computed">採用重算值（{check.computed.kind === 'fixed' ? check.computed.meters : '?'} m）</option>
                <option value="declared">保留原宣告值（{check.declaredMainDistanceM} m）</option>
              </select>
            </div>
          ))}

          {preview.diff.warnings.length > 0 && (
            <div className="notice">
              {preview.diff.warnings.map((w, idx) => <p key={idx}>⚠ {w}</p>)}
            </div>
          )}

          {preview.diff.conflicts.length > 0 && (
            <div className="error-box">
              {preview.diff.conflicts.map((c, idx) => <p key={idx}>{c}</p>)}
            </div>
          )}

          {preview.exerciseResolution && preview.exerciseResolution.totalUnique > 0 && (
            <div className="cycle-choice-box" aria-label="動作資料庫比對">
              <h4>動作資料庫比對</h4>
              <p className="muted">
                共 {preview.exerciseResolution.totalUnique} 種不同動作 · 既有動作：{preview.exerciseResolution.existingCount} · 新增動作：{preview.exerciseResolution.newCount} · 待確認動作：{preview.exerciseResolution.pendingCount}
              </p>

              {preview.exerciseResolution.items.some((item) => item.status === 'new') && (
                <div>
                  <strong>將自動加入動作資料庫的新動作（{preview.exerciseResolution.newCount}）</strong>
                  <ul className="group-summary">
                    {preview.exerciseResolution.items.filter((item) => item.status === 'new').map((item) => (
                      <li key={item.groupId}>
                        {item.normalizedName}（{item.sourceKey} · {item.primaryMuscle ? MUSCLE_LABELS[item.primaryMuscle] : '未指定肌群'}）
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {pendingResolutionItems.length > 0 && (
                <div className="resolution-list">
                  <strong>待確認動作（尚餘 {unresolvedResolutionCount} 項）</strong>
                  {pendingResolutionItems.map((item) => {
                    const decision = exerciseDecisions[item.groupId];
                    const recommended = item.recommendedExerciseKey
                      ? exerciseLibrary.find((ex) => ex.exerciseKey === item.recommendedExerciseKey)
                      : undefined;
                    const primaryMuscle: MuscleGroup = item.primaryMuscle ?? 'chest';
                    return (
                      <div key={item.groupId} className="resolution-item">
                        <div className="resolution-item-head">
                          <strong>{item.sourceName || '(未命名)'}</strong>
                          {item.sourceKey && <span className="pill-badge">{item.sourceKey}</span>}
                          {item.occurrences > 1 && <span className="pill-badge">出現 {item.occurrences} 次</span>}
                          <span className="pill-badge">{describeDecision(decision)}</span>
                        </div>
                        <p className="muted">{item.message}</p>
                        <div className="button-row">
                          {item.reason === 'inactive_exercise' && item.existingByKey && (
                            <button
                              type="button"
                              className="subtle-button compact-btn"
                              onClick={() => setDecision(item.groupId, {
                                action: 'use_existing',
                                targetExerciseKey: item.existingByKey!.exerciseKey,
                                reactivate: true,
                                saveMapping: true,
                              })}
                            >
                              重新啟用「{item.existingByKey.name}」
                            </button>
                          )}
                          {recommended && item.reason !== 'inactive_exercise' && (
                            <button
                              type="button"
                              className="subtle-button compact-btn"
                              onClick={() => setDecision(item.groupId, {
                                action: 'use_existing',
                                targetExerciseKey: recommended.exerciseKey,
                                saveMapping: true,
                              })}
                            >
                              對應「{recommended.name}」
                            </button>
                          )}
                          <button
                            type="button"
                            className="subtle-button compact-btn"
                            onClick={() => setPickerItem(item)}
                          >
                            搜尋既有動作
                          </button>
                          <button
                            type="button"
                            className="subtle-button compact-btn"
                            onClick={() => setDecision(item.groupId, {
                              action: 'create_new',
                              name: item.normalizedName || item.sourceName,
                              primaryMuscle,
                            })}
                          >
                            建立為新動作
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {preview.weeklyTargets.map((week) => <p key={week.startDate}>
            {week.startDate}：{MUSCLE_GROUPS.map((muscle) => `${MUSCLE_LABELS[muscle]} ${week.setsByMuscle[muscle]}`).join(' · ')}
          </p>)}
          <div className="button-row">
            <button
              type="button"
              onClick={confirmImport}
              disabled={busy || preview.diff.status === 'conflict' || unresolvedResolutionCount > 0}
            >
              確認匯入
            </button>
            <button type="button" className="subtle-button" onClick={() => { setPreview(null); setExerciseDecisions({}); }} disabled={busy}>取消</button>
          </div>
        </div>}
      </details>
      {pickerItem && (
        <ExercisePicker
          open={Boolean(pickerItem)}
          title={`對應動作：${pickerItem.sourceName || pickerItem.sourceKey}`}
          library={exerciseLibrary}
          recentKeys={recentExerciseKeys}
          initialQuery={pickerItem.normalizedName}
          initialMuscle={pickerItem.primaryMuscle ?? 'all'}
          onSelect={(picked) => {
            setDecision(pickerItem.groupId, {
              action: 'use_existing',
              targetExerciseKey: picked.exerciseKey,
              saveMapping: true,
              reactivate: !picked.isActive,
            });
            setPickerItem(null);
          }}
          onCreateCustom={onCreateCustomExercise}
          onClose={() => setPickerItem(null)}
        />
      )}
      {errors.length > 0 && <div role="alert" className="error-box">{errors.map((error) => <p key={error}>{error}</p>)}</div>}
      {message && <p role="status" className="success-box">{message}</p>}
    </section>
  );
}
