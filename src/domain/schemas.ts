import { z } from 'zod';
import { isValidDateOnly } from './dateOnly';
import { MUSCLE_GROUPS } from './types';
import type { Program } from './types';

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

const programSchema = z.strictObject({
  schemaVersion: z.literal(1, { error: '僅支援 schemaVersion 1' }),
  programId: nonBlank('週期 ID'),
  name: programMetadataSchema.shape.name,
  goal: programMetadataSchema.shape.goal,
  startDate: dateOnlySchema,
  endDate: dateOnlySchema,
  sessions: z.array(plannedSessionSchema, { error: '訓練日必須是陣列' }),
}).superRefine((program, context) => {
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
});

export type ProgramValidationError = Readonly<{ path: string; reason: string }>;
export type ProgramValidationResult =
  | Readonly<{ success: true; data: Program }>
  | Readonly<{ success: false; errors: readonly ProgramValidationError[] }>;

function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((result, segment) => (
    typeof segment === 'number' ? `${result}[${segment}]` : `${result}.${String(segment)}`
  ), '$');
}

export function validateProgram(input: unknown): ProgramValidationResult {
  const result = programSchema.safeParse(input);
  if (result.success) return { success: true, data: result.data };

  return {
    success: false,
    errors: result.error.issues.flatMap((issue): ProgramValidationError[] => (
      issue.code === 'unrecognized_keys'
        ? issue.keys.map((key) => ({ path: formatPath([...issue.path, key]), reason: '未支援的欄位' }))
        : [{ path: formatPath(issue.path), reason: issue.message }]
    )),
  };
}

export function parseProgramJson(jsonText: string): ProgramValidationResult {
  let input: unknown;
  try {
    input = JSON.parse(jsonText);
  } catch {
    return { success: false, errors: [{ path: '$', reason: 'JSON 格式錯誤' }] };
  }
  return validateProgram(input);
}
