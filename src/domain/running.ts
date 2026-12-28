import { isDateWithinRange } from './dateOnly';
import type { DateRange } from './dateOnly';
import { plannedInstanceId } from './programs';
import type {
  DailyRecord,
  DateOnly,
  NumberOrRange,
  RestValue,
  RunningActualRep,
  RunningActualSegment,
  RunningExerciseRecord,
  RunningPlannedExercise,
  RunningPlannedGroup,
  RunningPlannedSession,
  RunningProgram,
  RunningSessionRecord,
  RunningSourceActual,
} from './types';

export type DistanceEstimate =
  | Readonly<{ kind: 'fixed'; meters: number }>
  | Readonly<{ kind: 'range'; minMeters: number; maxMeters: number }>
  | Readonly<{ kind: 'indeterminate' }>;

export type MainDistanceCheck = Readonly<{
  sessionId: string;
  date: DateOnly;
  title: string;
  declaredMainDistanceM?: number;
  computed: DistanceEstimate;
  mismatch: boolean;
}>;

export type RunningCategorySubtotal = Readonly<{
  category: string;
  plannedSessions: number;
  completedSessions: number;
  plannedMainDistanceM: number;
  actualMainDistanceM: number;
  hasIndeterminatePlan: boolean;
}>;

export type RunningTimingStat = Readonly<{
  key: string;
  exerciseKey: string;
  label: string;
  distanceM: number;
  segmentIndex?: number;
  count: number;
  fastestSec: number;
  averageSec: number;
  targetRange?: readonly [number, number];
  onTargetCount?: number;
}>;

export type WeeklyRunningStats = Readonly<{
  plannedSessions: number;
  completedSessions: number;
  plannedMainDistanceM: number;
  actualMainDistanceM: number;
  hasIndeterminatePlan: boolean;
  unplannedSessions: number;
  unplannedCompletedSessions: number;
  unplannedActualDistanceM: number;
  categories: readonly RunningCategorySubtotal[];
  timings: readonly RunningTimingStat[];
}>;

function addEstimate(a: DistanceEstimate, b: DistanceEstimate): DistanceEstimate {
  if (a.kind === 'indeterminate' || b.kind === 'indeterminate') return { kind: 'indeterminate' };
  if (a.kind === 'fixed' && b.kind === 'fixed') return { kind: 'fixed', meters: a.meters + b.meters };
  const aMin = a.kind === 'fixed' ? a.meters : a.minMeters;
  const aMax = a.kind === 'fixed' ? a.meters : a.maxMeters;
  const bMin = b.kind === 'fixed' ? b.meters : b.minMeters;
  const bMax = b.kind === 'fixed' ? b.meters : b.maxMeters;
  return { kind: 'range', minMeters: aMin + bMin, maxMeters: aMax + bMax };
}

function scaleEstimate(value: DistanceEstimate, factor: number): DistanceEstimate {
  if (value.kind === 'indeterminate') return value;
  if (value.kind === 'fixed') return { kind: 'fixed', meters: value.meters * factor };
  return { kind: 'range', minMeters: value.minMeters * factor, maxMeters: value.maxMeters * factor };
}

function fromNumberOrRange(value: NumberOrRange): DistanceEstimate {
  if (typeof value === 'number') return { kind: 'fixed', meters: value };
  if (value[0] === value[1]) return { kind: 'fixed', meters: value[0] };
  return { kind: 'range', minMeters: value[0], maxMeters: value[1] };
}

/** Calculate the distance of a single running planned group (segments take precedence; never double-count parent). */
export function computeGroupPlannedDistance(group: RunningPlannedGroup): DistanceEstimate {
  const totalReps = group.sets * group.reps;
  if (group.segments && group.segments.length > 0) {
    let perRep: DistanceEstimate = { kind: 'fixed', meters: 0 };
    for (const seg of group.segments) {
      perRep = addEstimate(perRep, fromNumberOrRange(seg.distanceM));
    }
    return scaleEstimate(perRep, totalReps);
  }
  if (group.distanceM !== undefined) {
    return scaleEstimate(fromNumberOrRange(group.distanceM), totalReps);
  }
  return { kind: 'indeterminate' };
}

/** Only exercises with phase === 'main' count toward planned main running distance. */
export function computeSessionPlannedMainDistance(session: RunningPlannedSession): DistanceEstimate {
  const mainExercises = session.exercises.filter((exercise) => exercise.phase === 'main');
  if (mainExercises.length === 0) return { kind: 'fixed', meters: 0 };
  let total: DistanceEstimate = { kind: 'fixed', meters: 0 };
  for (const exercise of mainExercises) {
    for (const group of exercise.plannedGroups) {
      total = addEstimate(total, computeGroupPlannedDistance(group));
    }
  }
  return total;
}

/** Compare computed main distance with declared mainDistanceM for import preview warnings. */
export function checkSessionMainDistance(session: RunningPlannedSession): MainDistanceCheck {
  const computed = computeSessionPlannedMainDistance(session);
  const mismatch = session.mainDistanceM !== undefined
    && computed.kind === 'fixed'
    && Math.abs(computed.meters - session.mainDistanceM) > 1e-6;
  return {
    sessionId: session.sessionId,
    date: session.date,
    title: session.title,
    declaredMainDistanceM: session.mainDistanceM,
    computed,
    mismatch,
  };
}

/** Total planned main distance across the entire running program (uses fixed computed distance, falling back to declared). */
export function computeProgramPlannedMainDistance(program: RunningProgram): DistanceEstimate {
  let total: DistanceEstimate = { kind: 'fixed', meters: 0 };
  for (const session of program.sessions) {
    const computed = computeSessionPlannedMainDistance(session);
    if (computed.kind === 'fixed') {
      total = addEstimate(total, computed);
    } else if (session.mainDistanceM !== undefined) {
      total = addEstimate(total, { kind: 'fixed', meters: session.mainDistanceM });
    } else {
      total = addEstimate(total, computed);
    }
  }
  return total;
}

/** Effective planned main distance number for a session (if fixed or declared). */
export function getEffectiveSessionPlannedMainDistance(session: RunningPlannedSession): number | null {
  const computed = computeSessionPlannedMainDistance(session);
  if (computed.kind === 'fixed') return computed.meters;
  return session.mainDistanceM ?? null;
}

/** Derive running session category without hardcoding weekdays. */
export function resolveRunningCategory(
  session: Pick<RunningPlannedSession, 'sessionId' | 'title' | 'category'>,
  program?: Pick<RunningProgram, 'categoryOverrides'>,
  recordCategory?: string,
): string {
  const explicit = recordCategory?.trim()
    || program?.categoryOverrides?.[session.sessionId]?.trim()
    || session.category?.trim();
  if (explicit) return explicit;
  const runPrefix = /^(Run\s+[A-Za-z0-9]+)/i.exec(session.title.trim());
  if (runPrefix) return runPrefix[1];
  return '未分類';
}

export function stableSourceActualId(programId: string, sessionId: string): string {
  return `source-actual:${JSON.stringify([programId, sessionId])}`;
}

export function plannedRunningSessionRecordId(programId: string, sessionId: string): string {
  return `run-session:${JSON.stringify([programId, sessionId])}`;
}

function buildRepsFromPlannedExercise(exercise: RunningPlannedExercise): RunningActualRep[] {
  const reps: RunningActualRep[] = [];
  let globalSetIndex = 0;
  exercise.plannedGroups.forEach((group, groupIndex) => {
    for (let s = 1; s <= group.sets; s += 1) {
      globalSetIndex += 1;
      for (let r = 1; r <= group.reps; r += 1) {
        const isLastRepOfSet = r === group.reps;
        const isLastSet = s === group.sets && groupIndex === exercise.plannedGroups.length - 1;
        // Set rest replaces rep rest at set boundaries; no rest added after final rep
        let restSec: RestValue | null = null;
        if (!isLastRepOfSet) {
          restSec = group.repRestSec ?? group.recovery ?? null;
        } else if (!isLastSet) {
          restSec = group.setRestSec ?? group.repRestSec ?? group.recovery ?? null;
        }
        const segments: RunningActualSegment[] | undefined = group.segments
          ? group.segments.map((seg, segIdx) => ({
            segmentIndex: segIdx,
            distanceM: typeof seg.distanceM === 'number' ? seg.distanceM : null,
            timeSec: null,
            restAfterSec: seg.restAfterSec ?? seg.recovery ?? null,
            completed: false,
            ...(seg.notes ? { notes: seg.notes } : {}),
          }))
          : undefined;
        reps.push({
          repId: `g${groupIndex + 1}-s${s}-r${r}`,
          setIndex: globalSetIndex,
          repIndex: r,
          distanceM: segments ? null : (typeof group.distanceM === 'number' ? group.distanceM : null),
          timeSec: null,
          restSec,
          completed: false,
          ...(segments ? { segments } : {}),
        });
      }
    }
  });
  return reps;
}

function buildRepsFromSourceActual(actual: RunningSourceActual): RunningActualRep[] {
  const sets = actual.sets ?? 1;
  const repsPerSet = actual.reps ?? actual.timesSec?.length ?? 0;
  const times = actual.timesSec ?? [];
  const distanceM = typeof actual.distanceM === 'number' ? actual.distanceM : null;
  const result: RunningActualRep[] = [];
  let timeCursor = 0;
  for (let s = 1; s <= sets; s += 1) {
    for (let r = 1; r <= repsPerSet; r += 1) {
      const isLastRepOfSet = r === repsPerSet;
      const isLastSet = s === sets;
      const timeSec = timeCursor < times.length ? times[timeCursor] : null;
      timeCursor += 1;
      let restSec: RestValue | null = null;
      if (!isLastRepOfSet) {
        restSec = actual.repRestSec ?? actual.recovery ?? null;
      } else if (!isLastSet) {
        restSec = actual.setRestSec ?? actual.repRestSec ?? actual.recovery ?? null;
      }
      result.push({
        repId: `actual-s${s}-r${r}`,
        setIndex: s,
        repIndex: r,
        distanceM,
        timeSec,
        restSec,
        completed: true,
      });
    }
  }
  return result;
}

function doesActualMatchMainPlan(actual: RunningSourceActual, mainExercise: RunningPlannedExercise): boolean {
  if (mainExercise.plannedGroups.length !== 1) return false;
  const group = mainExercise.plannedGroups[0];
  if (group.segments && group.segments.length > 0) return false;
  const plannedDistance = typeof group.distanceM === 'number' ? group.distanceM : null;
  const actualDistance = typeof actual.distanceM === 'number' ? actual.distanceM : null;
  return group.sets === (actual.sets ?? 1)
    && group.reps === (actual.reps ?? actual.timesSec?.length ?? 0)
    && plannedDistance === actualDistance;
}

/** Project a planned running session into a fresh editable RunningSessionRecord (with optional source actual applied). */
export function projectRunningSession(
  program: RunningProgram,
  session: RunningPlannedSession,
  options?: { applySourceActual?: boolean; now?: Date },
): RunningSessionRecord {
  const applyActual = options?.applySourceActual ?? false;
  const nowIso = (options?.now ?? new Date()).toISOString();
  const mainExercises = session.exercises.filter((exercise) => exercise.phase === 'main');
  const hasSourceActual = applyActual && session.actual !== undefined;
  const targetMainExerciseId = hasSourceActual && mainExercises.length === 1 ? mainExercises[0].exerciseId : null;

  const exercises: RunningExerciseRecord[] = session.exercises.map((exercise) => {
    const note = (exercise.note ?? exercise.notes)?.trim();
    const useActual = targetMainExerciseId !== null && exercise.exerciseId === targetMainExerciseId && session.actual !== undefined;
    const reps = useActual
      ? buildRepsFromSourceActual(session.actual!)
      : (exercise.phase === 'main' ? buildRepsFromPlannedExercise(exercise) : []);
    return {
      instanceId: plannedInstanceId(session.sessionId, exercise.exerciseId),
      source: 'planned',
      exerciseKey: exercise.exerciseKey,
      name: exercise.name,
      phase: exercise.phase,
      completed: useActual ? reps.some((rep) => rep.completed) : false,
      reps,
      plannedGroupsSnapshot: structuredClone(exercise.plannedGroups),
      ...(note ? { note } : {}),
    };
  });

  const actualMatchesPlan = hasSourceActual && mainExercises.length === 1
    ? doesActualMatchMainPlan(session.actual!, mainExercises[0])
    : false;

  return {
    recordId: plannedRunningSessionRecordId(program.programId, session.sessionId),
    source: 'planned',
    sessionId: session.sessionId,
    planRevision: program.planRevision ?? 1,
    ...(hasSourceActual ? { importActualId: stableSourceActualId(program.programId, session.sessionId) } : {}),
    title: session.title,
    category: resolveRunningCategory(session, program),
    status: hasSourceActual ? 'completed' : 'in_progress',
    plannedMainDistanceM: getEffectiveSessionPlannedMainDistance(session),
    exercises,
    ...(hasSourceActual ? {
      rawActual: structuredClone(session.actual),
      rawActualMatchesPlan: actualMatchesPlan,
      ...(session.actual?.notes?.trim() ? { note: session.actual.notes.trim() } : {}),
    } : {}),
    updatedAt: nowIso,
  };
}

/** Compute completed main running distance for a single RunningSessionRecord. */
export function computeRunningSessionActualDistance(session: RunningSessionRecord): number {
  let total = 0;
  for (const exercise of session.exercises) {
    if (exercise.phase !== 'main' || exercise.removedFromDay) continue;
    for (const rep of exercise.reps) {
      if (rep.skipped) continue;
      if (rep.segments && rep.segments.length > 0) {
        for (const seg of rep.segments) {
          if (seg.completed && seg.distanceM !== null && Number.isFinite(seg.distanceM) && seg.distanceM > 0) {
            total += seg.distanceM;
          }
        }
      } else if (rep.completed && rep.distanceM !== null && Number.isFinite(rep.distanceM) && rep.distanceM > 0) {
        total += rep.distanceM;
      }
    }
  }
  return total;
}

function toRangeTuple(value: NumberOrRange | undefined): readonly [number, number] | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'number' ? [value, value] : [value[0], value[1]];
}

/** Aggregate weekly running stats across one or more running programs in a cycle. */
export function getWeeklyRunningStats(
  programs: readonly RunningProgram[],
  records: readonly DailyRecord[],
  week: DateRange,
): WeeklyRunningStats {
  const categoryMap = new Map<string, {
    plannedSessions: number;
    completedSessions: number;
    plannedMainDistanceM: number;
    actualMainDistanceM: number;
    hasIndeterminatePlan: boolean;
  }>();

  const ensureCategory = (category: string) => {
    let entry = categoryMap.get(category);
    if (!entry) {
      entry = {
        plannedSessions: 0,
        completedSessions: 0,
        plannedMainDistanceM: 0,
        actualMainDistanceM: 0,
        hasIndeterminatePlan: false,
      };
      categoryMap.set(category, entry);
    }
    return entry;
  };

  // Index records by (programId, sessionId) and also collect unplanned sessions
  const recordSessionsByPlannedKey = new Map<string, RunningSessionRecord>();
  const unplannedSessions: RunningSessionRecord[] = [];
  const allWeekSessionRecords: { program: RunningProgram; session: RunningSessionRecord; plannedSession?: RunningPlannedSession }[] = [];
  const programMap = new Map(programs.map((program) => [program.programId, program]));

  for (const record of records) {
    const program = programMap.get(record.programId);
    if (!program) continue;
    if (!isDateWithinRange(record.date, week) || !isDateWithinRange(record.date, program)) continue;
    for (const sessionRecord of record.runningSessions ?? []) {
      if (sessionRecord.source === 'planned' && sessionRecord.sessionId) {
        recordSessionsByPlannedKey.set(`${record.programId}::${sessionRecord.sessionId}`, sessionRecord);
      } else {
        unplannedSessions.push(sessionRecord);
      }
      const plannedSession = sessionRecord.sessionId
        ? program.sessions.find((item) => item.sessionId === sessionRecord.sessionId)
        : undefined;
      allWeekSessionRecords.push({ program, session: sessionRecord, plannedSession });
    }
  }

  let plannedSessions = 0;
  let completedSessions = 0;
  let plannedMainDistanceM = 0;
  let actualMainDistanceM = 0;
  let hasIndeterminatePlan = false;

  for (const program of programs) {
    for (const session of program.sessions) {
      if (!isDateWithinRange(session.date, week)) continue;
      const recordSession = recordSessionsByPlannedKey.get(`${program.programId}::${session.sessionId}`);
      const category = resolveRunningCategory(session, program, recordSession?.category);
      const bucket = ensureCategory(category);
      plannedSessions += 1;
      bucket.plannedSessions += 1;

      const est = computeSessionPlannedMainDistance(session);
      if (est.kind === 'fixed') {
        plannedMainDistanceM += est.meters;
        bucket.plannedMainDistanceM += est.meters;
      } else if (session.mainDistanceM !== undefined) {
        plannedMainDistanceM += session.mainDistanceM;
        bucket.plannedMainDistanceM += session.mainDistanceM;
      } else {
        hasIndeterminatePlan = true;
        bucket.hasIndeterminatePlan = true;
      }

      if (recordSession) {
        const actualDist = computeRunningSessionActualDistance(recordSession);
        actualMainDistanceM += actualDist;
        bucket.actualMainDistanceM += actualDist;
        if (recordSession.status === 'completed') {
          completedSessions += 1;
          bucket.completedSessions += 1;
        }
      }
    }
  }

  let unplannedCompletedSessions = 0;
  let unplannedActualDistanceM = 0;
  for (const sessionRecord of unplannedSessions) {
    if (sessionRecord.status === 'completed') unplannedCompletedSessions += 1;
    unplannedActualDistanceM += computeRunningSessionActualDistance(sessionRecord);
  }

  // Timing statistics: group by (exerciseKey, distanceM, segmentIndex) — never mix distances or segments
  const timingBuckets = new Map<string, {
    exerciseKey: string;
    label: string;
    distanceM: number;
    segmentIndex?: number;
    times: number[];
    targetRange?: readonly [number, number];
    onTargetCount: number;
  }>();

  for (const { session, plannedSession } of allWeekSessionRecords) {
    for (const exercise of session.exercises) {
      if (exercise.phase !== 'main' || exercise.removedFromDay) continue;
      const plannedExercise = plannedSession?.exercises.find(
        (item) => plannedInstanceId(plannedSession.sessionId, item.exerciseId) === exercise.instanceId,
      );
      const groups = exercise.plannedGroupsSnapshot ?? plannedExercise?.plannedGroups ?? [];
      const firstGroup = groups[0];

      for (const rep of exercise.reps) {
        if (rep.skipped) continue;
        if (rep.segments && rep.segments.length > 0) {
          for (const seg of rep.segments) {
            if (!seg.completed || seg.timeSec === null || seg.distanceM === null) continue;
            const targetRange = toRangeTuple(firstGroup?.segments?.[seg.segmentIndex]?.targetTimeSec);
            const key = `${exercise.exerciseKey}::seg:${seg.segmentIndex}::${seg.distanceM}`;
            let bucket = timingBuckets.get(key);
            if (!bucket) {
              bucket = {
                exerciseKey: exercise.exerciseKey,
                label: `${exercise.name} 第 ${seg.segmentIndex + 1} 段（${seg.distanceM}m）`,
                distanceM: seg.distanceM,
                segmentIndex: seg.segmentIndex,
                times: [],
                targetRange,
                onTargetCount: 0,
              };
              timingBuckets.set(key, bucket);
            }
            bucket.times.push(seg.timeSec);
            if (targetRange && seg.timeSec >= targetRange[0] && seg.timeSec <= targetRange[1]) {
              bucket.onTargetCount += 1;
            }
          }
        } else if (rep.completed && rep.timeSec !== null && rep.distanceM !== null) {
          const targetRange = toRangeTuple(firstGroup?.targetTimeSec);
          const key = `${exercise.exerciseKey}::rep::${rep.distanceM}`;
          let bucket = timingBuckets.get(key);
          if (!bucket) {
            bucket = {
              exerciseKey: exercise.exerciseKey,
              label: `${exercise.name}（${rep.distanceM}m）`,
              distanceM: rep.distanceM,
              times: [],
              targetRange,
              onTargetCount: 0,
            };
            timingBuckets.set(key, bucket);
          }
          bucket.times.push(rep.timeSec);
          if (targetRange && rep.timeSec >= targetRange[0] && rep.timeSec <= targetRange[1]) {
            bucket.onTargetCount += 1;
          }
        }
      }
    }
  }

  const timings: RunningTimingStat[] = Array.from(timingBuckets.entries()).map(([key, bucket]) => {
    const sum = bucket.times.reduce((acc, value) => acc + value, 0);
    return {
      key,
      exerciseKey: bucket.exerciseKey,
      label: bucket.label,
      distanceM: bucket.distanceM,
      ...(bucket.segmentIndex !== undefined ? { segmentIndex: bucket.segmentIndex } : {}),
      count: bucket.times.length,
      fastestSec: Math.min(...bucket.times),
      averageSec: Number((sum / bucket.times.length).toFixed(2)),
      ...(bucket.targetRange ? { targetRange: bucket.targetRange, onTargetCount: bucket.onTargetCount } : {}),
    };
  });

  const categories: RunningCategorySubtotal[] = Array.from(categoryMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([category, data]) => ({ category, ...data }));

  return {
    plannedSessions,
    completedSessions,
    plannedMainDistanceM,
    actualMainDistanceM,
    hasIndeterminatePlan,
    unplannedSessions: unplannedSessions.length,
    unplannedCompletedSessions,
    unplannedActualDistanceM,
    categories,
    timings,
  };
}

export function formatNumberOrRange(value: NumberOrRange, unit: string): string {
  return typeof value === 'number' ? `${value} ${unit}` : `${value[0]}–${value[1]} ${unit}`;
}

export function formatRestValue(value: RestValue): string {
  if (typeof value === 'string') return value;
  const formatSec = (sec: number) => {
    if (sec >= 60 && sec % 60 === 0) return `${sec / 60} 分`;
    if (sec > 60) return `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
    return `${sec} 秒`;
  };
  if (typeof value === 'number') return formatSec(value);
  return `${formatSec(value[0])}–${formatSec(value[1])}`;
}
