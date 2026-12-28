import { z } from 'zod';
import { isValidDateOnly } from './dateOnly';
import { MUSCLE_GROUPS, RUNNING_PHASES } from './types';
import type { Program, RunningProgram, StrengthProgram, TrainingType } from './types';

const nonBlank = (label: string) =>
  z.string({ error: `${label}必須是字串` }).refine((value) => value.trim().length > 0, {
    message: `${label}不可為空白`,
  });

export const dateOnlySchema = z.string({ error: '日期必須是字串' }).refine(isValidDateOnly, {
  message: '日期必須是實際存在的 YYYY-MM-DD',
});

export const setGroupSchema = z.strictObject({
  sets: z.number({ error: '組數必須是數字' }).int('組數必須是整數').positive('組數必須大於 0'),
  reps: z.number({ error: '次數必須是數字' }).int('次數必須是整數').positive('次數必須大於 0'),
  weightKg: z.number({ error: '重量必須是數字' }).finite('重量必須是有限數字').nonnegative('重量不可小於 0'),
});

export const plannedExerciseSchema = z.strictObject({
  exerciseId: nonBlank('動作 ID'),
  exerciseKey: nonBlank('動作種類 ID'),
  name: nonBlank('動作名稱'),
  primaryMuscle: z.enum(MUSCLE_GROUPS, { error: '主要肌群必須是系統支援的肌群分類之一' }),
  plannedGroups: z.array(setGroupSchema, { error: '原定組別必須是陣列' }).min(1, '至少需要一筆原定組別'),
  note: z.string({ error: '備註必須是字串' }).max(500, '備註不可超過 500 字').optional(),
});

export const plannedSessionSchema = z.strictObject({
  sessionId: nonBlank('訓練日 ID'),
  date: dateOnlySchema,
  title: nonBlank('訓練日標題'),
  exercises: z.array(plannedExerciseSchema, { error: '動作必須是陣列' }),
});

export const programMetadataSchema = z.strictObject({
  name: nonBlank('週期名稱'),
  goal: z.string({ error: '目標必須是字串' }),
});

const finiteNonNegative = (label: string) =>
  z.number({ error: `${label}必須是數字` }).finite(`${label}必須是有限數字`).nonnegative(`${label}不可小於 0`);

const numberOrRangeSchema = (label: string, max?: number) => {
  const numSchema = max === undefined
    ? finiteNonNegative(label)
    : finiteNonNegative(label).max(max, `${label}不可超過 ${max}`);
  const tupleSchema = z.tuple([numSchema, numSchema], { error: `${label}區間必須為 [下限, 上限]` })
    .refine(([min, upper]) => min <= upper, { message: `${label}區間下限不可大於上限` });
  return z.union([numSchema, tupleSchema], { error: `${label}必須是數字或 [下限, 上限] 區間` });
};

const restValueSchema = (label: string) =>
  z.union([
    numberOrRangeSchema(label),
    nonBlank(label),
  ], { error: `${label}必須是秒數、秒數區間或文字說明` });

const runningSegmentSchema = z.looseObject({
  distanceM: numberOrRangeSchema('分段距離'),
  targetTimeSec: numberOrRangeSchema('分段目標時間').optional(),
  restAfterSec: numberOrRangeSchema('段後休息').optional(),
  recovery: restValueSchema('分段恢復').optional(),
  notes: z.string({ error: '分段備註必須是字串' }).max(500, '備註不可超過 500 字').optional(),
});

export const runningPlannedGroupSchema = z.looseObject({
  sets: z.number({ error: '組數必須是數字' }).int('組數必須是整數').positive('組數必須大於 0'),
  reps: z.number({ error: '趟數必須是數字' }).int('趟數必須是整數').positive('趟數必須大於 0'),
  distanceM: numberOrRangeSchema('距離').optional(),
  durationSec: numberOrRangeSchema('時長').optional(),
  targetTimeSec: numberOrRangeSchema('目標秒數').optional(),
  effortPct: numberOrRangeSchema('出力百分比', 100).optional(),
  effortPctByRep: z.array(
    finiteNonNegative('逐趟出力').max(100, '逐趟出力不可超過 100'),
    { error: '逐趟出力必須是數字陣列' },
  ).min(1, '逐趟出力陣列不可為空').optional(),
  repRestSec: restValueSchema('趟休').optional(),
  setRestSec: restValueSchema('組休').optional(),
  recovery: restValueSchema('恢復方式').optional(),
  segments: z.array(runningSegmentSchema, { error: '分段必須是陣列' }).min(1, '分段陣列不可為空').optional(),
  notes: z.string({ error: '備註必須是字串' }).max(500, '備註不可超過 500 字').optional(),
}).superRefine((group, context) => {
  if (group.effortPctByRep && group.effortPctByRep.length !== group.reps) {
    context.addIssue({
      code: 'custom',
      path: ['effortPctByRep'],
      message: `逐趟出力長度（${group.effortPctByRep.length}）必須等於每組趟數（${group.reps}）`,
    });
  }
});

const runningSourceActualSegmentSchema = z.looseObject({
  distanceM: finiteNonNegative('實跑分段距離'),
  timeSec: finiteNonNegative('實跑分段秒數').nullable().optional(),
  restAfterSec: restValueSchema('實跑段休').optional(),
  completed: z.boolean({ error: '分段完成狀態必須是布林值' }).optional(),
  notes: z.string({ error: '實跑分段備註必須是字串' }).max(500, '備註不可超過 500 字').optional(),
});

const runningSourceActualSegmentRepSchema = z.looseObject({
  setIndex: z.number({ error: '組次必須是數字' }).int('組次必須是整數').positive('組次必須大於 0').optional(),
  repIndex: z.number({ error: '趟次必須是數字' }).int('趟次必須是整數').positive('趟次必須大於 0').optional(),
  restSec: restValueSchema('實跑組／趟休').optional(),
  skipped: z.boolean({ error: '未跑標記必須是布林值' }).optional(),
  segments: z.array(runningSourceActualSegmentSchema, { error: '分段實績必須是陣列' }).min(1, '分段實績至少需一段'),
  notes: z.string({ error: '備註必須是字串' }).max(500, '備註不可超過 500 字').optional(),
});

function validateActualCounts(
  actual: {
    sets?: number;
    reps?: number;
    timesSec?: readonly (number | null)[];
    segmentReps?: readonly unknown[];
  },
  context: z.RefinementCtx,
) {
  if (actual.timesSec !== undefined && actual.segmentReps !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['timesSec'],
      message: '同一動作實績不可同時填寫 timesSec 與 segmentReps，請擇一使用',
    });
    return;
  }
  if (actual.timesSec !== undefined) {
    if (actual.reps !== undefined) {
      const expected = (actual.sets ?? 1) * actual.reps;
      if (actual.timesSec.length !== expected) {
        context.addIssue({
          code: 'custom',
          path: ['timesSec'],
          message: `實跑秒數陣列長度（${actual.timesSec.length}）必須等於組數 × 趟數（${expected}）`,
        });
      }
    } else if (actual.sets !== undefined) {
      if (actual.timesSec.length === 0 || actual.timesSec.length % actual.sets !== 0) {
        context.addIssue({
          code: 'custom',
          path: ['timesSec'],
          message: `實跑秒數陣列長度（${actual.timesSec.length}）必須可被組數（${actual.sets}）整除且不為空`,
        });
      }
    }
  }
  if (actual.segmentReps !== undefined) {
    if (actual.sets !== undefined && actual.reps !== undefined) {
      const expected = actual.sets * actual.reps;
      if (actual.segmentReps.length !== expected) {
        context.addIssue({
          code: 'custom',
          path: ['segmentReps'],
          message: `分段實績陣列長度（${actual.segmentReps.length}）必須等於組數 × 趟數（${expected}）`,
        });
      }
    } else if (actual.sets !== undefined && actual.segmentReps.length % actual.sets !== 0) {
      context.addIssue({
        code: 'custom',
        path: ['segmentReps'],
        message: `分段實績陣列長度（${actual.segmentReps.length}）必須可被組數（${actual.sets}）整除`,
      });
    } else if (actual.reps !== undefined && actual.segmentReps.length !== actual.reps) {
      context.addIssue({
        code: 'custom',
        path: ['segmentReps'],
        message: `分段實績陣列長度（${actual.segmentReps.length}）必須等於趟數（${actual.reps}）`,
      });
    }
  }
}

export const runningSourceActualExerciseSchema = z.looseObject({
  exerciseId: nonBlank('實跑動作 ID'),
  distanceM: numberOrRangeSchema('實跑距離').optional(),
  sets: z.number({ error: '實跑組數必須是數字' }).int('實跑組數必須是整數').positive('實跑組數必須大於 0').optional(),
  reps: z.number({ error: '實跑趟數必須是數字' }).int('實跑趟數必須是整數').positive('實跑趟數必須大於 0').optional(),
  timesSec: z.array(finiteNonNegative('實跑秒數').nullable(), { error: '實跑秒數必須是數字或 null 陣列' }).optional(),
  repRestSec: restValueSchema('實跑趟休').optional(),
  setRestSec: restValueSchema('實跑組休').optional(),
  recovery: restValueSchema('實跑恢復').optional(),
  segmentReps: z.array(runningSourceActualSegmentRepSchema, { error: '分段實績必須是陣列' }).min(1, '分段實績不可為空').optional(),
  completed: z.boolean({ error: '完成狀態必須是布林值' }).optional(),
  notes: z.string({ error: '實跑備註必須是字串' }).max(1000, '實跑備註不可超過 1000 字').optional(),
}).superRefine((item, context) => {
  validateActualCounts(item, context);
});

export const runningSourceActualSchema = z.looseObject({
  exerciseId: nonBlank('實跑動作 ID').optional(),
  distanceM: numberOrRangeSchema('實跑距離').optional(),
  sets: z.number({ error: '實跑組數必須是數字' }).int('實跑組數必須是整數').positive('實跑組數必須大於 0').optional(),
  reps: z.number({ error: '實跑趟數必須是數字' }).int('實跑趟數必須是整數').positive('實跑趟數必須大於 0').optional(),
  timesSec: z.array(finiteNonNegative('實跑秒數').nullable(), { error: '實跑秒數必須是數字或 null 陣列' }).optional(),
  repRestSec: restValueSchema('實跑趟休').optional(),
  setRestSec: restValueSchema('實跑組休').optional(),
  recovery: restValueSchema('實跑恢復').optional(),
  segmentReps: z.array(runningSourceActualSegmentRepSchema, { error: '分段實績必須是陣列' }).min(1, '分段實績不可為空').optional(),
  exercises: z.array(runningSourceActualExerciseSchema, { error: '各動作實績必須是陣列' }).min(1, '各動作實績陣列不可為空').optional(),
  status: z.enum(['in_progress', 'completed'], { error: '課次實績狀態僅支援 in_progress 或 completed' }).optional(),
  notes: z.string({ error: '實跑備註必須是字串' }).max(1000, '實跑備註不可超過 1000 字').optional(),
}).superRefine((actual, context) => {
  validateActualCounts(actual, context);
  if (actual.exercises) {
    if (
      actual.exerciseId !== undefined
      || actual.distanceM !== undefined
      || actual.sets !== undefined
      || actual.reps !== undefined
      || actual.timesSec !== undefined
      || actual.segmentReps !== undefined
    ) {
      context.addIssue({
        code: 'custom',
        path: ['exercises'],
        message: '使用 actual.exercises 時不可同時在頂層填寫單動作實績欄位',
      });
    }
    const seenIds = new Set<string>();
    actual.exercises.forEach((entry, idx) => {
      if (seenIds.has(entry.exerciseId)) {
        context.addIssue({
          code: 'custom',
          path: ['exercises', idx, 'exerciseId'],
          message: '同一堂課的 actual.exercises 不可重複指定相同 exerciseId',
        });
      }
      seenIds.add(entry.exerciseId);
    });
  }
});

const runningPlannedExerciseSchema = z.looseObject({
  exerciseId: nonBlank('動作 ID'),
  exerciseKey: nonBlank('動作種類 ID'),
  name: nonBlank('動作名稱'),
  phase: z.enum(RUNNING_PHASES, { error: '跑動階段必須是系統支援的 phase 之一' }),
  plannedGroups: z.array(runningPlannedGroupSchema, { error: '原定組別必須是陣列' }).min(1, '至少需要一筆原定組別'),
  note: z.string({ error: '備註必須是字串' }).max(500, '備註不可超過 500 字').optional(),
  notes: z.string({ error: '備註必須是字串' }).max(500, '備註不可超過 500 字').optional(),
}).superRefine((exercise, context) => {
  if (exercise.phase === 'main') {
    exercise.plannedGroups.forEach((group, groupIndex) => {
      const hasDistance = group.distanceM !== undefined;
      const hasSegments = group.segments !== undefined && group.segments.length > 0;
      const hasDuration = group.durationSec !== undefined;
      if (!hasDistance && !hasSegments && !hasDuration) {
        context.addIssue({
          code: 'custom',
          path: ['plannedGroups', groupIndex],
          message: '主課表組別缺少可解析的距離、分段或時長定義，無法以零跑量處理',
        });
      }
    });
  }
});

const runningPlannedSessionSchema = z.looseObject({
  sessionId: nonBlank('訓練日 ID'),
  date: dateOnlySchema,
  title: nonBlank('訓練日標題'),
  category: nonBlank('跑課分類').optional(),
  maxDurationMin: z.number({ error: '時長上限必須是數字' }).finite('時長上限必須是有限數字').positive('時長上限必須大於 0').optional(),
  mainDistanceM: finiteNonNegative('宣告主跑量').optional(),
  mainDistanceSource: z.enum(['computed', 'declared'], { error: '跑量來源僅支援 computed 或 declared' }).optional(),
  actual: runningSourceActualSchema.optional(),
  exercises: z.array(runningPlannedExerciseSchema, { error: '動作必須是陣列' }),
});

const strengthProgramSchema = z.strictObject({
  schemaVersion: z.literal(1, { error: '僅支援 schemaVersion 1' }),
  programId: nonBlank('週期 ID'),
  cycleId: nonBlank('所屬週期 ID').optional(),
  trainingType: z.literal('strength', { error: '訓練類型必須是 strength' }).optional(),
  planRevision: z.number({ error: '計畫版本必須是數字' }).int('計畫版本必須是整數').positive('計畫版本必須大於 0').optional(),
  name: programMetadataSchema.shape.name,
  goal: programMetadataSchema.shape.goal,
  startDate: dateOnlySchema,
  endDate: dateOnlySchema,
  sessions: z.array(plannedSessionSchema, { error: '訓練日必須是陣列' }),
}).superRefine((program, context) => {
  validateProgramCommonRules(program, context);
});

const runningProgramSchema = z.looseObject({
  schemaVersion: z.literal(1, { error: '僅支援 schemaVersion 1' }),
  programId: nonBlank('週期 ID'),
  cycleId: nonBlank('所屬週期 ID').optional(),
  trainingType: z.literal('running', { error: '訓練類型必須是 running' }).optional(),
  planRevision: z.number({ error: '計畫版本必須是數字' }).int('計畫版本必須是整數').positive('計畫版本必須大於 0').optional(),
  name: programMetadataSchema.shape.name,
  goal: programMetadataSchema.shape.goal,
  startDate: dateOnlySchema,
  endDate: dateOnlySchema,
  missingPlanDates: z.array(dateOnlySchema, { error: '未確認日期必須是日期陣列' }).optional(),
  fieldNotes: z.array(z.string({ error: '欄位說明必須是字串' }), { error: '欄位說明必須是字串陣列' }).optional(),
  categoryOverrides: z.record(z.string(), nonBlank('分類名稱')).optional(),
  sessions: z.array(runningPlannedSessionSchema, { error: '訓練日必須是陣列' }),
}).superRefine((program, context) => {
  validateProgramCommonRules(program, context);
  const seenMissing = new Set<string>();
  program.missingPlanDates?.forEach((date, idx) => {
    if (isValidDateOnly(date) && isValidDateOnly(program.startDate) && isValidDateOnly(program.endDate)) {
      if (date < program.startDate || date > program.endDate) {
        context.addIssue({
          code: 'custom',
          path: ['missingPlanDates', idx],
          message: '未確認日期必須落在週期內',
        });
      }
    }
    if (seenMissing.has(date)) {
      context.addIssue({
        code: 'custom',
        path: ['missingPlanDates', idx],
        message: '未確認日期不可重複',
      });
    }
    seenMissing.add(date);
  });
});

function validateProgramCommonRules(
  program: {
    startDate: string;
    endDate: string;
    sessions: readonly { sessionId: string; date: string; exercises: readonly { exerciseId: string }[] }[];
  },
  context: z.RefinementCtx,
) {
  if (isValidDateOnly(program.startDate) && isValidDateOnly(program.endDate) && program.startDate > program.endDate) {
    context.addIssue({ code: 'custom', path: ['endDate'], message: '結束日期不可早於開始日期' });
  }

  const sessionIds = new Set<string>();
  program.sessions.forEach((session, sessionIndex) => {
    if (session.date < program.startDate || session.date > program.endDate) {
      context.addIssue({
        code: 'custom', path: ['sessions', sessionIndex, 'date'], message: '訓練日期必須落在週期內',
      });
    }
    if (sessionIds.has(session.sessionId)) {
      context.addIssue({
        code: 'custom', path: ['sessions', sessionIndex, 'sessionId'], message: '同一週期的訓練日 ID 不可重複',
      });
    }
    sessionIds.add(session.sessionId);

    const exerciseIds = new Set<string>();
    session.exercises.forEach((exercise, exerciseIndex) => {
      if (exerciseIds.has(exercise.exerciseId)) {
        context.addIssue({
          code: 'custom',
          path: ['sessions', sessionIndex, 'exercises', exerciseIndex, 'exerciseId'],
          message: '同一訓練日的動作 ID 不可重複',
        });
      }
      exerciseIds.add(exercise.exerciseId);
    });
  });
}

export type ProgramValidationError = Readonly<{ path: string; reason: string }>;
export type ProgramValidationResult =
  | Readonly<{ success: true; data: Program }>
  | Readonly<{ success: false; errors: readonly ProgramValidationError[] }>;

export type ValidateProgramOptions = Readonly<{
  knownTrainingType?: TrainingType;
}>;

function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((result, segment) => (
    typeof segment === 'number' ? `${result}[${segment}]` : `${result}.${String(segment)}`
  ), '$');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const RUNNING_GROUP_KEYS = [
  'distanceM',
  'durationSec',
  'targetTimeSec',
  'effortPct',
  'effortPctByRep',
  'repRestSec',
  'setRestSec',
  'recovery',
  'segments',
] as const;

const RUNNING_TOP_KEYS = ['missingPlanDates', 'fieldNotes', 'categoryOverrides'] as const;
const RUNNING_SESSION_KEYS = ['maxDurationMin', 'mainDistanceM', 'actual'] as const;

type StructuralSignals = Readonly<{
  hasStrengthSignals: boolean;
  hasRunningSignals: boolean;
  strengthPath?: string;
  runningPath?: string;
}>;

function inspectStructuralSignals(input: Record<string, unknown>): StructuralSignals {
  let hasStrengthSignals = false;
  let hasRunningSignals = false;
  let strengthPath: string | undefined;
  let runningPath: string | undefined;

  for (const key of RUNNING_TOP_KEYS) {
    if (key in input && input[key] !== undefined) {
      hasRunningSignals = true;
      runningPath ??= `$.${key}`;
    }
  }

  if (Array.isArray(input.sessions)) {
    input.sessions.forEach((session, sIdx) => {
      if (!isPlainRecord(session)) return;
      for (const key of RUNNING_SESSION_KEYS) {
        if (key in session && session[key] !== undefined) {
          hasRunningSignals = true;
          runningPath ??= `$.sessions[${sIdx}].${key}`;
        }
      }
      if (!Array.isArray(session.exercises)) return;
      session.exercises.forEach((exercise, eIdx) => {
        if (!isPlainRecord(exercise)) return;
        if ('primaryMuscle' in exercise && exercise.primaryMuscle !== undefined) {
          hasStrengthSignals = true;
          strengthPath ??= `$.sessions[${sIdx}].exercises[${eIdx}].primaryMuscle`;
        }
        if ('phase' in exercise && exercise.phase !== undefined) {
          hasRunningSignals = true;
          runningPath ??= `$.sessions[${sIdx}].exercises[${eIdx}].phase`;
        }
        if (!Array.isArray(exercise.plannedGroups)) return;
        exercise.plannedGroups.forEach((group, gIdx) => {
          if (!isPlainRecord(group)) return;
          if ('weightKg' in group && group.weightKg !== undefined) {
            hasStrengthSignals = true;
            strengthPath ??= `$.sessions[${sIdx}].exercises[${eIdx}].plannedGroups[${gIdx}].weightKg`;
          }
          for (const key of RUNNING_GROUP_KEYS) {
            if (key in group && group[key] !== undefined) {
              hasRunningSignals = true;
              runningPath ??= `$.sessions[${sIdx}].exercises[${eIdx}].plannedGroups[${gIdx}].${key}`;
            }
          }
        });
      });
    });
  }

  return { hasStrengthSignals, hasRunningSignals, strengthPath, runningPath };
}

function detectTrainingType(
  input: Record<string, unknown>,
  knownTrainingType?: TrainingType,
): { ok: true; trainingType: TrainingType } | { ok: false; errors: ProgramValidationError[] } {
  const explicit = input.trainingType;
  if (explicit !== undefined && explicit !== 'strength' && explicit !== 'running') {
    return {
      ok: false,
      errors: [{ path: '$.trainingType', reason: '不支援的訓練類型，僅支援 strength 或 running' }],
    };
  }

  const signals = inspectStructuralSignals(input);

  if (signals.hasStrengthSignals && signals.hasRunningSignals) {
    return {
      ok: false,
      errors: [{
        path: signals.runningPath ?? '$',
        reason: `課表類型矛盾：同時包含重訓欄位（${signals.strengthPath ?? 'primaryMuscle/weightKg'}）與跑動欄位（${signals.runningPath ?? 'phase/跑動處方'}）`,
      }],
    };
  }

  if (explicit === 'running') {
    if (signals.hasStrengthSignals) {
      return {
        ok: false,
        errors: [{
          path: signals.strengthPath ?? '$.trainingType',
          reason: '課表類型矛盾：trainingType 為 running，但包含重訓專屬欄位（primaryMuscle 或 weightKg）',
        }],
      };
    }
    return { ok: true, trainingType: 'running' };
  }

  if (explicit === 'strength') {
    if (signals.hasRunningSignals) {
      return {
        ok: false,
        errors: [{
          path: signals.runningPath ?? '$.trainingType',
          reason: '課表類型矛盾：trainingType 為 strength，但包含跑動專屬欄位（phase 或跑動處方）',
        }],
      };
    }
    return { ok: true, trainingType: 'strength' };
  }

  // No explicit trainingType: check known source relation first, then structure
  if (knownTrainingType === 'running' && signals.hasStrengthSignals) {
    return {
      ok: false,
      errors: [{
        path: signals.strengthPath ?? '$',
        reason: '課表類型矛盾：來源計畫已知為跑動課表，但新檔案包含重訓專屬欄位',
      }],
    };
  }
  if (knownTrainingType === 'strength' && signals.hasRunningSignals) {
    return {
      ok: false,
      errors: [{
        path: signals.runningPath ?? '$',
        reason: '課表類型矛盾：來源計畫已知為重訓課表，但新檔案包含跑動專屬欄位',
      }],
    };
  }

  if (signals.hasRunningSignals) return { ok: true, trainingType: 'running' };
  if (signals.hasStrengthSignals) return { ok: true, trainingType: 'strength' };
  return { ok: true, trainingType: knownTrainingType ?? 'strength' };
}

export function validateProgram(input: unknown, options?: ValidateProgramOptions): ProgramValidationResult {
  if (!isPlainRecord(input)) {
    return { success: false, errors: [{ path: '$', reason: '課表根層級必須是物件' }] };
  }

  if ('schemaVersion' in input && input.schemaVersion !== 1) {
    return { success: false, errors: [{ path: '$.schemaVersion', reason: '僅支援 schemaVersion 1' }] };
  }

  const detected = detectTrainingType(input, options?.knownTrainingType);
  if (!detected.ok) {
    return { success: false, errors: detected.errors };
  }

  if (detected.trainingType === 'running') {
    const result = runningProgramSchema.safeParse(input);
    if (result.success) {
      const normalized: RunningProgram = {
        ...result.data,
        trainingType: 'running',
      };
      return { success: true, data: normalized };
    }
    return {
      success: false,
      errors: result.error.issues.map((issue) => ({
        path: formatPath(issue.path),
        reason: issue.message,
      })),
    };
  }

  const result = strengthProgramSchema.safeParse(input);
  if (result.success) return { success: true, data: result.data as StrengthProgram };

  return {
    success: false,
    errors: result.error.issues.flatMap((issue): ProgramValidationError[] => (
      issue.code === 'unrecognized_keys'
        ? issue.keys.map((key) => ({ path: formatPath([...issue.path, key]), reason: '未支援的欄位' }))
        : [{ path: formatPath(issue.path), reason: issue.message }]
    )),
  };
}

export function parseProgramJson(jsonText: string, options?: ValidateProgramOptions): ProgramValidationResult {
  let input: unknown;
  try {
    input = JSON.parse(jsonText);
  } catch {
    return { success: false, errors: [{ path: '$', reason: 'JSON 格式錯誤' }] };
  }
  return validateProgram(input, options);
}
