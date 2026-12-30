import { addCalendarDays, getWeekRange } from '../../domain/dateOnly';
import {
  applyExerciseResolutions,
  buildExerciseResolutionPlan,
  type ExerciseResolutionDecision,
  type ExerciseResolutionPlan,
} from '../../domain/exerciseResolution';
import { compareProgramContent } from '../../domain/programs';
import { getPlannedSetsByMuscle } from '../../domain/progress';
import {
  checkSessionMainDistance,
  computeProgramPlannedMainDistance,
  isSameRunningSessionActual,
  mergeAndValidateRunningProgram,
  projectRunningSession,
  resolveSourceActualMapping,
  stableSourceActualId,
} from '../../domain/running';
import type { DistanceEstimate, MainDistanceCheck } from '../../domain/running';
import { parseProgramJson, validateProgram } from '../../domain/schemas';
import type { ProgramValidationError, ProgramValidationResult } from '../../domain/schemas';
import { getCycleId, getTrainingType, isRunningProgram } from '../../domain/types';
import type { DateOnly, Program, RunningProgram, TrainingType } from '../../domain/types';
import type { CycleSummary, ProgramApplyOptions, ProgramApplyResult, TrainingRepository } from '../../db/repository';

export type CycleCandidate = Readonly<{
  cycleId: string;
  name: string;
  startDate: DateOnly;
  endDate: DateOnly;
  exactDateMatch: boolean;
  dateCompatible: boolean;
}>;

export type SourceActualPreviewItem = Readonly<{
  sessionId: string;
  date: DateOnly;
  title: string;
  summary: string;
  hasConflict: boolean;
  alreadyImported: boolean;
  unmappedReason?: string;
}>;

export type ProgramPreviewDiff = Readonly<{
  status: 'new' | 'update' | 'unchanged' | 'conflict';
  addedSessions: readonly string[];
  updatedSessions: readonly string[];
  unchangedSessions: readonly string[];
  omittedExistingSessions: readonly string[];
  conflicts: readonly string[];
  warnings: readonly string[];
}>;

export type ProgramPreview = Readonly<{
  program: Program;
  trainingType: TrainingType;
  trainingDays: number;
  sessionCount: number;
  exerciseCount: number;
  weeklyTargets: readonly Readonly<{
    startDate: string;
    endDate: string;
    setsByMuscle: ReturnType<typeof getPlannedSetsByMuscle>;
  }>[];
  // Running-specific preview fields
  plannedMainDistance?: DistanceEstimate;
  missingPlanDatesCount: number;
  distanceChecks: readonly MainDistanceCheck[];
  sourceActuals: readonly SourceActualPreviewItem[];
  // Cycle association & diff
  recommendedCycleId: string | null;
  cycleCandidates: readonly CycleCandidate[];
  requiresCycleConfirmation: boolean;
  diff: ProgramPreviewDiff;
  // Strength cross-cycle Exercise Resolution plan (Phase 5)
  exerciseResolution?: ExerciseResolutionPlan;
}>;

export type ProgramImportConfirmation = Readonly<{
  cycleMode: 'join_existing' | 'create_new';
  targetCycleId?: string;
  importSourceActuals?: boolean;
  allowPlanUpdate?: boolean;
  resolveActualConflict?: 'keep_existing' | 'overwrite';
  overwriteActualSessionIds?: readonly string[];
  mainDistanceChoices?: Readonly<Record<string, 'computed' | 'declared'>>;
  exerciseDecisions?: ReadonlyMap<string, ExerciseResolutionDecision>;
}>;

function describeSourceActual(session: RunningProgram['sessions'][number]): string {
  const actual = session.actual;
  if (!actual) return '';
  if (actual.exercises && actual.exercises.length > 0) {
    return actual.exercises.map((item) => {
      const target = session.exercises.find((ex) => ex.exerciseId === item.exerciseId);
      const label = target ? target.name : `未對應動作(${item.exerciseId})`;
      if (item.segmentReps && item.segmentReps.length > 0) {
        const segDesc = item.segmentReps.map((sr) => (
          sr.segments.map((s) => `${s.distanceM}m${s.timeSec !== undefined && s.timeSec !== null ? `(${s.timeSec}秒)` : ''}`).join('＋')
        )).join(' / ');
        return `${label}：${segDesc}`;
      }
      const sets = item.sets ?? 1;
      const reps = item.reps ?? item.timesSec?.length ?? 0;
      const dist = typeof item.distanceM === 'number'
        ? `${item.distanceM}m`
        : (Array.isArray(item.distanceM) ? `${item.distanceM[0]}–${item.distanceM[1]}m` : '');
      const times = item.timesSec?.length
        ? `（${item.timesSec.map((t) => (t === null ? '未計時' : String(t))).join(' / ')} 秒）`
        : '';
      return `${label}：${sets} × ${reps}${dist ? ` × ${dist}` : ''}${times}`;
    }).join('；');
  }
  if (actual.segmentReps && actual.segmentReps.length > 0) {
    return actual.segmentReps.map((sr) => (
      sr.segments.map((s) => `${s.distanceM}m${s.timeSec !== undefined && s.timeSec !== null ? `(${s.timeSec}秒)` : ''}`).join('＋')
    )).join(' / ');
  }
  const sets = actual.sets ?? 1;
  const reps = actual.reps ?? actual.timesSec?.length ?? 0;
  const dist = typeof actual.distanceM === 'number'
    ? `${actual.distanceM}m`
    : (Array.isArray(actual.distanceM) ? `${actual.distanceM[0]}–${actual.distanceM[1]}m` : '未指定距離');
  const times = actual.timesSec?.length
    ? `（${actual.timesSec.map((t) => (t === null ? '未計時' : String(t))).join(' / ')} 秒）`
    : '';
  return `${sets} × ${reps} × ${dist}${times}`;
}

export function previewProgram(program: Program): ProgramPreview {
  const trainingType = getTrainingType(program);
  const trainingDays = new Set(program.sessions.map((session) => session.date)).size;
  const exerciseCount = program.sessions.reduce((sum, session) => sum + session.exercises.length, 0);
  const weeklyTargets = [];
  if (!isRunningProgram(program)) {
    for (let date = getWeekRange(program.startDate).startDate; date <= program.endDate; date = addCalendarDays(date, 7)) {
      const week = getWeekRange(date);
      weeklyTargets.push({ ...week, setsByMuscle: getPlannedSetsByMuscle(program, week) });
    }
  }

  const running = isRunningProgram(program) ? program : null;
  const distanceChecks = running ? running.sessions.map(checkSessionMainDistance) : [];
  const warnings: string[] = [];
  for (const check of distanceChecks) {
    if (check.mismatch && check.computed.kind === 'fixed') {
      warnings.push(`${check.date}（${check.title}）宣告主跑量 ${check.declaredMainDistanceM} m 與重算 ${check.computed.meters} m 不符，請確認採用值`);
    }
  }
  const sourceActuals: SourceActualPreviewItem[] = running
    ? running.sessions
      .filter((session) => session.actual !== undefined)
      .map((session) => {
        const mapping = resolveSourceActualMapping(session);
        if (mapping.unmappedReason) {
          warnings.push(`${session.date}（${session.title}）：${mapping.unmappedReason}`);
        }
        return {
          sessionId: session.sessionId,
          date: session.date,
          title: session.title,
          summary: describeSourceActual(session),
          hasConflict: false,
          alreadyImported: false,
          ...(mapping.unmappedReason ? { unmappedReason: mapping.unmappedReason } : {}),
        };
      })
    : [];

  return {
    program,
    trainingType,
    trainingDays,
    sessionCount: program.sessions.length,
    exerciseCount,
    weeklyTargets,
    ...(running ? { plannedMainDistance: computeProgramPlannedMainDistance(running) } : {}),
    missingPlanDatesCount: running?.missingPlanDates?.length ?? 0,
    distanceChecks,
    sourceActuals,
    recommendedCycleId: program.cycleId ?? null,
    cycleCandidates: [],
    requiresCycleConfirmation: false,
    diff: {
      status: 'new',
      addedSessions: program.sessions.map((s) => `${s.date} ${s.title}`),
      updatedSessions: [],
      unchangedSessions: [],
      omittedExistingSessions: [],
      conflicts: [],
      warnings,
    },
  };
}

export function previewProgramJson(text: string): ProgramValidationResult & { preview?: ProgramPreview } {
  const result = parseProgramJson(text);
  return result.success ? { ...result, preview: previewProgram(result.data) } : result;
}

function buildCycleCandidates(program: Program, cycles: readonly CycleSummary[]): {
  candidates: CycleCandidate[];
  recommendedCycleId: string | null;
  requiresConfirmation: boolean;
} {
  const candidates: CycleCandidate[] = cycles.map((cycle) => {
    const exactDateMatch = cycle.startDate === program.startDate && cycle.endDate === program.endDate;
    const overlaps = !(program.endDate < cycle.startDate || program.startDate > cycle.endDate);
    return {
      cycleId: cycle.cycleId,
      name: cycle.name,
      startDate: cycle.startDate,
      endDate: cycle.endDate,
      exactDateMatch,
      dateCompatible: overlaps,
    };
  });

  if (program.cycleId) {
    return { candidates, recommendedCycleId: program.cycleId, requiresConfirmation: false };
  }

  const exactMatches = candidates.filter((item) => item.exactDateMatch);
  if (exactMatches.length === 1) {
    return {
      candidates,
      recommendedCycleId: exactMatches[0].cycleId,
      requiresConfirmation: true,
    };
  }
  return {
    candidates,
    recommendedCycleId: null,
    requiresConfirmation: candidates.length > 0,
  };
}

export type AsyncPreviewResult =
  | Readonly<{ success: true; data: Program; preview: ProgramPreview }>
  | Readonly<{ success: false; errors: readonly ProgramValidationError[] }>;

export class ProgramService {
  constructor(private readonly repository: TrainingRepository) {}

  previewJson(text: string) { return previewProgramJson(text); }

  /** Full context-aware preview inspecting existing cycles, programs, and records. */
  async previewImportJson(text: string): Promise<AsyncPreviewResult> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return { success: false, errors: [{ path: '$', reason: 'JSON 格式錯誤' }] };
    }
    const rawProgramId = raw && typeof raw === 'object' && !Array.isArray(raw) && typeof (raw as Record<string, unknown>).programId === 'string'
      ? (raw as Record<string, unknown>).programId as string
      : undefined;
    const existingAll = await this.repository.listPrograms();
    const existingEntry = rawProgramId ? existingAll.find((item) => item.programId === rawProgramId) : undefined;

    // Phase 5: Build Exercise Resolution plan BEFORE strict schema validation so missing exerciseKeys can be resolved!
    const [library, storedMappings] = await Promise.all([
      this.repository.listEffectiveExerciseLibrary(),
      this.repository.listExerciseMappings(),
    ]);
    const mappings = storedMappings.map((entry) => entry.mapping);
    const resolutionPlan = buildExerciseResolutionPlan(raw, library, mappings);

    // Fill placeholder exerciseKeys ONLY for pre-validation when missing_key items exist so schema checks all other fields.
    let validationTarget: unknown = raw;
    if (resolutionPlan && resolutionPlan.items.some((item) => item.reason === 'missing_key')) {
      const cloned = structuredClone(raw) as Record<string, unknown>;
      if (Array.isArray(cloned.sessions)) {
        let placeholderSeq = 0;
        for (const session of cloned.sessions) {
          if (session && typeof session === 'object' && !Array.isArray(session) && Array.isArray((session as Record<string, unknown>).exercises)) {
            for (const ex of (session as Record<string, unknown>).exercises as unknown[]) {
              if (ex && typeof ex === 'object' && !Array.isArray(ex)) {
                const rec = ex as Record<string, unknown>;
                if (typeof rec.exerciseKey !== 'string' || !rec.exerciseKey.trim()) {
                  placeholderSeq += 1;
                  rec.exerciseKey = `__pending_key_${placeholderSeq}`;
                }
              }
            }
          }
        }
      }
      validationTarget = cloned;
    }

    const parsed = validateProgram(validationTarget, {
      knownTrainingType: existingEntry ? getTrainingType(existingEntry.program) : undefined,
    });
    if (!parsed.success) return parsed;

    const program = parsed.data;

    // P1: Preview shares the EXACT same merge + full validation logic as write!
    let mergedForPreview: Program = program;
    let retainedSessionLabels: string[] = [];
    if (existingEntry && isRunningProgram(existingEntry.program) && isRunningProgram(program)) {
      const existingRecords = await this.repository.listDailyRecords(
        existingEntry.program.programId,
        existingEntry.program.startDate,
        existingEntry.program.endDate,
      );
      const mergeResult = mergeAndValidateRunningProgram(
        existingEntry.program,
        program,
        existingRecords,
      );
      if (!mergeResult.success) {
        return { success: false, errors: mergeResult.errors };
      }
      mergedForPreview = mergeResult.merged;
      retainedSessionLabels = mergeResult.retainedSessions.map((s) => `${s.date} ${s.title}`);
    }

    const base = previewProgram(program);
    const cycles = await this.repository.listCycles();

    let recommendedCycleId: string | null = existingEntry ? getCycleId(existingEntry.program) : null;
    let cycleCandidates: readonly CycleCandidate[] = [];
    let requiresCycleConfirmation = false;

    if (!existingEntry) {
      const cycleInfo = buildCycleCandidates(program, cycles);
      recommendedCycleId = cycleInfo.recommendedCycleId;
      cycleCandidates = cycleInfo.candidates;
      requiresCycleConfirmation = cycleInfo.requiresConfirmation;
    }

    const warnings = [...base.diff.warnings];
    const conflicts: string[] = [];
    const addedSessions: string[] = [];
    const updatedSessions: string[] = [];
    const unchangedSessions: string[] = [];
    const omittedExistingSessions: string[] = [];
    let status: ProgramPreviewDiff['status'] = 'new';

    if (existingEntry) {
      const cmp = compareProgramContent(existingEntry.program, mergedForPreview);
      const prevMap = new Map(existingEntry.program.sessions.map((s) => [s.sessionId, s]));
      const nextMap = new Map(program.sessions.map((s) => [s.sessionId, s]));

      for (const session of program.sessions) {
        const prev = prevMap.get(session.sessionId);
        const label = `${session.date} ${session.title}`;
        if (!prev) {
          addedSessions.push(label);
        } else if (JSON.stringify(prev) === JSON.stringify(session)) {
          unchangedSessions.push(label);
        } else {
          updatedSessions.push(label);
        }
      }
      if (retainedSessionLabels.length > 0) {
        omittedExistingSessions.push(...retainedSessionLabels);
      } else {
        for (const prev of existingEntry.program.sessions) {
          if (!nextMap.has(prev.sessionId)) {
            omittedExistingSessions.push(`${prev.date} ${prev.title}`);
          }
        }
      }
      if (omittedExistingSessions.length > 0) {
        warnings.push(
          `新檔案缺少以下 ${omittedExistingSessions.length} 筆既有課次，匯入時將予以保留且不刪除既有紀錄與統計：${omittedExistingSessions.join('、')}`,
        );
      }

      if (cmp === 'duplicate') {
        status = 'unchanged';
      } else if (isRunningProgram(program)) {
        status = 'update';
      } else {
        status = 'conflict';
        conflicts.push('此 programId 已有不同重訓課表；請在 JSON 中使用新的 programId 後再匯入。');
      }
    } else {
      addedSessions.push(...program.sessions.map((s) => `${s.date} ${s.title}`));
    }

    // Inspect source actuals against existing daily records using exact session actual comparison
    const sourceActuals: SourceActualPreviewItem[] = [];
    if (isRunningProgram(program)) {
      for (const session of program.sessions) {
        if (!session.actual) continue;
        const mapping = resolveSourceActualMapping(session);
        const existingRec = await this.repository.getDailyRecord(program.programId, session.date);
        const actualId = stableSourceActualId(program.programId, session.sessionId);
        const matched = existingRec?.runningSessions?.find(
          (item) => item.importActualId === actualId || item.sessionId === session.sessionId,
        );
        const projected = projectRunningSession(program, session, { applySourceActual: true });
        const sameAsExisting = matched ? isSameRunningSessionActual(matched, projected) : false;
        const alreadyImported = Boolean(matched && sameAsExisting);
        const hasConflict = Boolean(matched && !sameAsExisting);
        if (hasConflict) {
          conflicts.push(`${session.date}（${session.title}）已有不同的實跑紀錄，預設保留現有值；如欲覆蓋請明確勾選確認。`);
        }
        sourceActuals.push({
          sessionId: session.sessionId,
          date: session.date,
          title: session.title,
          summary: describeSourceActual(session),
          hasConflict,
          alreadyImported,
          ...(mapping.unmappedReason ? { unmappedReason: mapping.unmappedReason } : {}),
        });
      }
    }

    if (cycleCandidates.filter((c) => c.exactDateMatch).length > 1) {
      warnings.push('有多個日期相符的既有週期，請明確選擇要加入的週期或建立新週期。');
    }

    return {
      success: true,
      data: program,
      preview: {
        ...base,
        sourceActuals,
        recommendedCycleId,
        cycleCandidates,
        requiresCycleConfirmation,
        diff: {
          status,
          addedSessions,
          updatedSessions,
          unchangedSessions,
          omittedExistingSessions,
          conflicts,
          warnings,
        },
        ...(resolutionPlan ? { exerciseResolution: resolutionPlan } : {}),
      },
    };
  }

  listPrograms() { return this.repository.listPrograms(); }
  listCycles() { return this.repository.listCycles(); }
  getActiveProgramId() { return this.repository.getActiveProgramId(); }
  setActiveProgramId(id: string) { return this.repository.setActiveProgramId(id); }
  getActiveCycleId() { return this.repository.getActiveCycleId(); }
  setActiveCycleId(cycleId: string) { return this.repository.setActiveCycleId(cycleId); }
  updateMetadata(id: string, metadata: Pick<Program, 'name' | 'goal'>) {
    return this.repository.updateProgramMetadata(id, metadata);
  }
  updateRunningCategoryOverride(programId: string, sessionId: string, category: string) {
    return this.repository.updateRunningCategoryOverride(programId, sessionId, category);
  }

  /** Backward-compatible confirmation helper (used by existing tests & simple strength imports). */
  async confirmImport(preview: ProgramPreview) {
    const result = await this.repository.importProgram(preview.program);
    if (result === 'conflict') return result;
    if (!await this.repository.getActiveProgramId()) await this.repository.setActiveProgramId(preview.program.programId);
    return result;
  }

  /** Full confirmation with cycle choice, Exercise Resolution, distance mismatch confirmation, actual handling & pre-import snapshot. */
  async confirmStructuredImport(
    preview: ProgramPreview,
    confirmation: ProgramImportConfirmation,
  ): Promise<ProgramApplyResult> {
    let programToApply = preview.program;
    let exerciseBatch: ProgramApplyOptions['exerciseResolution'] = undefined;

    // Phase 5: Apply confirmed Exercise Resolutions before formal schema validation & atomic persistence
    if (preview.exerciseResolution) {
      const library = await this.repository.listEffectiveExerciseLibrary();
      const decisions = confirmation.exerciseDecisions ?? new Map<string, ExerciseResolutionDecision>();
      const applied = applyExerciseResolutions(preview.exerciseResolution, decisions, library);
      const revalidated = validateProgram(applied.resolvedRawProgram);
      if (!revalidated.success) {
        const first = revalidated.errors[0];
        throw new Error(`動作比對後課表驗證失敗：${first?.path ?? '$'}：${first?.reason ?? ''}`);
      }
      programToApply = revalidated.data;
      if (
        applied.newExercises.length > 0
        || applied.reactivatedKeys.length > 0
        || applied.newMappings.length > 0
      ) {
        exerciseBatch = {
          newExercises: applied.newExercises,
          reactivatedKeys: applied.reactivatedKeys,
          newMappings: applied.newMappings,
        };
      }
    }

    // P2-1: Persist user-selected mainDistanceSource WITHOUT destroying original session.mainDistanceM!
    if (isRunningProgram(programToApply) && confirmation.mainDistanceChoices) {
      const updatedSessions = programToApply.sessions.map((session) => {
        const choice = confirmation.mainDistanceChoices?.[session.sessionId];
        if (!choice) return session;
        return { ...session, mainDistanceSource: choice };
      });
      programToApply = { ...programToApply, sessions: updatedSessions };
    }

    const cycleId = confirmation.cycleMode === 'join_existing' && confirmation.targetCycleId
      ? confirmation.targetCycleId
      : (preview.program.cycleId ?? preview.program.programId);

    const options: ProgramApplyOptions = {
      cycleId,
      importSourceActuals: confirmation.importSourceActuals ?? true,
      allowPlanUpdate: confirmation.allowPlanUpdate ?? isRunningProgram(programToApply),
      resolveActualConflict: confirmation.resolveActualConflict ?? 'keep_existing',
      ...(confirmation.overwriteActualSessionIds !== undefined
        ? { overwriteActualSessionIds: confirmation.overwriteActualSessionIds }
        : {}),
      ...(exerciseBatch ? { exerciseResolution: exerciseBatch } : {}),
    };

    const result = await this.repository.applyProgramImport(programToApply, options);
    if (result.status !== 'conflict') {
      const activeCycle = await this.repository.getActiveCycleId();
      if (!activeCycle) {
        await this.repository.setActiveCycleId(getCycleId(result.program));
      }
    }
    return result;
  }
}
