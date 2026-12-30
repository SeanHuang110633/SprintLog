import { isDateWithinRange } from './dateOnly';
import type { DateRange } from './dateOnly';
import { isRunningProgram } from './types';
import type { ActualSetRecord, DailyExerciseRecord, DailyRecord, Program, SetGroup } from './types';

export function isCountedExercise(exercise: DailyExerciseRecord): boolean {
  if (exercise.removedFromDay) return false;
  if (exercise.actualSets !== undefined) {
    return exercise.actualSets.some((set) => set.completed);
  }
  return exercise.completed;
}

function isCalculableGroup(group: SetGroup): boolean {
  return Number.isSafeInteger(group.sets) && group.sets > 0
    && Number.isSafeInteger(group.reps) && group.reps > 0
    && Number.isFinite(group.weightKg) && group.weightKg >= 0;
}

function isCalculableSet(set: ActualSetRecord): boolean {
  return Number.isSafeInteger(set.reps) && set.reps > 0
    && Number.isFinite(set.weightKg) && set.weightKg >= 0;
}

/**
 * null means N/A; zero is a valid result for completed exercises with 0 kg entered or zero completed sets.
 * When actualSets is present, it is the sole source of truth (NEVER combined with actualGroups).
 */
export function getVolumeLoadByExercise(exercise: DailyExerciseRecord): number | null {
  if (exercise.removedFromDay) return 0;

  if (exercise.actualSets !== undefined) {
    let total = 0;
    for (const set of exercise.actualSets) {
      if (!set.completed) continue;
      if (!isCalculableSet(set)) return null;
      total += set.weightKg * set.reps;
      if (!Number.isFinite(total)) return null;
    }
    return total;
  }

  if (!exercise.completed) return 0;
  if (exercise.actualGroups.length === 0) return null;

  let total = 0;
  for (const group of exercise.actualGroups) {
    if (!isCalculableGroup(group)) return null;
    total += group.weightKg * group.reps * group.sets;
    if (!Number.isFinite(total)) return null;
  }
  return total;
}

/** Any uncalculable completed exercise makes the weekly total N/A. */
export function getWeeklyVolumeLoad(program: Program, records: readonly DailyRecord[], week: DateRange): number | null {
  if (isRunningProgram(program)) return 0;
  let total = 0;
  for (const record of records) {
    if (record.recordType === 'running') continue;
    if (record.programId !== program.programId
      || !isDateWithinRange(record.date, week)
      || !isDateWithinRange(record.date, program)) continue;

    for (const exercise of record.exercises) {
      if (!isCountedExercise(exercise)) continue;
      const load = getVolumeLoadByExercise(exercise);
      if (load === null) return null;
      total += load;
      if (!Number.isFinite(total)) return null;
    }
  }
  return total;
}
