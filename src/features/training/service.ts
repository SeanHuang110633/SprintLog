import { z } from 'zod';
import { setGroupSchema } from '../../domain/schemas';
import { MUSCLE_GROUPS } from '../../domain/types';
import type { DailyExerciseRecord, DateOnly, MuscleGroup, SetGroup } from '../../domain/types';
import type { TrainingRepository } from '../../db/repository';

const exerciseEditSchema = z.strictObject({
  name: z.string().trim().min(1),
  primaryMuscle: z.enum(MUSCLE_GROUPS),
  actualGroups: z.array(setGroupSchema),
});

export type ExerciseEdit = Readonly<{
  name: string;
  primaryMuscle: MuscleGroup;
  actualGroups: readonly SetGroup[];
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
    const edit = exerciseEditSchema.parse(input);
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => ({
        ...exercise,
        ...edit,
        completed: edit.actualGroups.length === 0 ? false : exercise.completed,
      }),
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
    const edit = exerciseEditSchema.parse(input);
    const instanceId = `custom:${crypto.randomUUID()}`;
    return this.repository.updateDailyRecord(programId, date, (exercises) => [
      ...exercises,
      { instanceId, source: 'custom', exerciseKey, ...edit, completed: false },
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
