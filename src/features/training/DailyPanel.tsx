import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { BUILTIN_STRENGTH_EXERCISES } from '../../data/builtinExercises';
import type { CreateExerciseInput } from '../../db/repository';
import { addCalendarDays, isDateWithinRange, isValidDateOnly, toTaipeiDateOnly } from '../../domain/dateOnly';
import { plannedInstanceId } from '../../domain/programs';
import { getExerciseChainForRoot, isLegacyGroupsExercise, isReplacedExercise } from '../../domain/strength';
import { isRunningProgram, isStrengthProgram, MUSCLE_LABELS } from '../../domain/types';
import type {
  ActualSetRecord,
  DailyExerciseRecord,
  DateOnly,
  ExerciseDefinition,
  Program,
  RunningProgram,
  StrengthProgram,
} from '../../domain/types';
import { ExercisePicker } from '../exercises/ExercisePicker';
import { ExerciseForm } from './ExerciseForm';
import { RunningDailySection } from './RunningDailySection';
import type { ActualSetInput, CustomExerciseInput, ExerciseEdit } from './service';
import { TrainingService } from './service';
import { useDailyTraining } from './useDailyTraining';

type Props = Readonly<{
  program: Program;
  cyclePrograms?: readonly Program[];
  selectedDate?: DateOnly;
  service: TrainingService;
  exerciseLibrary?: readonly ExerciseDefinition[];
  recentExerciseKeys?: readonly string[];
  onCreateCustomExercise?: (input: CreateExerciseInput) => Promise<ExerciseDefinition>;
  onUnsavedChange: (value: boolean) => void;
  onDateChange?: (date: string) => void;
  onRecordSaved?: () => void;
}>;

export function DailyPanel({
  program,
  cyclePrograms,
  selectedDate: externalDate,
  service,
  exerciseLibrary = BUILTIN_STRENGTH_EXERCISES,
  recentExerciseKeys = [],
  onCreateCustomExercise,
  onUnsavedChange,
  onDateChange,
  onRecordSaved,
}: Props) {
  const [internalDate, setInternalDate] = useState(() => externalDate ?? toTaipeiDateOnly(new Date()));
  const date = externalDate ?? internalDate;
  const [unsaved, setUnsaved] = useState(false);

  const programs = cyclePrograms && cyclePrograms.length > 0 ? cyclePrograms : [program];
  const strengthPrograms = programs.filter(isStrengthProgram);
  const runningPrograms = programs.filter(isRunningProgram);

  const cycleRange = programs.reduce(
    (range, item) => ({
      startDate: item.startDate < range.startDate ? item.startDate : range.startDate,
      endDate: item.endDate > range.endDate ? item.endDate : range.endDate,
    }),
    { startDate: programs[0].startDate, endDate: programs[0].endDate },
  );

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (!unsaved) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [unsaved]);

  function markUnsaved(value: boolean) {
    setUnsaved(value);
    onUnsavedChange(value);
  }

  function navigate(next: string) {
    if (!isValidDateOnly(next)) return;
    if (unsaved && !window.confirm('當日編輯尚未儲存，確定離開？')) return;
    markUnsaved(false);
    setInternalDate(next);
    onDateChange?.(next);
  }

  const inCycleRange = isDateWithinRange(date, cycleRange);

  return <section className="panel" aria-labelledby="daily-heading">
    <h2 id="daily-heading">當日課表</h2>
    <div className="date-navigation">
      <button type="button" className="subtle-button" onClick={() => navigate(addCalendarDays(date, -1))} aria-label="前一天">← 前一天</button>
      <input type="date" className="date-input" aria-label="選擇日期" value={date} onChange={(event: ChangeEvent<HTMLInputElement>) => navigate(event.target.value)} />
      <button type="button" className="subtle-button" onClick={() => navigate(addCalendarDays(date, 1))} aria-label="後一天">後一天 →</button>
      <button type="button" className="subtle-button" onClick={() => navigate(toTaipeiDateOnly(new Date()))}>返回今天</button>
    </div>
    {!inCycleRange ? <p className="notice">不在目前週期。請選擇 {cycleRange.startDate} ～ {cycleRange.endDate} 之間的日期，或切換週期。</p>
      : <>
        {strengthPrograms.map((strengthProgram) => (
          isDateWithinRange(date, strengthProgram) && (
            <DailyContent
              key={`${strengthProgram.programId}:${date}`}
              program={strengthProgram}
              hasRunningSibling={runningPrograms.some((rp) => isDateWithinRange(date, rp))}
              date={date}
              service={service}
              exerciseLibrary={exerciseLibrary}
              recentExerciseKeys={recentExerciseKeys}
              onCreateCustomExercise={onCreateCustomExercise}
              onUnsavedChange={markUnsaved}
              onRecordSaved={onRecordSaved}
            />
          )
        ))}
        {runningPrograms.map((runningProgram: RunningProgram) => (
          isDateWithinRange(date, runningProgram) && (
            <RunningDailySection
              key={`${runningProgram.programId}:${date}`}
              program={runningProgram}
              date={date}
              service={service}
              onUnsavedChange={markUnsaved}
              onRecordSaved={onRecordSaved}
            />
          )
        ))}
      </>}
  </section>;
}

type ContentProps = Readonly<{
  program: StrengthProgram;
  hasRunningSibling: boolean;
  date: string;
  service: TrainingService;
  exerciseLibrary: readonly ExerciseDefinition[];
  recentExerciseKeys: readonly string[];
  onCreateCustomExercise?: (input: CreateExerciseInput) => Promise<ExerciseDefinition>;
  onUnsavedChange: (value: boolean) => void;
  onRecordSaved?: () => void;
}>;

function DailyContent({
  program,
  hasRunningSibling,
  date,
  service,
  exerciseLibrary,
  recentExerciseKeys,
  onCreateCustomExercise,
  onUnsavedChange,
  onRecordSaved,
}: ContentProps) {
  const daily = useDailyTraining(service, program.programId, date, onRecordSaved);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [draftDirtyIds, setDraftDirtyIds] = useState<readonly string[]>([]);
  const [pickerTarget, setPickerTarget] = useState<{ instanceId: string; mode: 'replace' | 'reassign'; initialMuscle?: ExerciseDefinition['primaryMuscle'] } | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const sessions = program.sessions.filter((session) => session.date === date);
  const exercises = daily.view?.exercises ?? [];
  const plannedRootIds = new Set(
    sessions.flatMap((session) => session.exercises.map((planned) => plannedInstanceId(session.sessionId, planned.exerciseId))),
  );
  const renderedInSessions = new Set<string>();
  const sessionCardsBySessionId = new Map<string, DailyExerciseRecord[]>();
  for (const session of sessions) {
    const cards: DailyExerciseRecord[] = [];
    for (const planned of session.exercises) {
      const pid = plannedInstanceId(session.sessionId, planned.exerciseId);
      for (const item of getExerciseChainForRoot(pid, exercises)) {
        if (!renderedInSessions.has(item.instanceId)) {
          renderedInSessions.add(item.instanceId);
          cards.push(item);
        }
      }
    }
    sessionCardsBySessionId.set(session.sessionId, cards);
  }
  // Custom section renders all standalone custom exercises, their mid-session replacement chains,
  // AND any orphan record not already rendered in a planned session (P2-1: zero invisible records!).
  const custom = exercises.filter((exercise) => !renderedInSessions.has(exercise.instanceId) && !plannedRootIds.has(exercise.instanceId));

  const onUnsavedChangeRef = useRef(onUnsavedChange);
  useEffect(() => {
    onUnsavedChangeRef.current = onUnsavedChange;
  }, [onUnsavedChange]);

  useEffect(() => {
    onUnsavedChangeRef.current(dirty || draftDirtyIds.length > 0);
  }, [dirty, draftDirtyIds.length]);

  function setDirtyState(value: boolean) {
    setDirty(value);
  }

  function handleCardDraftDirty(instanceId: string, hasDraft: boolean) {
    setDraftDirtyIds((curr) => {
      const exists = curr.includes(instanceId);
      if (hasDraft === exists) return curr;
      return hasDraft ? [...curr, instanceId] : curr.filter((id) => id !== instanceId);
    });
  }

  function canDiscard() {
    return (!dirty && draftDirtyIds.length === 0) || window.confirm('當日編輯尚未儲存，確定捨棄？');
  }

  function openEditor(instanceId: string) {
    if (!canDiscard()) return;
    setDirtyState(false);
    setAdding(false);
    setEditingId(instanceId);
  }

  async function saveEdit(instanceId: string, input: ExerciseEdit) {
    await daily.saveEdit(instanceId, input);
    setDirtyState(false);
    setEditingId(null);
  }

  async function saveCustom(input: CustomExerciseInput, exerciseKey: string) {
    await daily.addCustom(exerciseKey, input);
    setDirtyState(false);
    setAdding(false);
    queueMicrotask(() => addButton.current?.focus());
  }

  function closeEditor() {
    setDirtyState(false);
    setEditingId(null);
  }

  async function handlePickerSelect(picked: ExerciseDefinition) {
    if (!pickerTarget) return;
    const target = pickerTarget;
    setPickerTarget(null);
    if (target.mode === 'replace') {
      await daily.replaceExercise(target.instanceId, picked);
    } else {
      await daily.reassignHistorical(target.instanceId, picked);
    }
  }

  if (!daily.view) return daily.error ? <p role="alert" className="error-box">{daily.error}</p> : <p role="status">正在載入當日課表…</p>;

  function renderCard(exercise: DailyExerciseRecord) {
    return (
      <ExerciseCard
        key={exercise.instanceId}
        exercise={exercise}
        busy={daily.saving}
        editing={editingId === exercise.instanceId}
        onEdit={() => openEditor(exercise.instanceId)}
        onCancel={closeEditor}
        onDirty={() => setDirtyState(true)}
        onDraftDirtyChange={(hasDraft) => handleCardDraftDirty(exercise.instanceId, hasDraft)}
        onSave={(input) => saveEdit(exercise.instanceId, input)}
        onCompletion={(checked) => daily.setCompletion(exercise.instanceId, checked)}
        onRemove={() => (
          exercise.source === 'custom'
            ? daily.removeCustom(exercise.instanceId)
            : daily.setRemoved(exercise.instanceId, !exercise.removedFromDay)
        )}
        onUpdateSets={(sets) => daily.updateSets(exercise.instanceId, sets)}
        onToggleSet={(setId, completed) => daily.toggleSet(exercise.instanceId, setId, completed)}
        onAddSet={() => daily.addSet(exercise.instanceId)}
        onDuplicateLastSet={() => daily.duplicateLastSet(exercise.instanceId)}
        onQuickAddSets={(input) => daily.quickAddSets(exercise.instanceId, input)}
        onDeleteSet={(setId) => daily.deleteSet(exercise.instanceId, setId)}
        onMoveSet={(setId, direction) => daily.moveSet(exercise.instanceId, setId, direction)}
        onConfirmLegacyOrder={() => daily.confirmLegacyOrder(exercise.instanceId)}
        onCompleteAllSets={() => daily.completeAllSets(exercise.instanceId)}
        onOpenReplace={() => setPickerTarget({ instanceId: exercise.instanceId, mode: 'replace', initialMuscle: exercise.primaryMuscle })}
        onOpenReassign={() => setPickerTarget({ instanceId: exercise.instanceId, mode: 'reassign', initialMuscle: exercise.primaryMuscle })}
        onRestoreOriginal={() => daily.restoreOriginal(exercise.instanceId)}
        onConvertLegacy={() => daily.convertLegacyGroups(exercise.instanceId)}
      />
    );
  }

  return <div className="daily-content">
    {sessions.length === 0 && custom.length === 0 && !hasRunningSibling && (
      <p className="notice">當天沒有課表。你仍可新增當日自訂訓練。</p>
    )}
    {sessions.map((session) => <section className="session-group" key={session.sessionId} aria-label={session.title}>
      <h3>{session.title}</h3>
      {(sessionCardsBySessionId.get(session.sessionId) ?? []).map(renderCard)}
    </section>)}
    {custom.length > 0 && <section className="session-group" aria-label="當日自訂動作">
      <h3>當日自訂動作</h3>
      {custom.map(renderCard)}
    </section>}
    {adding ? (
      <ExerciseForm
        saving={daily.saving}
        exerciseLibrary={exerciseLibrary}
        recentExerciseKeys={recentExerciseKeys}
        onCreateCustomExercise={onCreateCustomExercise}
        onSave={saveCustom}
        onDirty={() => setDirtyState(true)}
        onCancel={() => { setDirtyState(false); setAdding(false); queueMicrotask(() => addButton.current?.focus()); }}
      />
    ) : (
      <button ref={addButton} type="button" className="subtle-button" onClick={() => {
        if (!canDiscard()) return;
        setDirtyState(false);
        setEditingId(null);
        setAdding(true);
      }}>新增當日自訂動作</button>
    )}
    {daily.error && <p role="alert" className="error-box">{daily.error}</p>}
    {daily.view.record?.syncStatus === 'dirty' && <p className="muted">已存到本機 · 尚未同步</p>}

    {pickerTarget && (
      <ExercisePicker
        open={Boolean(pickerTarget)}
        title={pickerTarget.mode === 'replace' ? '選擇當日替換動作' : '重新指定歷史動作（修改前將自動保存快照）'}
        library={exerciseLibrary}
        recentKeys={recentExerciseKeys}
        initialMuscle={pickerTarget.initialMuscle ?? 'all'}
        onSelect={(picked) => { void handlePickerSelect(picked).catch(() => undefined); }}
        onCreateCustom={onCreateCustomExercise}
        onClose={() => setPickerTarget(null)}
      />
    )}
  </div>;
}

type CardProps = Readonly<{
  exercise: DailyExerciseRecord;
  busy: boolean;
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onDirty: () => void;
  onDraftDirtyChange: (hasDraft: boolean) => void;
  onSave: (input: ExerciseEdit) => Promise<unknown>;
  onCompletion: (value: boolean) => Promise<unknown>;
  onRemove: () => Promise<unknown>;
  onUpdateSets: (sets: readonly ActualSetInput[]) => Promise<unknown>;
  onToggleSet: (setId: string, completed: boolean) => Promise<unknown>;
  onAddSet: () => Promise<unknown>;
  onDuplicateLastSet: () => Promise<unknown>;
  onQuickAddSets: (input: Readonly<{ count: number; weightKg: number; reps: number }>) => Promise<unknown>;
  onDeleteSet: (setId: string) => Promise<unknown>;
  onMoveSet: (setId: string, direction: 'up' | 'down') => Promise<unknown>;
  onConfirmLegacyOrder: () => Promise<unknown>;
  onCompleteAllSets: () => Promise<unknown>;
  onOpenReplace: () => void;
  onOpenReassign: () => void;
  onRestoreOriginal: () => Promise<unknown>;
  onConvertLegacy: () => Promise<unknown>;
}>;

function formatPlannedGroups(groups: readonly { sets: number; reps: number; weightKg: number }[]): string {
  return groups.map((g) => `${g.weightKg}kg × ${g.reps} × ${g.sets}`).join(' / ');
}

function ExerciseCard({
  exercise,
  busy,
  editing,
  onEdit,
  onCancel,
  onDirty,
  onDraftDirtyChange,
  onSave,
  onCompletion,
  onRemove,
  onUpdateSets,
  onToggleSet,
  onAddSet,
  onDuplicateLastSet,
  onQuickAddSets,
  onDeleteSet,
  onMoveSet,
  onConfirmLegacyOrder,
  onCompleteAllSets,
  onOpenReplace,
  onOpenReassign,
  onRestoreOriginal,
  onConvertLegacy,
}: CardProps) {
  const editButton = useRef<HTMLButtonElement>(null);
  const actionLockRef = useRef(false);
  const pendingBlurFlushRef = useRef(false);
  const draftValuesRef = useRef<Record<string, { weightKg: string; reps: string }>>({});
  const draftEditSeqRef = useRef<Record<string, number>>({});
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickWeight, setQuickWeight] = useState(() => String(exercise.actualSets?.at(-1)?.weightKg ?? exercise.actualGroups.at(-1)?.weightKg ?? 0));
  const [quickReps, setQuickReps] = useState(() => String(exercise.actualSets?.at(-1)?.reps ?? exercise.actualGroups.at(-1)?.reps ?? 8));
  const [quickCount, setQuickCount] = useState('3');
  const [draftValues, setDraftValues] = useState<Record<string, { weightKg: string; reps: string }>>({});
  const [draftError, setDraftError] = useState<string | null>(null);
  const [cardBusy, setCardBusy] = useState(false);

  const replaced = isReplacedExercise(exercise);
  const legacyOnly = exercise.actualSets === undefined;
  const legacyOrderUnknown = isLegacyGroupsExercise(exercise);
  const sets: readonly ActualSetRecord[] = exercise.actualSets ?? [];
  const disabled = busy || cardBusy;

  function getDraft(set: ActualSetRecord): { weightKg: string; reps: string } {
    return draftValues[set.setId] ?? { weightKg: String(set.weightKg), reps: String(set.reps) };
  }

  function updateDraft(set: ActualSetRecord, field: 'weightKg' | 'reps', value: string) {
    const current = draftValuesRef.current[set.setId] ?? { weightKg: String(set.weightKg), reps: String(set.reps) };
    const nextDrafts = {
      ...draftValuesRef.current,
      [set.setId]: { ...current, [field]: value },
    };
    draftValuesRef.current = nextDrafts;
    draftEditSeqRef.current[set.setId] = (draftEditSeqRef.current[set.setId] ?? 0) + 1;
    setDraftValues(nextDrafts);
    setDraftError(null);
    onDraftDirtyChange(true);
  }

  function parseDraftSets(
    snapshotDrafts: Record<string, { weightKg: string; reps: string }>,
    toggleTarget?: { setId: string; completed: boolean },
  ): { ok: true; sets: ActualSetInput[] } | { ok: false; error: string } {
    const merged: ActualSetInput[] = [];
    for (const s of sets) {
      const draft = snapshotDrafts[s.setId];
      let weightKg = s.weightKg;
      let reps = s.reps;
      if (draft) {
        if (draft.weightKg.trim() === '' || draft.reps.trim() === '') {
          return { ok: false, error: `第 ${s.setIndex} 組的重量與次數不可空白` };
        }
        const parsedW = Number(draft.weightKg);
        const parsedR = Number(draft.reps);
        if (!Number.isFinite(parsedW) || parsedW < 0) {
          return { ok: false, error: `第 ${s.setIndex} 組重量須為非負數字` };
        }
        if (!Number.isInteger(parsedR) || parsedR <= 0) {
          return { ok: false, error: `第 ${s.setIndex} 組次數須為正整數` };
        }
        weightKg = parsedW;
        reps = parsedR;
      }
      const completed = toggleTarget && toggleTarget.setId === s.setId ? toggleTarget.completed : s.completed;
      merged.push({ ...s, weightKg, reps, completed });
    }
    return { ok: true, sets: merged };
  }

  /**
   * Commit pending per-set drafts to storage.
   * - Clears ONLY draft entries whose edit sequence has not advanced while saving (no stale overwrite).
   * - On failure: keeps ALL user draft inputs intact, shows explicit error, and returns false to abort follow-up actions.
   */
  async function commitDraftsInternal(toggleTarget?: { setId: string; completed: boolean }): Promise<boolean> {
    const snapshotDrafts = { ...draftValuesRef.current };
    const snapshotSeq = { ...draftEditSeqRef.current };
    const hasDrafts = Object.keys(snapshotDrafts).length > 0;
    if (!hasDrafts && !toggleTarget) return true;

    const validated = parseDraftSets(snapshotDrafts, toggleTarget);
    if (!validated.ok) {
      setDraftError(validated.error);
      return false;
    }

    try {
      await onUpdateSets(validated.sets);
      // Clear ONLY entries that weren't edited again while the save was in flight
      const remaining: Record<string, { weightKg: string; reps: string }> = {};
      for (const [sid, val] of Object.entries(draftValuesRef.current)) {
        if (draftEditSeqRef.current[sid] !== snapshotSeq[sid]) {
          remaining[sid] = val;
        }
      }
      draftValuesRef.current = remaining;
      setDraftValues(remaining);
      setDraftError(null);
      onDraftDirtyChange(Object.keys(remaining).length > 0);
      return true;
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '儲存組次失敗，請重試';
      setDraftError(`組次儲存失敗：${msg}（已保留輸入，請修正或重試）`);
      return false;
    }
  }

  /** Synchronous lock prevents rapid double-clicks from issuing duplicate mutations. */
  async function runSerialized(fn: () => Promise<void>): Promise<void> {
    if (actionLockRef.current || busy) return;
    actionLockRef.current = true;
    setCardBusy(true);
    try {
      await fn();
    } finally {
      actionLockRef.current = false;
      setCardBusy(false);
    }
  }

  function handleDraftBlur() {
    if (Object.keys(draftValuesRef.current).length === 0) return;
    if (actionLockRef.current || busy) {
      pendingBlurFlushRef.current = true;
      return;
    }
    void runSerialized(async () => {
      await commitDraftsInternal();
    });
  }

  useEffect(() => {
    if (!busy && !cardBusy && !actionLockRef.current && pendingBlurFlushRef.current) {
      pendingBlurFlushRef.current = false;
      if (Object.keys(draftValuesRef.current).length > 0) {
        void runSerialized(async () => {
          await commitDraftsInternal();
        });
      }
    }
  });

  function flushAndRun(action: () => Promise<unknown> | void) {
    void runSerialized(async () => {
      if (Object.keys(draftValuesRef.current).length > 0) {
        const ok = await commitDraftsInternal();
        if (!ok) return; // Abort follow-up action on draft save failure!
      }
      try {
        await action();
      } catch {
        // Non-draft action errors are already surfaced via daily.error
      }
    });
  }

  function handleSetToggle(setId: string, completed: boolean) {
    void runSerialized(async () => {
      if (Object.keys(draftValuesRef.current).length > 0) {
        await commitDraftsInternal({ setId, completed });
        return;
      }
      try {
        await onToggleSet(setId, completed);
        setDraftError(null);
      } catch {
        // Surfaced via daily.error
      }
    });
  }

  function submitQuickAdd() {
    const count = Number(quickCount);
    const weightKg = Number(quickWeight);
    const reps = Number(quickReps);
    if (!Number.isInteger(count) || count <= 0 || count > 20 || !Number.isFinite(weightKg) || weightKg < 0 || !Number.isInteger(reps) || reps <= 0) {
      setDraftError('快速新增的重量須為非負數字、次數須為正整數、組數為 1–20');
      return;
    }
    flushAndRun(async () => {
      await onQuickAddSets({ count, weightKg, reps });
      setQuickOpen(false);
      setDraftError(null);
    });
  }

  const hasPendingDrafts = Object.keys(draftValues).length > 0;
  const editButtonLabel = legacyOnly ? `編輯 ${exercise.name}` : `編輯備註 ${exercise.name}`;

  return <article className={`exercise-card${exercise.removedFromDay ? ' removed' : ''}`}>
    <div className="exercise-row">
      <div className="exercise-info">
        <div className="exercise-top">
          <label className="completion-check">
            <input type="checkbox" aria-label={`${exercise.name}：${exercise.completed ? '已完成' : '未完成'}`}
              checked={exercise.completed} disabled={disabled || exercise.removedFromDay}
              onChange={(event) => flushAndRun(() => onCompletion(event.target.checked))} />
            <span>{exercise.completed ? '已完成' : '未完成'}</span>
          </label>
          <div className="exercise-title">
            <strong>{exercise.name}</strong>
            <span>{MUSCLE_LABELS[exercise.primaryMuscle]}</span>
            {replaced && <span className="pill-badge">已替換</span>}
            {exercise.replacedFromInstanceId && <span className="pill-badge">中途接續替換</span>}
            {legacyOrderUnknown && <span className="pill-badge">舊版分組（組序未知）</span>}
          </div>
        </div>
        {replaced && exercise.plannedSnapshot && (
          <p className="muted replaced-origin">
            原訂：{exercise.plannedSnapshot.name} · 計畫：{formatPlannedGroups(exercise.plannedSnapshot.plannedGroups)}
          </p>
        )}
        {exercise.removedFromDay ? <p className="muted exercise-status">已從當日移除，原課表仍保留。</p> :
          <ul className="group-summary">{exercise.actualGroups.map((group, index) => <li key={index}>
            {group.weightKg} kg × {group.reps} 次 × {group.sets} 組
          </li>)}</ul>}
        {exercise.note && <p className="exercise-note">{exercise.note}</p>}
      </div>
      <div className="button-row exercise-actions">
        {!exercise.removedFromDay && (
          <button type="button" className="subtle-button compact-btn" disabled={disabled} onClick={() => flushAndRun(onOpenReplace)}>
            替換動作
          </button>
        )}
        <button ref={editButton} type="button" className="subtle-button" disabled={disabled} aria-label={editButtonLabel} onClick={() => flushAndRun(onEdit)}>
          {legacyOnly ? `編輯 ${exercise.name}` : '編輯備註'}
        </button>
        <button type="button" className="subtle-button" disabled={disabled}
          aria-label={`${exercise.name}：${exercise.removedFromDay ? '恢復當日動作' : exercise.source === 'custom' ? '刪除自訂動作' : '從當日移除'}`}
          onClick={() => flushAndRun(onRemove)}>
          {exercise.removedFromDay ? '恢復當日動作' : exercise.source === 'custom' ? '刪除自訂動作' : '從當日移除'}
        </button>
      </div>
    </div>

    {!exercise.removedFromDay && !editing && (
      <div className="per-set-section">
        {legacyOnly ? (
          <div className="button-row">
            <button type="button" className="subtle-button compact-btn" disabled={disabled} onClick={() => flushAndRun(onConvertLegacy)}>
              轉為逐組紀錄
            </button>
            <button type="button" className="subtle-button compact-btn" disabled={disabled} onClick={() => flushAndRun(onOpenReassign)}>
              重新指定動作
            </button>
          </div>
        ) : (
          <>
            {sets.length > 0 && (
              <div className="set-table" aria-label={`${exercise.name} 逐組紀錄`}>
                <div className="set-table-head">
                  <span>組次</span>
                  <span>重量 (kg)</span>
                  <span>次數</span>
                  <span>完成</span>
                  <span />
                </div>
                {sets.map((set, idx) => {
                  const draft = getDraft(set);
                  return (
                    <div className={`set-row${set.completed ? ' is-done' : ''}${exercise.legacyGroupsOrderUnknown ? ' has-reorder' : ''}`} key={set.setId}>
                      <span className="set-index">{set.setIndex}</span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        className="set-num-input"
                        aria-label={`${exercise.name} 第 ${set.setIndex} 組重量`}
                        value={draft.weightKg}
                        onChange={(event) => updateDraft(set, 'weightKg', event.target.value)}
                        onBlur={handleDraftBlur}
                      />
                      <input
                        type="number"
                        min="1"
                        step="1"
                        className="set-num-input"
                        aria-label={`${exercise.name} 第 ${set.setIndex} 組次數`}
                        value={draft.reps}
                        onChange={(event) => updateDraft(set, 'reps', event.target.value)}
                        onBlur={handleDraftBlur}
                      />
                      <label className="set-check-cell">
                        <input
                          type="checkbox"
                          aria-label={`${exercise.name} 第 ${set.setIndex} 組完成`}
                          checked={set.completed}
                          disabled={disabled}
                          onChange={(event) => handleSetToggle(set.setId, event.target.checked)}
                        />
                      </label>
                      <div className="set-row-actions">
                        {exercise.legacyGroupsOrderUnknown && (
                          <>
                            <button
                              type="button"
                              className="subtle-button compact-btn set-del-btn"
                              aria-label={`上移 ${exercise.name} 第 ${set.setIndex} 組`}
                              disabled={disabled || idx === 0}
                              onClick={() => flushAndRun(() => onMoveSet(set.setId, 'up'))}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="subtle-button compact-btn set-del-btn"
                              aria-label={`下移 ${exercise.name} 第 ${set.setIndex} 組`}
                              disabled={disabled || idx === sets.length - 1}
                              onClick={() => flushAndRun(() => onMoveSet(set.setId, 'down'))}
                            >
                              ↓
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="subtle-button compact-btn set-del-btn"
                          aria-label={`刪除 ${exercise.name} 第 ${set.setIndex} 組`}
                          disabled={disabled}
                          onClick={() => flushAndRun(() => onDeleteSet(set.setId))}
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {draftError && (
              <div role="alert" className="error-box" style={{ marginTop: 10 }}>
                <p>{draftError}</p>
                {hasPendingDrafts && (
                  <button
                    type="button"
                    className="subtle-button compact-btn"
                    disabled={disabled}
                    onClick={() => { void runSerialized(async () => { await commitDraftsInternal(); }); }}
                  >
                    重試儲存組次
                  </button>
                )}
              </div>
            )}

            <div className="button-row set-controls">
              <button type="button" className="subtle-button compact-btn" disabled={disabled} onClick={() => flushAndRun(onAddSet)}>
                新增一組
              </button>
              <button type="button" className="subtle-button compact-btn" disabled={disabled || sets.length === 0} onClick={() => flushAndRun(onDuplicateLastSet)}>
                複製上一組
              </button>
              <button type="button" className="subtle-button compact-btn" disabled={disabled} onClick={() => setQuickOpen((v) => !v)}>
                快速新增
              </button>
              {exercise.legacyGroupsOrderUnknown && (
                <button type="button" className="subtle-button compact-btn" disabled={disabled} onClick={() => flushAndRun(onConfirmLegacyOrder)}>
                  確認組序
                </button>
              )}
              {replaced && exercise.source === 'planned' && (
                <button type="button" className="subtle-button compact-btn" disabled={disabled} onClick={() => flushAndRun(onRestoreOriginal)}>
                  恢復原訂動作
                </button>
              )}
              <button
                type="button"
                className="subtle-button compact-btn"
                disabled={disabled || sets.length === 0 || exercise.completed}
                onClick={() => flushAndRun(onCompleteAllSets)}
              >
                全部完成
              </button>
            </div>

            {quickOpen && (
              <div className="quick-add-bar">
                <label className="compact-input">
                  重量 kg
                  <input type="number" min="0" step="any" value={quickWeight} onChange={(e) => setQuickWeight(e.target.value)} />
                </label>
                <label className="compact-input">
                  次數
                  <input type="number" min="1" step="1" value={quickReps} onChange={(e) => setQuickReps(e.target.value)} />
                </label>
                <label className="compact-input">
                  組數
                  <input type="number" min="1" max="20" step="1" value={quickCount} onChange={(e) => setQuickCount(e.target.value)} />
                </label>
                <button type="button" className="compact-btn" disabled={disabled} onClick={submitQuickAdd}>展開新增</button>
              </div>
            )}
          </>
        )}
      </div>
    )}

    {editing && (
      <ExerciseForm
        exercise={exercise}
        saving={busy}
        onOpenReplace={onOpenReplace}
        onOpenReassign={onOpenReassign}
        onDirty={onDirty}
        onSave={(input) => onSave(input)}
        onCancel={() => { onCancel(); queueMicrotask(() => editButton.current?.focus()); }}
      />
    )}
  </article>;
}
