import { isDateWithinRange } from './dateOnly';
import type { DateRange } from './dateOnly';
import { getCompletedSetsForExercise } from './strength';
import { isRunningProgram, MUSCLE_GROUPS } from './types';
import type { DailyRecord, MuscleGroup, Program } from './types';

export type MuscleTotals = Readonly<Record<MuscleGroup, number>>;
export type MuscleProgress = Readonly<{
  muscle: MuscleGroup;
  plannedSets: number;
  completedSets: number;
  achievementRate: number | null; // Ratio: 1 means 100%; null means no planned target.
  barFraction: number | null; // The visual bar caps at 1, while achievementRate may exceed 1.
}>;

function emptyTotals(): Record<MuscleGroup, number> {
  return Object.fromEntries(MUSCLE_GROUPS.map((muscle) => [muscle, 0])) as Record<MuscleGroup, number>;
}

/** Planned totals come only from strength Program(s), including removed daily exercises. Running/Pogo never count. */
export function getPlannedSetsByMuscle(program: Program, week: DateRange): MuscleTotals {
  const totals = emptyTotals();
  if (isRunningProgram(program)) return totals;
  for (const session of program.sessions) {
    if (!isDateWithinRange(session.date, week)) continue;
    for (const exercise of session.exercises) {
      for (const group of exercise.plannedGroups) totals[exercise.primaryMuscle] += group.sets;
    }
  }
  return totals;
}

/** Planned totals across all strength programs in a cycle. */
export function getCyclePlannedSetsByMuscle(programs: readonly Program[], week: DateRange): MuscleTotals {
  const totals = emptyTotals();
  for (const program of programs) {
    if (isRunningProgram(program)) continue;
    const part = getPlannedSetsByMuscle(program, week);
    for (const muscle of MUSCLE_GROUPS) totals[muscle] += part[muscle];
  }
  return totals;
}

/**
 * Actual totals are recalculated from current completion state, never incrementally stored.
 * Uses actualSets exclusively when present (never double-counting actualGroups).
 */
export function getCompletedSetsByMuscle(
  program: Program, records: readonly DailyRecord[], week: DateRange,
): MuscleTotals {
  const totals = emptyTotals();
  if (isRunningProgram(program)) return totals;
  for (const record of records) {
    if (record.recordType === 'running') continue;
    if (record.programId !== program.programId
      || !isDateWithinRange(record.date, week)
      || !isDateWithinRange(record.date, program)) continue;

    for (const exercise of record.exercises) {
      totals[exercise.primaryMuscle] += getCompletedSetsForExercise(exercise);
    }
  }
  return totals;
}

export function getCycleCompletedSetsByMuscle(
  programs: readonly Program[], records: readonly DailyRecord[], week: DateRange,
): MuscleTotals {
  const totals = emptyTotals();
  for (const program of programs) {
    if (isRunningProgram(program)) continue;
    const part = getCompletedSetsByMuscle(program, records, week);
    for (const muscle of MUSCLE_GROUPS) totals[muscle] += part[muscle];
  }
  return totals;
}

export function getAchievementRate(completedSets: number, plannedSets: number): number | null {
  return plannedSets <= 0 ? null : completedSets / plannedSets;
}

export function getWeeklyProgress(
  program: Program, records: readonly DailyRecord[], week: DateRange,
): readonly MuscleProgress[] {
  const planned = getPlannedSetsByMuscle(program, week);
  const completed = getCompletedSetsByMuscle(program, records, week);
  return MUSCLE_GROUPS.map((muscle) => {
    const achievementRate = getAchievementRate(completed[muscle], planned[muscle]);
    return {
      muscle,
      plannedSets: planned[muscle],
      completedSets: completed[muscle],
      achievementRate,
      barFraction: achievementRate === null ? null : Math.min(1, achievementRate),
    };
  });
}

export function getCycleWeeklyProgress(
  programs: readonly Program[], records: readonly DailyRecord[], week: DateRange,
): readonly MuscleProgress[] {
  const planned = getCyclePlannedSetsByMuscle(programs, week);
  const completed = getCycleCompletedSetsByMuscle(programs, records, week);
  return MUSCLE_GROUPS.map((muscle) => {
    const achievementRate = getAchievementRate(completed[muscle], planned[muscle]);
    return {
      muscle,
      plannedSets: planned[muscle],
      completedSets: completed[muscle],
      achievementRate,
      barFraction: achievementRate === null ? null : Math.min(1, achievementRate),
    };
  });
}
