import { z } from 'zod';
import { setGroupSchema } from '../../domain/schemas';
import { MUSCLE_GROUPS } from '../../domain/types';
import type {
  DailyExerciseRecord,
  DateOnly,
  MuscleGroup,
  RunningSessionRecord,
  SetGroup,
} from '../../domain/types';
import type { TrainingRepository } from '../../db/repository';

const exerciseEditSchema = z.strictObject({
  name: z.string().trim().min(1),
  primaryMuscle: z.enum(MUSCLE_GROUPS),
  actualGroups: z.array(setGroupSchema),
  note: z.string().trim().max(500, '備註不可超過 500 字').optional(),
});

export type ExerciseEdit = Readonly<{
  name: string;
  primaryMuscle: MuscleGroup;
  actualGroups: readonly SetGroup[];
  note?: string;
}>;

function editExercise(
  exercises: readonly DailyExerciseRecord[],
  instanceId: string,
  transform: (exercise: DailyExerciseRecord) => DailyExerciseRecord,
): DailyExerciseRecord[] {
  let found = false;
  const result = exercises.map((exercise) => {
    if (exercise.instanceId !== instanceId) return exercise;
    found = true;
    return transform(exercise);
  });
  if (!found) throw new Error('找不到當日動作');
  return result;
}

/** Single UI entry point. A rejected save leaves the caller's edit input intact for retry. */
export class TrainingService {
  constructor(private readonly repository: TrainingRepository) {}

  getDailyView(programId: string, date: DateOnly) {
    return this.repository.getDailyView(programId, date);
  }

  listDailyRecords(programId: string, startDate: DateOnly, endDate: DateOnly) {
    return this.repository.listDailyRecords(programId, startDate, endDate);
  }

  listCycleDailyRecords(programIds: readonly string[], startDate: DateOnly, endDate: DateOnly) {
    return this.repository.listCycleDailyRecords(programIds, startDate, endDate);
  }

  getRunningDailyView(programId: string, date: DateOnly) {
    return this.repository.getRunningDailyView(programId, date);
  }

  saveRunningSession(programId: string, date: DateOnly, updated: RunningSessionRecord) {
    const now = new Date();
    const stamped: RunningSessionRecord = { ...updated, updatedAt: now.toISOString() };
    return this.repository.updateRunningDailyRecord(programId, date, (sessions) => {
      const idx = sessions.findIndex((item) => item.recordId === stamped.recordId);
      if (idx >= 0) {
        return sessions.map((item, i) => (i === idx ? stamped : item));
      }
      return [...sessions, stamped];
    }, now);
  }

  addUnplannedRunningSession(
    programId: string,
    date: DateOnly,
    input: Readonly<{ title: string; category?: string; distanceM: number | null; timeSec: number | null; note?: string }>,
  ) {
    const title = input.title.trim();
    if (!title) throw new Error('補登跑課名稱不可空白');
    if (input.distanceM !== null && (!Number.isFinite(input.distanceM) || input.distanceM < 0)) {
      throw new Error('距離必須為非負數字');
    }
    if (input.timeSec !== null && (!Number.isFinite(input.timeSec) || input.timeSec < 0)) {
      throw new Error('秒數必須為非負數字');
    }
    const now = new Date();
    const recordId = `run-unplanned:${crypto.randomUUID()}`;
    const exerciseId = `custom:${crypto.randomUUID()}`;
    const note = input.note?.trim();
    const session: RunningSessionRecord = {
      recordId,
      source: 'unplanned',
      title,
      ...(input.category?.trim() ? { category: input.category.trim() } : {}),
      status: 'completed',
      plannedMainDistanceM: null,
      exercises: [{
        instanceId: exerciseId,
        source: 'custom',
        exerciseKey: 'unplanned_run',
        name: title,
        phase: 'main',
        completed: true,
        reps: [{
          repId: 'unplanned-r1',
          setIndex: 1,
          repIndex: 1,
          distanceM: input.distanceM,
          timeSec: input.timeSec,
          completed: true,
        }],
        ...(note ? { note } : {}),
      }],
      ...(note ? { note } : {}),
      updatedAt: now.toISOString(),
    };
    return this.repository.updateRunningDailyRecord(
      programId,
      date,
      (sessions) => [...sessions, session],
      now,
    );
  }

  deleteUnplannedRunningSession(programId: string, date: DateOnly, recordId: string) {
    return this.repository.updateRunningDailyRecord(programId, date, (sessions) => {
      const target = sessions.find((item) => item.recordId === recordId);
      if (!target || target.source !== 'unplanned') throw new Error('找不到未排課補登紀錄');
      return sessions.filter((item) => item.recordId !== recordId);
    });
  }

  getWeeklyProgressExpanded() { return this.repository.getWeeklyProgressExpanded(); }
  setWeeklyProgressExpanded(expanded: boolean) { return this.repository.setWeeklyProgressExpanded(expanded); }

  setExerciseCompletion(programId: string, date: DateOnly, instanceId: string, completed: boolean) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        if (completed && (exercise.removedFromDay || exercise.actualGroups.reduce((sum, group) => sum + group.sets, 0) === 0)) {
          throw new Error('零實際組數或已移除的動作不能標記完成');
        }
        return { ...exercise, completed };
      },
    ));
  }

  editExercise(programId: string, date: DateOnly, instanceId: string, input: ExerciseEdit) {
    const { note, ...edit } = exerciseEditSchema.parse(input);
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        const rest = { ...exercise };
        delete rest.note;
        return {
          ...rest,
          ...edit,
          completed: edit.actualGroups.length === 0 ? false : exercise.completed,
          ...(note ? { note } : {}),
        };
      },
    ));
  }

  setRemovedFromDay(programId: string, date: DateOnly, instanceId: string, removed: boolean) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => ({ ...exercise, removedFromDay: removed, completed: removed ? false : exercise.completed }),
    ));
  }

  addCustomExercise(programId: string, date: DateOnly, exerciseKey: string, input: ExerciseEdit) {
    if (!exerciseKey.trim()) throw new Error('動作種類 ID 不可空白');
    const { note, ...edit } = exerciseEditSchema.parse(input);
    const instanceId = `custom:${crypto.randomUUID()}`;
    return this.repository.updateDailyRecord(programId, date, (exercises) => [
      ...exercises,
      { instanceId, source: 'custom', exerciseKey, ...edit, completed: false, ...(note ? { note } : {}) },
    ]);
  }

  removeCustomExercise(programId: string, date: DateOnly, instanceId: string) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => {
      const target = exercises.find((exercise) => exercise.instanceId === instanceId);
      if (!target || target.source !== 'custom') throw new Error('找不到當日自訂動作');
      return exercises.filter((exercise) => exercise.instanceId !== instanceId);
    });
  }
}
