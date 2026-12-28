import { isDateWithinRange } from './dateOnly';
import type { DateRange } from './dateOnly';
import { isRunningProgram } from './types';
import type { DailyExerciseRecord, DailyRecord, Program, SetGroup } from './types';

export function isCountedExercise(exercise: DailyExerciseRecord): boolean {
  return exercise.completed && !exercise.removedFromDay;
}

function isCalculableGroup(group: SetGroup): boolean {
  return Number.isSafeInteger(group.sets) && group.sets > 0
    && Number.isSafeInteger(group.reps) && group.reps > 0
    && Number.isFinite(group.weightKg) && group.weightKg >= 0;
}

/** null means N/A; zero is a valid result for completed exercises with 0 kg entered. */
export function getVolumeLoadByExercise(exercise: DailyExerciseRecord): number | null {
  if (!isCountedExercise(exercise)) return 0;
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
