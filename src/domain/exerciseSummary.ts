import { getCompletedRepsForExercise, getCompletedSetsForExercise } from './strength';
import { getVolumeLoadByExercise } from './volume';
import type { DailyExerciseRecord, DailyRecord } from './types';

export type ExerciseKeySummary = Readonly<{
  exerciseKey: string;
  instances: readonly DailyExerciseRecord[];
  completedSets: number;
  totalReps: number | null;
  volumeLoadKg: number | null;
}>;

/** One date only. Groups by actual exerciseKey (preserving replacements and per-set actuals). */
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
      const sets = getCompletedSetsForExercise(exercise);
      if (sets === 0 && exercise.actualSets !== undefined) continue;
      completedSets += sets;
      const reps = getCompletedRepsForExercise(exercise);
      if (totalReps !== null) {
        totalReps = reps === null ? null : totalReps + reps;
        if (totalReps !== null && !Number.isSafeInteger(totalReps)) totalReps = null;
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
