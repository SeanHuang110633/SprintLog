import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { addCalendarDays, isDateWithinRange, isValidDateOnly, toTaipeiDateOnly } from '../../domain/dateOnly';
import { plannedInstanceId } from '../../domain/programs';
import { isRunningProgram, isStrengthProgram, MUSCLE_LABELS } from '../../domain/types';
import type { DailyExerciseRecord, DateOnly, Program, RunningProgram, StrengthProgram } from '../../domain/types';
import { ExerciseForm } from './ExerciseForm';
import { RunningDailySection } from './RunningDailySection';
import type { ExerciseEdit } from './service';
import { TrainingService } from './service';
import { useDailyTraining } from './useDailyTraining';

type Props = Readonly<{
  program: Program;
  cyclePrograms?: readonly Program[];
  selectedDate?: DateOnly;
  service: TrainingService;
  onUnsavedChange: (value: boolean) => void;
  onDateChange?: (date: string) => void;
  onRecordSaved?: () => void;
}>;

export function DailyPanel({
  program,
  cyclePrograms,
  selectedDate: externalDate,
  service,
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
  onUnsavedChange: (value: boolean) => void;
  onRecordSaved?: () => void;
}>;

function DailyContent({ program, hasRunningSibling, date, service, onUnsavedChange, onRecordSaved }: ContentProps) {
  const daily = useDailyTraining(service, program.programId, date, onRecordSaved);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [dirty, setDirty] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const sessions = program.sessions.filter((session) => session.date === date);
  const exercises = daily.view?.exercises ?? [];
  const custom = exercises.filter((exercise) => exercise.source === 'custom');

  function setDirtyState(value: boolean) {
    setDirty(value);
    onUnsavedChange(value);
  }

  function canDiscard() {
    return !dirty || window.confirm('當日編輯尚未儲存，確定捨棄？');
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

  async function saveCustom(input: ExerciseEdit, exerciseKey: string) {
    await daily.addCustom(exerciseKey, input);
    setDirtyState(false);
    setAdding(false);
    queueMicrotask(() => addButton.current?.focus());
  }

  function closeEditor() {
    setDirtyState(false);
    setEditingId(null);
  }

  if (!daily.view) return daily.error ? <p role="alert" className="error-box">{daily.error}</p> : <p role="status">正在載入當日課表…</p>;

  return <div className="daily-content">
    {sessions.length === 0 && custom.length === 0 && !hasRunningSibling && (
      <p className="notice">當天沒有課表。你仍可新增當日自訂訓練。</p>
    )}
    {sessions.map((session) => <section className="session-group" key={session.sessionId} aria-label={session.title}>
      <h3>{session.title}</h3>
      {session.exercises.map((planned) => {
        const exercise = exercises.find((item) => item.instanceId === plannedInstanceId(session.sessionId, planned.exerciseId));
        return exercise && <ExerciseCard key={exercise.instanceId} exercise={exercise} busy={daily.saving}
          editing={editingId === exercise.instanceId} onEdit={() => openEditor(exercise.instanceId)}
          onCancel={closeEditor} onDirty={() => setDirtyState(true)}
          onSave={(input) => saveEdit(exercise.instanceId, input)}
          onCompletion={(checked) => daily.setCompletion(exercise.instanceId, checked)}
          onRemove={() => daily.setRemoved(exercise.instanceId, !exercise.removedFromDay)} />;
      })}
    </section>)}
    {custom.length > 0 && <section className="session-group" aria-label="當日自訂動作">
      <h3>當日自訂動作</h3>
      {custom.map((exercise) => <ExerciseCard key={exercise.instanceId} exercise={exercise} busy={daily.saving}
        editing={editingId === exercise.instanceId} onEdit={() => openEditor(exercise.instanceId)}
        onCancel={closeEditor} onDirty={() => setDirtyState(true)}
        onSave={(input) => saveEdit(exercise.instanceId, input)}
        onCompletion={(checked) => daily.setCompletion(exercise.instanceId, checked)}
        onRemove={() => daily.removeCustom(exercise.instanceId)} />)}
    </section>}
    {adding ? <ExerciseForm saving={daily.saving} onSave={saveCustom} onDirty={() => setDirtyState(true)}
      onCancel={() => { setDirtyState(false); setAdding(false); queueMicrotask(() => addButton.current?.focus()); }} />
      : <button ref={addButton} type="button" className="subtle-button" onClick={() => {
        if (!canDiscard()) return;
        setDirtyState(false);
        setEditingId(null);
        setAdding(true);
      }}>新增當日自訂動作</button>}
    {daily.error && <p role="alert" className="error-box">{daily.error}</p>}
    {daily.view.record?.syncStatus === 'dirty' && <p className="muted">已存到本機 · 尚未同步</p>}
  </div>;
}

type CardProps = Readonly<{
  exercise: DailyExerciseRecord;
  busy: boolean;
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onDirty: () => void;
  onSave: (input: ExerciseEdit) => Promise<unknown>;
  onCompletion: (value: boolean) => Promise<unknown>;
  onRemove: () => Promise<unknown>;
}>;

function ExerciseCard({ exercise, busy, editing, onEdit, onCancel, onDirty, onSave, onCompletion, onRemove }: CardProps) {
  const editButton = useRef<HTMLButtonElement>(null);
  return <article className={`exercise-card${exercise.removedFromDay ? ' removed' : ''}`}>
    <div className="exercise-row">
      <div className="exercise-info">
        <div className="exercise-top">
          <label className="completion-check">
            <input type="checkbox" aria-label={`${exercise.name}：${exercise.completed ? '已完成' : '未完成'}`}
              checked={exercise.completed} disabled={busy || exercise.removedFromDay}
              onChange={(event) => { void onCompletion(event.target.checked).catch(() => undefined); }} />
            <span>{exercise.completed ? '已完成' : '未完成'}</span>
          </label>
          <div className="exercise-title"><strong>{exercise.name}</strong><span>{MUSCLE_LABELS[exercise.primaryMuscle]}</span></div>
        </div>
        {exercise.removedFromDay ? <p className="muted exercise-status">已從當日移除，原課表仍保留。</p> :
          <ul className="group-summary">{exercise.actualGroups.map((group, index) => <li key={index}>
            {group.weightKg} kg × {group.reps} 次 × {group.sets} 組
          </li>)}</ul>}
        {exercise.note && <p className="exercise-note">{exercise.note}</p>}
      </div>
      <div className="button-row exercise-actions">
        <button ref={editButton} type="button" className="subtle-button" onClick={onEdit}>編輯 {exercise.name}</button>
        <button type="button" className="subtle-button" disabled={busy}
          aria-label={`${exercise.name}：${exercise.removedFromDay ? '恢復當日動作' : exercise.source === 'custom' ? '刪除自訂動作' : '從當日移除'}`}
          onClick={() => { void onRemove().catch(() => undefined); }}>
          {exercise.removedFromDay ? '恢復當日動作' : exercise.source === 'custom' ? '刪除自訂動作' : '從當日移除'}
        </button>
      </div>
    </div>
    {editing && <ExerciseForm exercise={exercise} saving={busy} onDirty={onDirty} onSave={(input) => onSave(input)}
      onCancel={() => { onCancel(); queueMicrotask(() => editButton.current?.focus()); }} />}
  </article>;
}
