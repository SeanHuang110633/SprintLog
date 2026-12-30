import { z } from 'zod';
import { isDateWithinRange } from '../../domain/dateOnly';
import { plannedInstanceId } from '../../domain/programs';
import {
  dateOnlySchema,
  runningPlannedGroupSchema,
  runningSourceActualSchema,
  setGroupSchema,
  validateProgram,
} from '../../domain/schemas';
import { isRunningProgram, MUSCLE_GROUPS, RUNNING_PHASES } from '../../domain/types';
import type {
  DailyRecord,
  ExerciseDefinition,
  ExerciseKeyMapping,
  Program,
  RunningSessionRecord,
} from '../../domain/types';

export type BackupFormatVersions = Readonly<{
  program: number;
  backup: number;
  dailyRecord: number;
  exerciseLibrary: number;
}>;

export type BackupData = Readonly<{
  schemaVersion: 1;
  formatVersions?: BackupFormatVersions;
  exportedAt: string;
  activeProgramId: string | null;
  activeCycleId?: string | null;
  programs: readonly Program[];
  dailyRecords: readonly DailyRecord[];
  exercises?: readonly ExerciseDefinition[];
  exerciseMappings?: readonly ExerciseKeyMapping[];
}>;

export type BackupError = Readonly<{ path: string; reason: string }>;
export type BackupParseResult =
  | Readonly<{ success: true; data: BackupData }>
  | Readonly<{ success: false; errors: readonly BackupError[] }>;

const nonBlank = z.string().refine((value) => value.trim().length > 0, '不可空白');
const finiteNonNeg = z.number().finite().nonnegative();
const numberOrRange = z.union([
  finiteNonNeg,
  z.tuple([finiteNonNeg, finiteNonNeg]).refine(([a, b]) => a <= b, '區間下限不可大於上限'),
]);
const restValue = z.union([numberOrRange, nonBlank]);

const actualSetSchema = z.looseObject({
  setId: nonBlank,
  setIndex: z.number().int().positive(),
  weightKg: finiteNonNeg,
  reps: z.number().int().positive(),
  completed: z.boolean(),
  rpe: z.number().finite().min(1).max(10).optional(),
  rir: z.number().finite().min(0).max(10).optional(),
  restSec: finiteNonNeg.optional(),
  note: z.string().max(200).optional(),
  completedAt: z.string().optional(),
});

const plannedExerciseSnapshotSchema = z.looseObject({
  exerciseKey: nonBlank,
  name: nonBlank,
  primaryMuscle: z.enum(MUSCLE_GROUPS),
  plannedGroups: z.array(setGroupSchema),
  note: z.string().max(500).optional(),
});

const exerciseSchema = z.strictObject({
  instanceId: nonBlank,
  source: z.enum(['planned', 'custom']),
  exerciseKey: nonBlank,
  name: nonBlank,
  primaryMuscle: z.enum(MUSCLE_GROUPS),
  actualGroups: z.array(setGroupSchema),
  actualSets: z.array(actualSetSchema).optional(),
  plannedSnapshot: plannedExerciseSnapshotSchema.optional(),
  replacedFromInstanceId: nonBlank.optional(),
  legacyGroupsOrderUnknown: z.boolean().optional(),
  completed: z.boolean(),
  removedFromDay: z.boolean().optional(),
  note: z.string().max(500, '備註不可超過 500 字').optional(),
});

export const exerciseDefinitionSchema = z.looseObject({
  exerciseKey: nonBlank,
  name: nonBlank,
  englishName: z.string().max(200).optional(),
  primaryMuscle: z.enum(MUSCLE_GROUPS),
  secondaryMuscles: z.array(z.enum(MUSCLE_GROUPS)).optional(),
  equipment: z.string().max(100).optional(),
  aliases: z.array(z.string()),
  isCustom: z.boolean(),
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  revision: z.number().int().positive(),
});

export const exerciseMappingSchema = z.looseObject({
  sourceKey: nonBlank,
  targetExerciseKey: nonBlank,
  sourceName: z.string().max(200).optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  revision: z.number().int().positive(),
});

const formatVersionsSchema = z.strictObject({
  program: z.number().int().positive(),
  backup: z.number().int().positive(),
  dailyRecord: z.number().int().positive(),
  exerciseLibrary: z.number().int().positive(),
});

const runningActualSegmentSchema = z.looseObject({
  segmentIndex: z.number().int().nonnegative(),
  distanceM: finiteNonNeg.nullable(),
  timeSec: finiteNonNeg.nullable(),
  restAfterSec: restValue.nullable().optional(),
  completed: z.boolean(),
  notes: z.string().max(500, '備註不可超過 500 字').optional(),
});

const runningActualRepSchema = z.looseObject({
  repId: nonBlank,
  setIndex: z.number().int().positive(),
  repIndex: z.number().int().positive(),
  distanceM: finiteNonNeg.nullable(),
  timeSec: finiteNonNeg.nullable(),
  restSec: restValue.nullable().optional(),
  completed: z.boolean(),
  skipped: z.boolean().optional(),
  segments: z.array(runningActualSegmentSchema).optional(),
  notes: z.string().max(500, '備註不可超過 500 字').optional(),
});

const runningExerciseRecordSchema = z.looseObject({
  instanceId: nonBlank,
  source: z.enum(['planned', 'custom']),
  exerciseKey: nonBlank,
  name: nonBlank,
  phase: z.enum(RUNNING_PHASES),
  completed: z.boolean(),
  removedFromDay: z.boolean().optional(),
  reps: z.array(runningActualRepSchema),
  plannedGroupsSnapshot: z.array(runningPlannedGroupSchema).optional(),
  note: z.string().max(500, '備註不可超過 500 字').optional(),
});

const runningSessionRecordSchema = z.looseObject({
  recordId: nonBlank,
  source: z.enum(['planned', 'unplanned']),
  sessionId: nonBlank.optional(),
  planRevision: z.number().int().positive().optional(),
  importActualId: nonBlank.optional(),
  title: nonBlank,
  category: nonBlank.optional(),
  status: z.enum(['in_progress', 'completed']),
  plannedMainDistanceM: finiteNonNeg.nullable().optional(),
  plannedMainDistanceSource: z.enum(['computed', 'declared']).optional(),
  plannedDeclaredMainDistanceM: finiteNonNeg.optional(),
  plannedComputedMainDistanceM: finiteNonNeg.nullable().optional(),
  exercises: z.array(runningExerciseRecordSchema),
  rawActual: runningSourceActualSchema.optional(),
  rawActualMatchesPlan: z.boolean().optional(),
  rawActualUnmappedReason: z.string().max(1000).optional(),
  note: z.string().max(1000, '備註不可超過 1000 字').optional(),
  updatedAt: z.iso.datetime(),
});

const strengthRecordSchema = z.strictObject({
  programId: nonBlank,
  date: dateOnlySchema,
  recordType: z.literal('strength').optional(),
  formatVersion: z.number().int().positive().optional(),
  exercises: z.array(exerciseSchema),
  updatedAt: z.iso.datetime(),
  localRevision: z.number().int().positive(),
  syncStatus: z.enum(['local_only', 'dirty', 'syncing', 'synced', 'error', 'conflict']),
});

const runningRecordSchema = z.looseObject({
  programId: nonBlank,
  date: dateOnlySchema,
  recordType: z.literal('running'),
  formatVersion: z.number().int().positive().optional(),
  exercises: z.array(exerciseSchema).default([]),
  runningSessions: z.array(runningSessionRecordSchema),
  updatedAt: z.iso.datetime(),
  localRevision: z.number().int().positive(),
  syncStatus: z.enum(['local_only', 'dirty', 'syncing', 'synced', 'error', 'conflict']),
});

const backupSchema = z.strictObject({
  schemaVersion: z.literal(1),
  formatVersions: formatVersionsSchema.optional(),
  exportedAt: z.iso.datetime(),
  activeProgramId: z.string().nullable(),
  activeCycleId: z.string().nullable().optional(),
  programs: z.array(z.unknown()),
  dailyRecords: z.array(z.unknown()),
  exercises: z.array(z.unknown()).optional(),
  exerciseMappings: z.array(z.unknown()).optional(),
});

function pathOf(path: readonly PropertyKey[]): string {
  return path.reduce<string>((result, item) => typeof item === 'number' ? `${result}[${item}]` : `${result}.${String(item)}`, '$');
}

function validateRunningRecord(
  rawRecord: unknown,
  program: Program,
  index: number,
  errors: BackupError[],
): DailyRecord | null {
  const parsed = runningRecordSchema.safeParse(rawRecord);
  if (!parsed.success) {
    errors.push(...parsed.error.issues.map((issue) => ({
      path: `$.dailyRecords[${index}]${pathOf(issue.path).slice(1)}`,
      reason: issue.message,
    })));
    return null;
  }
  const record = parsed.data as DailyRecord;
  if (!isDateWithinRange(record.date, program)) {
    errors.push({ path: `$.dailyRecords[${index}].date`, reason: '日期不在週期內' });
  }
  const seenRecordIds = new Set<string>();
  (record.runningSessions ?? []).forEach((session: RunningSessionRecord, sIdx: number) => {
    const sPath = `$.dailyRecords[${index}].runningSessions[${sIdx}]`;
    if (seenRecordIds.has(session.recordId)) {
      errors.push({ path: `${sPath}.recordId`, reason: '重複的跑動紀錄 ID' });
    }
    seenRecordIds.add(session.recordId);
    const seenExIds = new Set<string>();
    session.exercises.forEach((exercise, eIdx) => {
      const ePath = `${sPath}.exercises[${eIdx}]`;
      if (seenExIds.has(exercise.instanceId)) {
        errors.push({ path: `${ePath}.instanceId`, reason: '重複的動作實例 ID' });
      }
      seenExIds.add(exercise.instanceId);
    });
  });
  return record;
}

export function parseBackupJson(text: string): BackupParseResult {
  let input: unknown;
  try { input = JSON.parse(text); } catch { return { success: false, errors: [{ path: '$', reason: 'JSON 格式錯誤' }] }; }
  const parsed = backupSchema.safeParse(input);
  if (!parsed.success) return {
    success: false,
    errors: parsed.error.issues.map((issue) => ({ path: pathOf(issue.path), reason: issue.message })),
  };

  const errors: BackupError[] = [];
  const programs: Program[] = [];
  const programIds = new Set<string>();
  parsed.data.programs.forEach((item, index) => {
    const result = validateProgram(item);
    if (!result.success) {
      errors.push(...result.errors.map((error) => ({
        path: `$.programs[${index}]${error.path.slice(1)}`, reason: error.reason,
      })));
      return;
    }
    if (programIds.has(result.data.programId)) errors.push({ path: `$.programs[${index}].programId`, reason: '重複的週期 ID' });
    programIds.add(result.data.programId);
    programs.push(result.data);
  });

  const records: DailyRecord[] = [];
  const recordKeys = new Set<string>();
  parsed.data.dailyRecords.forEach((rawRecord, index) => {
    const isRunningRec = Boolean(
      rawRecord && typeof rawRecord === 'object' && !Array.isArray(rawRecord)
      && (rawRecord as Record<string, unknown>).recordType === 'running',
    );
    const rawProgramId = rawRecord && typeof rawRecord === 'object' && !Array.isArray(rawRecord)
      ? (rawRecord as Record<string, unknown>).programId
      : undefined;
    const matchedProgram = typeof rawProgramId === 'string'
      ? programs.find((item) => item.programId === rawProgramId)
      : undefined;

    if (isRunningRec) {
      if (!matchedProgram) {
        errors.push({ path: `$.dailyRecords[${index}].programId`, reason: '找不到對應的備份週期' });
        return;
      }
      if (!isRunningProgram(matchedProgram)) {
        errors.push({ path: `$.dailyRecords[${index}].recordType`, reason: '跑動紀錄必須對應跑動課表' });
        return;
      }
      const validated = validateRunningRecord(rawRecord, matchedProgram, index, errors);
      if (!validated) return;
      const key = JSON.stringify([validated.programId, validated.date]);
      if (recordKeys.has(key)) errors.push({ path: `$.dailyRecords[${index}]`, reason: '重複的每日紀錄' });
      recordKeys.add(key);
      records.push(validated);
      return;
    }

    const strengthParsed = strengthRecordSchema.safeParse(rawRecord);
    if (!strengthParsed.success) {
      errors.push(...strengthParsed.error.issues.map((issue) => ({
        path: `$.dailyRecords[${index}]${pathOf(issue.path).slice(1)}`,
        reason: issue.message,
      })));
      return;
    }
    const record = strengthParsed.data as DailyRecord;
    const key = JSON.stringify([record.programId, record.date]);
    if (recordKeys.has(key)) errors.push({ path: `$.dailyRecords[${index}]`, reason: '重複的每日紀錄' });
    recordKeys.add(key);
    if (!matchedProgram) {
      errors.push({ path: `$.dailyRecords[${index}].programId`, reason: '找不到對應的備份週期' });
      return;
    }
    if (isRunningProgram(matchedProgram)) {
      errors.push({ path: `$.dailyRecords[${index}].recordType`, reason: '重訓紀錄不可對應跑動課表' });
      return;
    }
    if (!isDateWithinRange(record.date, matchedProgram)) {
      errors.push({ path: `$.dailyRecords[${index}].date`, reason: '日期不在週期內' });
    }
    const plannedIds = new Set(matchedProgram.sessions.filter((session) => session.date === record.date)
      .flatMap((session) => session.exercises.map((exercise) => plannedInstanceId(session.sessionId, exercise.exerciseId))));
    const exerciseIds = new Set<string>();
    record.exercises.forEach((exercise, exerciseIndex) => {
      const path = `$.dailyRecords[${index}].exercises[${exerciseIndex}]`;
      if (exerciseIds.has(exercise.instanceId)) errors.push({ path: `${path}.instanceId`, reason: '重複的動作實例 ID' });
      exerciseIds.add(exercise.instanceId);
      if (exercise.source === 'planned' && !plannedIds.has(exercise.instanceId)) {
        errors.push({ path: `${path}.instanceId`, reason: '原定動作不在對應日期的週期中' });
      }
      if (exercise.source === 'custom' && !exercise.instanceId.startsWith('custom:')) {
        errors.push({ path: `${path}.instanceId`, reason: '自訂動作 ID 格式錯誤' });
      }
      const totalSets = exercise.actualSets !== undefined
        ? exercise.actualSets.length
        : exercise.actualGroups.length;
      if (exercise.completed && (exercise.removedFromDay || totalSets === 0)) {
        errors.push({ path: `${path}.completed`, reason: '已完成動作不可為零組或已移除' });
      }
      if (exercise.removedFromDay && exercise.actualSets?.some((s) => s.completed)) {
        errors.push({ path: `${path}.actualSets`, reason: '已移除動作不可包含已完成組次' });
      }
    });
    for (const plannedId of plannedIds) {
      if (!exerciseIds.has(plannedId)) {
        errors.push({ path: `$.dailyRecords[${index}].exercises`, reason: `缺少原定動作快照：${plannedId}` });
      }
    }
    records.push(record);
  });

  const exercises: ExerciseDefinition[] = [];
  const seenExKeys = new Set<string>();
  (parsed.data.exercises ?? []).forEach((rawEx, idx) => {
    const exParsed = exerciseDefinitionSchema.safeParse(rawEx);
    if (!exParsed.success) {
      errors.push(...exParsed.error.issues.map((issue) => ({
        path: `$.exercises[${idx}]${pathOf(issue.path).slice(1)}`,
        reason: issue.message,
      })));
      return;
    }
    const def = exParsed.data as ExerciseDefinition;
    if (seenExKeys.has(def.exerciseKey)) {
      errors.push({ path: `$.exercises[${idx}].exerciseKey`, reason: '重複的動作識別碼' });
    }
    seenExKeys.add(def.exerciseKey);
    exercises.push(def);
  });

  const exerciseMappings: ExerciseKeyMapping[] = [];
  const seenMapKeys = new Set<string>();
  (parsed.data.exerciseMappings ?? []).forEach((rawMap, idx) => {
    const mapParsed = exerciseMappingSchema.safeParse(rawMap);
    if (!mapParsed.success) {
      errors.push(...mapParsed.error.issues.map((issue) => ({
        path: `$.exerciseMappings[${idx}]${pathOf(issue.path).slice(1)}`,
        reason: issue.message,
      })));
      return;
    }
    const mapping = mapParsed.data as ExerciseKeyMapping;
    if (seenMapKeys.has(mapping.sourceKey)) {
      errors.push({ path: `$.exerciseMappings[${idx}].sourceKey`, reason: '重複的動作對應來源 Key' });
    }
    seenMapKeys.add(mapping.sourceKey);
    exerciseMappings.push(mapping);
  });

  if (parsed.data.activeProgramId !== null && !programIds.has(parsed.data.activeProgramId)) {
    errors.push({ path: '$.activeProgramId', reason: '找不到對應的備份週期' });
  }
  if (errors.length > 0) return { success: false, errors };
  return {
    success: true,
    data: {
      schemaVersion: 1,
      ...(parsed.data.formatVersions ? { formatVersions: parsed.data.formatVersions } : {}),
      exportedAt: parsed.data.exportedAt,
      activeProgramId: parsed.data.activeProgramId,
      ...(parsed.data.activeCycleId !== undefined ? { activeCycleId: parsed.data.activeCycleId } : {}),
      programs,
      dailyRecords: records,
      ...(parsed.data.exercises !== undefined ? { exercises } : {}),
      ...(parsed.data.exerciseMappings !== undefined ? { exerciseMappings } : {}),
    },
  };
}
