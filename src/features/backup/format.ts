import { z } from 'zod';
import { isDateWithinRange } from '../../domain/dateOnly';
import { plannedInstanceId } from '../../domain/programs';
import { dateOnlySchema, setGroupSchema, validateProgram } from '../../domain/schemas';
import { MUSCLE_GROUPS } from '../../domain/types';
import type { DailyRecord, Program } from '../../domain/types';

export type BackupData = Readonly<{
  schemaVersion: 1;
  exportedAt: string;
  activeProgramId: string | null;
  programs: readonly Program[];
  dailyRecords: readonly DailyRecord[];
}>;

export type BackupError = Readonly<{ path: string; reason: string }>;
export type BackupParseResult =
  | Readonly<{ success: true; data: BackupData }>
  | Readonly<{ success: false; errors: readonly BackupError[] }>;

const nonBlank = z.string().refine((value) => value.trim().length > 0, '不可空白');
const exerciseSchema = z.strictObject({
  instanceId: nonBlank,
  source: z.enum(['planned', 'custom']),
  exerciseKey: nonBlank,
  name: nonBlank,
  primaryMuscle: z.enum(MUSCLE_GROUPS),
  actualGroups: z.array(setGroupSchema),
  completed: z.boolean(),
  removedFromDay: z.boolean().optional(),
  note: z.string().max(500, '備註不可超過 500 字').optional(),
});
const recordSchema = z.strictObject({
  programId: nonBlank,
  date: dateOnlySchema,
  exercises: z.array(exerciseSchema),
  updatedAt: z.iso.datetime(),
  localRevision: z.number().int().positive(),
  syncStatus: z.enum(['local_only', 'dirty', 'syncing', 'synced', 'error', 'conflict']),
});
const backupSchema = z.strictObject({
  schemaVersion: z.literal(1),
  exportedAt: z.iso.datetime(),
  activeProgramId: z.string().nullable(),
  programs: z.array(z.unknown()),
  dailyRecords: z.array(recordSchema),
});

function pathOf(path: readonly PropertyKey[]): string {
  return path.reduce<string>((result, item) => typeof item === 'number' ? `${result}[${item}]` : `${result}.${String(item)}`, '$');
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

  const records = parsed.data.dailyRecords;
  const recordKeys = new Set<string>();
  records.forEach((record, index) => {
    const key = JSON.stringify([record.programId, record.date]);
    if (recordKeys.has(key)) errors.push({ path: `$.dailyRecords[${index}]`, reason: '重複的每日紀錄' });
    recordKeys.add(key);
    const program = programs.find((item) => item.programId === record.programId);
    if (!program) {
      errors.push({ path: `$.dailyRecords[${index}].programId`, reason: '找不到對應的備份週期' });
      return;
    }
    if (!isDateWithinRange(record.date, program)) errors.push({ path: `$.dailyRecords[${index}].date`, reason: '日期不在週期內' });
    const plannedIds = new Set(program.sessions.filter((session) => session.date === record.date)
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
      if (exercise.completed && (exercise.removedFromDay || exercise.actualGroups.length === 0)) {
        errors.push({ path: `${path}.completed`, reason: '已完成動作不可為零組或已移除' });
      }
    });
    for (const plannedId of plannedIds) {
      if (!exerciseIds.has(plannedId)) {
        errors.push({ path: `$.dailyRecords[${index}].exercises`, reason: `缺少原定動作快照：${plannedId}` });
      }
    }
  });
  if (parsed.data.activeProgramId !== null && !programIds.has(parsed.data.activeProgramId)) {
    errors.push({ path: '$.activeProgramId', reason: '找不到對應的備份週期' });
  }
  if (errors.length > 0) return { success: false, errors };
  return { success: true, data: { ...parsed.data, programs, dailyRecords: records } };
}
