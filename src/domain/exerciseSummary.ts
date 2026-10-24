import { isCountedExercise, getVolumeLoadByExercise } from './volume';
import type { DailyExerciseRecord, DailyRecord } from './types';

export type ExerciseKeySummary = Readonly<{
  exerciseKey: string;
  instances: readonly DailyExerciseRecord[];
  completedSets: number;
  totalReps: number | null;
  volumeLoadKg: number | null;
}>;

/** One date only. Keeps each source instance for future raw-record projection. */
export function summarizeDailyExercisesByKey(record: DailyRecord): readonly ExerciseKeySummary[] {
  const groups = new Map<string, DailyExerciseRecord[]>();
  for (const exercise of record.exercises) {
    const instances = groups.get(exercise.exerciseKey) ?? [];
    instances.push(exercise);
    groups.set(exercise.exerciseKey, instances);
  }

  return Array.from(groups, ([exerciseKey, instances]) => {
    let completedSets = 0;
    let totalReps: number | null = 0;
    let volumeLoadKg: number | null = 0;

    for (const exercise of instances) {
      if (!isCountedExercise(exercise)) continue;
      if (exercise.actualGroups.length === 0) totalReps = null;
      for (const group of exercise.actualGroups) {
        completedSets += group.sets;
        if (totalReps !== null) {
          const repetitions = group.reps * group.sets;
          totalReps = Number.isSafeInteger(group.reps) && group.reps > 0
            && Number.isSafeInteger(group.sets) && group.sets > 0
            && Number.isSafeInteger(repetitions)
            ? totalReps + repetitions : null;
          if (totalReps !== null && !Number.isSafeInteger(totalReps)) totalReps = null;
        }
      }
      const load = getVolumeLoadByExercise(exercise);
      if (volumeLoadKg !== null) {
        volumeLoadKg = load === null ? null : volumeLoadKg + load;
        if (volumeLoadKg !== null && !Number.isFinite(volumeLoadKg)) volumeLoadKg = null;
      }
    }

    return { exerciseKey, instances, completedSets, totalReps, volumeLoadKg };
  });
}
