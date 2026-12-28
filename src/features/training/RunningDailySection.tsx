import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  computeRunningSessionActualDistance,
  formatNumberOrRange,
  formatRestValue,
  hasRunningSessionActualContent,
  resolveSessionPlannedMainDistance,
} from '../../domain/running';
import { RUNNING_PHASE_LABELS } from '../../domain/types';
import type {
  DateOnly,
  RunningActualRep,
  RunningExerciseRecord,
  RunningPhase,
  RunningPlannedGroup,
  RunningProgram,
  RunningSessionRecord,
} from '../../domain/types';
import type { RunningDailyView } from '../../db/repository';
import type { TrainingService } from './service';

type Props = Readonly<{
  program: RunningProgram;
  date: DateOnly;
  service: TrainingService;
  onUnsavedChange: (value: boolean) => void;
  onRecordSaved?: () => void;
}>;

function describePlannedGroup(group: RunningPlannedGroup): string {
  const parts: string[] = [];
  if (group.segments && group.segments.length > 0) {
    const segText = group.segments.map((seg) => {
      const dist = formatNumberOrRange(seg.distanceM, 'm');
      const target = seg.targetTimeSec !== undefined ? `目標 ${formatNumberOrRange(seg.targetTimeSec, '秒')}` : '';
      const rest = seg.restAfterSec !== undefined ? `段休 ${formatRestValue(seg.restAfterSec)}` : '';
      return [dist, target, rest].filter(Boolean).join(' · ');
    }).join(' ＋ ');
    parts.push(`${group.sets} 組 × (${segText})`);
  } else {
    const base = group.distanceM !== undefined
      ? `${formatNumberOrRange(group.distanceM, 'm')} × ${group.reps}`
      : (group.durationSec !== undefined ? `${formatNumberOrRange(group.durationSec, '秒')} × ${group.reps}` : `${group.reps} 次`);
    parts.push(group.sets > 1 ? `${group.sets} 組 × ${base}` : base);
  }
  if (group.targetTimeSec !== undefined) parts.push(`目標 ${formatNumberOrRange(group.targetTimeSec, '秒')}`);
  if (group.effortPct !== undefined) parts.push(`出力 ${formatNumberOrRange(group.effortPct, '%')}`);
  if (group.effortPctByRep && group.effortPctByRep.length > 0) {
    parts.push(`逐趟出力 ${group.effortPctByRep.map((v) => `${v}%`).join(' → ')}`);
  }
  if (group.repRestSec !== undefined) parts.push(`趟休 ${formatRestValue(group.repRestSec)}`);
  if (group.setRestSec !== undefined) parts.push(`組休 ${formatRestValue(group.setRestSec)}`);
  if (group.recovery !== undefined) parts.push(`恢復 ${formatRestValue(group.recovery)}`);
  if (group.notes) parts.push(group.notes);
  return parts.join(' · ');
}

function parseOptionalNonNegNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const num = Number(trimmed);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function RunningDailySection({ program, date, service, onUnsavedChange, onRecordSaved }: Props) {
  const [view, setView] = useState<RunningDailyView | null>(null);
  const [drafts, setDrafts] = useState<Record<string, RunningSessionRecord>>({});
  const [dirtyMap, setDirtyMap] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [addingUnplanned, setAddingUnplanned] = useState(false);
  const [unplannedTitle, setUnplannedTitle] = useState('');
  const [unplannedCategory, setUnplannedCategory] = useState('');
  const [unplannedDistance, setUnplannedDistance] = useState('');
  const [unplannedTime, setUnplannedTime] = useState('');
  const [unplannedNote, setUnplannedNote] = useState('');

  useEffect(() => {
    let active = true;
    void service.getRunningDailyView(program.programId, date).then(
      (result) => {
        if (!active) return;
        setView(result);
        setDrafts(Object.fromEntries(result.sessions.map((s) => [s.recordId, s])));
        setDirtyMap({});
        setError(null);
        setMessage('');
      },
      (reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : '無法載入跑動課表');
      },
    );
    return () => { active = false; };
  }, [service, program.programId, date]);

  function updateDraft(recordId: string, updater: (session: RunningSessionRecord) => RunningSessionRecord) {
    setDrafts((current) => {
      const target = current[recordId];
      if (!target) return current;
      return { ...current, [recordId]: updater(target) };
    });
    const nextDirty = { ...dirtyMap, [recordId]: true };
    setDirtyMap(nextDirty);
    onUnsavedChange(Object.values(nextDirty).some(Boolean));
    setMessage('');
  }

  async function saveSession(recordId: string, overrideSession?: RunningSessionRecord) {
    const target = overrideSession ?? drafts[recordId];
    if (!target) return;
    setSaving(true);
    setError(null);
    try {
      await service.saveRunningSession(program.programId, date, target);
      const refreshed = await service.getRunningDailyView(program.programId, date);
      setView(refreshed);
      setDrafts(Object.fromEntries(refreshed.sessions.map((s) => [s.recordId, s])));
      const nextDirty = { ...dirtyMap, [recordId]: false };
      setDirtyMap(nextDirty);
      onUnsavedChange(Object.values(nextDirty).some(Boolean));
      setMessage('跑動紀錄已存到本機。');
      onRecordSaved?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '儲存跑動紀錄失敗');
    } finally {
      setSaving(false);
    }
  }

  async function handleAddUnplanned(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await service.addUnplannedRunningSession(program.programId, date, {
        title: unplannedTitle,
        category: unplannedCategory || undefined,
        distanceM: parseOptionalNonNegNumber(unplannedDistance),
        timeSec: parseOptionalNonNegNumber(unplannedTime),
        note: unplannedNote || undefined,
      });
      const refreshed = await service.getRunningDailyView(program.programId, date);
      setView(refreshed);
      setDrafts(Object.fromEntries(refreshed.sessions.map((s) => [s.recordId, s])));
      setAddingUnplanned(false);
      setUnplannedTitle('');
      setUnplannedCategory('');
      setUnplannedDistance('');
      setUnplannedTime('');
      setUnplannedNote('');
      setMessage('已補登當日跑動紀錄。');
      onRecordSaved?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '補登跑動紀錄失敗');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteUnplanned(recordId: string) {
    setSaving(true);
    setError(null);
    try {
      await service.deleteUnplannedRunningSession(program.programId, date, recordId);
      const refreshed = await service.getRunningDailyView(program.programId, date);
      setView(refreshed);
      setDrafts(Object.fromEntries(refreshed.sessions.map((s) => [s.recordId, s])));
      setMessage('已刪除補登跑動紀錄。');
      onRecordSaved?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '刪除失敗');
    } finally {
      setSaving(false);
    }
  }

  if (!view) {
    return error ? <p role="alert" className="error-box">{error}</p> : <p role="status">正在載入跑動課表…</p>;
  }

  const sessions = view.sessions.map((s) => drafts[s.recordId] ?? s);

  return (
    <div className="running-daily-section" aria-label="當日跑動課表">
      {view.isMissingPlanDate && (
        <p className="notice">
          此日期原訂跑動計畫未確認（保留供補登，不建立空課、不計入原訂完成率）。
        </p>
      )}

      {sessions.map((session) => {
        const planned = view.plannedSessions.find((item) => item.sessionId === session.sessionId);
        const actualDist = computeRunningSessionActualDistance(session);
        const resolvedPlanned = planned ? resolveSessionPlannedMainDistance(planned) : null;
        const hasFrozenSnapshot = hasRunningSessionActualContent(session)
          && session.plannedMainDistanceM !== null
          && session.plannedMainDistanceM !== undefined;
        const plannedDist = hasFrozenSnapshot
          ? session.plannedMainDistanceM!
          : (resolvedPlanned ? resolvedPlanned.effectiveMeters : (session.plannedMainDistanceM ?? null));

        let distanceTraceHint = '';
        if (hasFrozenSnapshot && resolvedPlanned?.effectiveMeters !== null && resolvedPlanned?.effectiveMeters !== undefined
          && Math.abs(resolvedPlanned.effectiveMeters - session.plannedMainDistanceM!) > 1e-6) {
          distanceTraceHint = `（當時計畫快照 ${session.plannedMainDistanceM} m；目前課表已更新為 ${resolvedPlanned.effectiveMeters} m）`;
        } else if (
          resolvedPlanned
          && resolvedPlanned.declaredMeters !== undefined
          && resolvedPlanned.computed.kind === 'fixed'
          && Math.abs(resolvedPlanned.declaredMeters - resolvedPlanned.computed.meters) > 1e-6
        ) {
          const activeSource = hasFrozenSnapshot
            ? (session.plannedMainDistanceSource ?? resolvedPlanned.source)
            : resolvedPlanned.source;
          distanceTraceHint = `（採用${activeSource === 'declared' ? '宣告值' : '重算值'}；原宣告 ${resolvedPlanned.declaredMeters} m／重算 ${resolvedPlanned.computed.meters} m）`;
        }
        const isDirty = Boolean(dirtyMap[session.recordId]);

        // Preserve source phase order
        const phaseOrder: RunningPhase[] = [];
        for (const exercise of session.exercises) {
          if (!phaseOrder.includes(exercise.phase)) phaseOrder.push(exercise.phase);
        }

        return (
          <section className="session-group running-session-card" key={session.recordId} aria-label={session.title}>
            <div className="running-session-header">
              <div>
                <h3>
                  {session.title}
                  {session.source === 'unplanned' && <span className="pill-badge">未排課補登</span>}
                </h3>
                <p className="muted running-session-meta">
                  {plannedDist !== null ? `主跑量：${actualDist} / ${plannedDist} m${distanceTraceHint}` : `實跑量：${actualDist} m`}
                  {planned?.maxDurationMin ? ` · 時長上限 ${planned.maxDurationMin} 分鐘` : ''}
                  {session.category ? ` · 分類：${session.category}` : ''}
                </p>
              </div>
              <div className="button-row running-header-actions">
                <button
                  type="button"
                  className={session.status === 'completed' ? '' : 'subtle-button'}
                  disabled={saving}
                  onClick={() => {
                    const nextStatus = session.status === 'completed' ? 'in_progress' : 'completed';
                    const updated: RunningSessionRecord = { ...session, status: nextStatus };
                    updateDraft(session.recordId, () => updated);
                    void saveSession(session.recordId, updated);
                  }}
                >
                  {session.status === 'completed' ? '已完成本堂課（點擊改回進行中）' : '標記結束本堂課'}
                </button>
                {session.source === 'unplanned' && (
                  <button
                    type="button"
                    className="subtle-button"
                    disabled={saving}
                    onClick={() => { void handleDeleteUnplanned(session.recordId); }}
                  >
                    刪除補登
                  </button>
                )}
              </div>
            </div>

            {session.rawActualUnmappedReason && (
              <p role="alert" className="error-box">
                ⚠ {session.rawActualUnmappedReason}
              </p>
            )}

            {session.rawActual && !session.rawActualUnmappedReason && session.rawActualMatchesPlan === false && (
              <p className="notice running-actual-banner">
                原始附帶實跑與原訂處方不同，已完整保留：
                {session.rawActual.sets ?? 1} × {session.rawActual.reps ?? session.rawActual.timesSec?.length ?? 0}
                {typeof session.rawActual.distanceM === 'number' ? ` × ${session.rawActual.distanceM}m` : ''}
                {session.rawActual.timesSec?.length ? `（秒數：${session.rawActual.timesSec.join(' / ')}）` : ''}
                {session.rawActual.repRestSec !== undefined ? ` · 實跑趟休：${formatRestValue(session.rawActual.repRestSec)}` : ''}
              </p>
            )}

            {phaseOrder.map((phase) => {
              const phaseExercises = session.exercises.filter((ex) => ex.phase === phase);
              const isMain = phase === 'main';
              return (
                <div className={`running-phase-block${isMain ? ' is-main' : ''}`} key={phase}>
                  <h4 className="running-phase-title">{RUNNING_PHASE_LABELS[phase]}</h4>
                  {phaseExercises.map((exercise) => {
                    const plannedExercise = planned?.exercises.find(
                      (item) => item.exerciseId === exercise.instanceId || exercise.instanceId.endsWith(`"${item.exerciseId}"]`),
                    );
                    const groups = exercise.plannedGroupsSnapshot ?? plannedExercise?.plannedGroups ?? [];

                    if (!isMain) {
                      return (
                        <div className="running-quick-row" key={exercise.instanceId}>
                          <label className="completion-check">
                            <input
                              type="checkbox"
                              aria-label={`${exercise.name}：${exercise.completed ? '已完成' : '未完成'}`}
                              checked={exercise.completed}
                              disabled={saving}
                              onChange={(event) => {
                                const checked = event.target.checked;
                                const nextSession: RunningSessionRecord = {
                                  ...session,
                                  exercises: session.exercises.map((item) => (
                                    item.instanceId === exercise.instanceId ? { ...item, completed: checked } : item
                                  )),
                                };
                                updateDraft(session.recordId, () => nextSession);
                                void saveSession(session.recordId, nextSession);
                              }}
                            />
                            <span><strong>{exercise.name}</strong></span>
                          </label>
                          {groups.length > 0 && (
                            <p className="muted running-prescription">
                              {groups.map(describePlannedGroup).join(' ｜ ')}
                            </p>
                          )}
                        </div>
                      );
                    }

                    return (
                      <MainRunningExerciseEditor
                        key={exercise.instanceId}
                        exercise={exercise}
                        groups={groups}
                        saving={saving}
                        onChange={(nextExercise) => {
                          updateDraft(session.recordId, (current) => ({
                            ...current,
                            exercises: current.exercises.map((item) => (
                              item.instanceId === exercise.instanceId ? nextExercise : item
                            )),
                          }));
                        }}
                      />
                    );
                  })}
                </div>
              );
            })}

            <label className="note-field">
              本堂課整體備註（選填）
              <textarea
                rows={2}
                maxLength={1000}
                value={session.note ?? ''}
                placeholder="記錄場地、風向、配速手感或調整原因"
                onChange={(event) => {
                  const val = event.target.value;
                  updateDraft(session.recordId, (current) => {
                    const next = { ...current };
                    if (val.trim()) next.note = val;
                    else delete next.note;
                    return next;
                  });
                }}
              />
            </label>

            <div className="button-row">
              <button
                type="button"
                disabled={saving}
                onClick={() => { void saveSession(session.recordId); }}
              >
                儲存跑動紀錄{isDirty ? ' *' : ''}
              </button>
            </div>
          </section>
        );
      })}

      <div className="running-unplanned-box">
        {!addingUnplanned ? (
          <button
            type="button"
            className="subtle-button"
            onClick={() => setAddingUnplanned(true)}
          >
            新增當日跑動補登
          </button>
        ) : (
          <form className="form-grid exercise-form" onSubmit={handleAddUnplanned} aria-label="新增當日跑動補登">
            <h4>新增當日跑動補登（不影響原訂分母）</h4>
            <div className="form-grid two-column">
              <label>
                課次名稱
                <input
                  required
                  value={unplannedTitle}
                  placeholder="例如：補課｜150m 節奏跑"
                  onChange={(event) => setUnplannedTitle(event.target.value)}
                />
              </label>
              <label>
                分類（選填）
                <input
                  value={unplannedCategory}
                  placeholder="例如：Run A、Run B"
                  onChange={(event) => setUnplannedCategory(event.target.value)}
                />
              </label>
              <label>
                實跑距離（m，選填）
                <input
                  type="number"
                  step="any"
                  min={0}
                  value={unplannedDistance}
                  placeholder="未填留空"
                  onChange={(event) => setUnplannedDistance(event.target.value)}
                />
              </label>
              <label>
                用時（秒，選填）
                <input
                  type="number"
                  step="any"
                  min={0}
                  value={unplannedTime}
                  placeholder="未計時留空"
                  onChange={(event) => setUnplannedTime(event.target.value)}
                />
              </label>
            </div>
            <label>
              備註（選填）
              <textarea
                rows={2}
                value={unplannedNote}
                onChange={(event) => setUnplannedNote(event.target.value)}
              />
            </label>
            <div className="button-row">
              <button type="submit" disabled={saving}>保存補登</button>
              <button type="button" className="subtle-button" onClick={() => setAddingUnplanned(false)}>取消</button>
            </div>
          </form>
        )}
      </div>

      {error && <p role="alert" className="error-box">{error}</p>}
      {message && <p role="status" className="success-box">{message}</p>}
      {view.record?.syncStatus === 'dirty' && <p className="muted">跑動紀錄已存到本機 · 尚未同步</p>}
    </div>
  );
}

type MainEditorProps = Readonly<{
  exercise: RunningExerciseRecord;
  groups: readonly RunningPlannedGroup[];
  saving: boolean;
  onChange: (next: RunningExerciseRecord) => void;
}>;

function MainRunningExerciseEditor({ exercise, groups, saving, onChange }: MainEditorProps) {
  function updateRep(repId: string, updater: (rep: RunningActualRep) => RunningActualRep) {
    const nextReps = exercise.reps.map((rep) => (rep.repId === repId ? updater(rep) : rep));
    const anyCompleted = nextReps.some((rep) => (
      !rep.skipped && (rep.segments?.length ? rep.segments.some((s) => s.completed) : rep.completed)
    ));
    onChange({ ...exercise, reps: nextReps, completed: anyCompleted });
  }

  function addRep() {
    const last = exercise.reps.at(-1);
    const nextSet = last?.setIndex ?? 1;
    const nextRepIndex = (last?.repIndex ?? 0) + 1;
    const templateSegments = last?.segments
      ? last.segments.map((seg) => ({
        segmentIndex: seg.segmentIndex,
        distanceM: seg.distanceM,
        timeSec: null,
        restAfterSec: seg.restAfterSec ?? null,
        completed: false,
      }))
      : undefined;
    const newRep: RunningActualRep = {
      repId: `extra-${crypto.randomUUID()}`,
      setIndex: nextSet,
      repIndex: nextRepIndex,
      distanceM: templateSegments ? null : (last?.distanceM ?? null),
      timeSec: null,
      restSec: null,
      completed: false,
      ...(templateSegments ? { segments: templateSegments } : {}),
    };
    onChange({ ...exercise, reps: [...exercise.reps, newRep] });
  }

  function removeRep(repId: string) {
    const nextReps = exercise.reps.filter((rep) => rep.repId !== repId);
    onChange({ ...exercise, reps: nextReps });
  }

  return (
    <article className="exercise-card running-main-card">
      <div className="running-main-header">
        <strong>{exercise.name}</strong>
        {groups.length > 0 && (
          <p className="muted running-prescription">{groups.map(describePlannedGroup).join(' ｜ ')}</p>
        )}
      </div>

      <div className="running-reps-list">
        {exercise.reps.map((rep, idx) => {
          const hasSegments = Boolean(rep.segments && rep.segments.length > 0);
          const repLabel = `第 ${rep.setIndex} 組第 ${rep.repIndex} 趟`;
          if (hasSegments && rep.segments) {
            return (
              <div className={`running-segment-group${rep.skipped ? ' is-skipped' : ''}`} key={rep.repId}>
                <div className="running-segment-group-header">
                  <strong>第 {rep.setIndex} 組{rep.repIndex > 1 ? ` · 第 ${rep.repIndex} 趟` : ''}</strong>
                  {rep.restSec !== null && rep.restSec !== undefined && (
                    <span className="muted">組後休 {formatRestValue(rep.restSec)}</span>
                  )}
                  <label className="inline-check">
                    <input
                      type="checkbox"
                      checked={Boolean(rep.skipped)}
                      disabled={saving}
                      onChange={(event) => updateRep(rep.repId, (item) => ({
                        ...item,
                        skipped: event.target.checked,
                        completed: event.target.checked ? false : item.completed,
                        segments: event.target.checked
                          ? item.segments?.map((seg) => ({ ...seg, completed: false }))
                          : item.segments,
                      }))}
                    />
                    <span>未跑</span>
                  </label>
                </div>
                {rep.segments.map((seg) => (
                  <div className="running-rep-row" key={seg.segmentIndex}>
                    <label className="inline-check">
                      <input
                        type="checkbox"
                        aria-label={`${exercise.name} 第 ${rep.setIndex} 組第 ${seg.segmentIndex + 1} 段完成`}
                        checked={seg.completed}
                        disabled={saving || rep.skipped}
                        onChange={(event) => updateRep(rep.repId, (item) => {
                          const nextSegs = (item.segments ?? []).map((s) => (
                            s.segmentIndex === seg.segmentIndex ? { ...s, completed: event.target.checked } : s
                          ));
                          return { ...item, segments: nextSegs, completed: nextSegs.some((s) => s.completed) };
                        })}
                      />
                      <span>第 {seg.segmentIndex + 1} 段</span>
                    </label>
                    <label className="compact-input">
                      <span>距離 (m)</span>
                      <input
                        type="number"
                        step="any"
                        min={0}
                        aria-label={`${exercise.name} 第 ${rep.setIndex} 組第 ${seg.segmentIndex + 1} 段距離`}
                        value={seg.distanceM ?? ''}
                        disabled={saving || rep.skipped}
                        onChange={(event) => updateRep(rep.repId, (item) => ({
                          ...item,
                          segments: (item.segments ?? []).map((s) => (
                            s.segmentIndex === seg.segmentIndex
                              ? { ...s, distanceM: parseOptionalNonNegNumber(event.target.value) }
                              : s
                          )),
                        }))}
                      />
                    </label>
                    <label className="compact-input">
                      <span>秒數</span>
                      <input
                        type="number"
                        step="any"
                        min={0}
                        placeholder="未計時"
                        aria-label={`${exercise.name} 第 ${rep.setIndex} 組第 ${seg.segmentIndex + 1} 段秒數`}
                        value={seg.timeSec ?? ''}
                        disabled={saving || rep.skipped}
                        onChange={(event) => {
                          const nextTime = parseOptionalNonNegNumber(event.target.value);
                          updateRep(rep.repId, (item) => {
                            const nextSegs = (item.segments ?? []).map((s) => (
                              s.segmentIndex === seg.segmentIndex
                                ? { ...s, timeSec: nextTime, completed: nextTime !== null ? true : s.completed }
                                : s
                            ));
                            return { ...item, segments: nextSegs, completed: nextSegs.some((s) => s.completed) };
                          });
                        }}
                      />
                    </label>
                    {seg.restAfterSec !== null && seg.restAfterSec !== undefined && (
                      <span className="muted">段休 {formatRestValue(seg.restAfterSec)}</span>
                    )}
                  </div>
                ))}
              </div>
            );
          }

          return (
            <div className={`running-rep-row${rep.skipped ? ' is-skipped' : ''}`} key={rep.repId}>
              <label className="inline-check">
                <input
                  type="checkbox"
                  aria-label={`${exercise.name} ${repLabel}完成`}
                  checked={rep.completed}
                  disabled={saving || rep.skipped}
                  onChange={(event) => updateRep(rep.repId, (item) => ({
                    ...item,
                    completed: event.target.checked,
                  }))}
                />
                <span>第 {idx + 1} 趟</span>
              </label>
              <label className="compact-input">
                <span>距離 (m)</span>
                <input
                  type="number"
                  step="any"
                  min={0}
                  aria-label={`${exercise.name} ${repLabel}距離`}
                  value={rep.distanceM ?? ''}
                  disabled={saving || rep.skipped}
                  onChange={(event) => updateRep(rep.repId, (item) => ({
                    ...item,
                    distanceM: parseOptionalNonNegNumber(event.target.value),
                  }))}
                />
              </label>
              <label className="compact-input">
                <span>秒數</span>
                <input
                  type="number"
                  step="any"
                  min={0}
                  placeholder="未計時"
                  aria-label={`${exercise.name} ${repLabel}秒數`}
                  value={rep.timeSec ?? ''}
                  disabled={saving || rep.skipped}
                  onChange={(event) => {
                    const nextTime = parseOptionalNonNegNumber(event.target.value);
                    updateRep(rep.repId, (item) => ({
                      ...item,
                      timeSec: nextTime,
                      completed: nextTime !== null ? true : item.completed,
                    }));
                  }}
                />
              </label>
              <label className="inline-check">
                <input
                  type="checkbox"
                  aria-label={`${exercise.name} ${repLabel}未跑`}
                  checked={Boolean(rep.skipped)}
                  disabled={saving}
                  onChange={(event) => updateRep(rep.repId, (item) => ({
                    ...item,
                    skipped: event.target.checked,
                    completed: event.target.checked ? false : item.completed,
                  }))}
                />
                <span>未跑</span>
              </label>
              {exercise.reps.length > 1 && (
                <button
                  type="button"
                  className="subtle-button compact-btn"
                  aria-label={`移除 ${exercise.name} 第 ${idx + 1} 趟`}
                  disabled={saving}
                  onClick={() => removeRep(rep.repId)}
                >
                  移除
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="button-row">
        <button type="button" className="subtle-button" disabled={saving} onClick={addRep}>
          新增一趟（{exercise.name}）
        </button>
      </div>

      <label className="note-field">
        {exercise.name} 備註（選填）
        <input
          type="text"
          maxLength={500}
          value={exercise.note ?? ''}
          placeholder="例如：起跑節奏、鞋款或場地"
          onChange={(event) => {
            const val = event.target.value;
            const next = { ...exercise };
            if (val.trim()) next.note = val;
            else delete next.note;
            onChange(next);
          }}
        />
      </label>
    </article>
  );
}
