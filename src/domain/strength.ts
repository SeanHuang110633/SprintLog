import type { ActualSetRecord, DailyExerciseRecord, PlannedExerciseSnapshot, SetGroup } from './types';

/** Expand weight groups (e.g. 65kg × 8 × 3 sets) into distinct ordered ActualSetRecord entries. */
export function expandGroupsToActualSets(
  groups: readonly SetGroup[],
  completed = false,
): ActualSetRecord[] {
  const result: ActualSetRecord[] = [];
  let setIndex = 0;
  for (const group of groups) {
    for (let i = 0; i < group.sets; i += 1) {
      setIndex += 1;
      result.push({
        setId: `set-${crypto.randomUUID()}`,
        setIndex,
        weightKg: group.weightKg,
        reps: group.reps,
        completed,
      });
    }
  }
  return result;
}

/** Reassign 1-based setIndex while strictly preserving array order (never merging non-adjacent equal sets). */
export function reindexActualSets(sets: readonly ActualSetRecord[]): ActualSetRecord[] {
  return sets.map((set, idx) => ({
    ...set,
    setIndex: idx + 1,
  }));
}

/**
 * Produce a display/compatibility SetGroup[] summary preserving consecutive order without reordering.
 * Note: actualSets is ALWAYS the sole source of truth for statistics when present.
 */
export function summarizeSetsToGroups(sets: readonly ActualSetRecord[]): SetGroup[] {
  const groups: { sets: number; reps: number; weightKg: number }[] = [];
  for (const set of sets) {
    const prev = groups.at(-1);
    if (prev && prev.weightKg === set.weightKg && prev.reps === set.reps) {
      prev.sets += 1;
    } else {
      groups.push({ sets: 1, reps: set.reps, weightKg: set.weightKg });
    }
  }
  return groups;
}

/** Total completed sets for a single exercise (NEVER sums both actualSets and actualGroups). */
export function getCompletedSetsForExercise(exercise: DailyExerciseRecord): number {
  if (exercise.removedFromDay) return 0;
  if (exercise.actualSets !== undefined) {
    return exercise.actualSets.filter((set) => set.completed).length;
  }
  if (!exercise.completed) return 0;
  return exercise.actualGroups.reduce((sum, group) => sum + group.sets, 0);
}

/** Total configured sets (completed + incomplete) for an exercise. */
export function getTotalSetsForExercise(exercise: DailyExerciseRecord): number {
  if (exercise.actualSets !== undefined) return exercise.actualSets.length;
  return exercise.actualGroups.reduce((sum, group) => sum + group.sets, 0);
}

/** Whether an exercise has been replaced relative to its original plannedSnapshot. */
export function isReplacedExercise(exercise: DailyExerciseRecord): boolean {
  if (!exercise.plannedSnapshot) return false;
  return exercise.exerciseKey !== exercise.plannedSnapshot.exerciseKey
    || exercise.name !== exercise.plannedSnapshot.name
    || exercise.primaryMuscle !== exercise.plannedSnapshot.primaryMuscle;
}

/** Whether an exercise is a legacy record stored only with actualGroups (true set order unknown). */
export function isLegacyGroupsExercise(exercise: DailyExerciseRecord): boolean {
  return exercise.actualSets === undefined || Boolean(exercise.legacyGroupsOrderUnknown);
}

/** Build a frozen PlannedExerciseSnapshot if one does not already exist on the exercise. */
export function ensurePlannedSnapshot(exercise: DailyExerciseRecord): PlannedExerciseSnapshot | undefined {
  if (exercise.plannedSnapshot) return exercise.plannedSnapshot;
  if (exercise.source !== 'planned') return undefined;
  return {
    exerciseKey: exercise.exerciseKey,
    name: exercise.name,
    primaryMuscle: exercise.primaryMuscle,
    plannedGroups: exercise.actualGroups.map((group) => ({ ...group })),
    ...(exercise.note ? { note: exercise.note } : {}),
  };
}

/** Compute completed reps count for a single exercise (null if any completed entry is invalid). */
export function getCompletedRepsForExercise(exercise: DailyExerciseRecord): number | null {
  if (exercise.removedFromDay) return 0;
  if (exercise.actualSets !== undefined) {
    let total = 0;
    for (const set of exercise.actualSets) {
      if (!set.completed) continue;
      if (!Number.isSafeInteger(set.reps) || set.reps <= 0) return null;
      total += set.reps;
      if (!Number.isSafeInteger(total)) return null;
    }
    return total;
  }
  if (!exercise.completed) return 0;
  if (exercise.actualGroups.length === 0) return null;
  let total = 0;
  for (const group of exercise.actualGroups) {
    if (!Number.isSafeInteger(group.reps) || group.reps <= 0 || !Number.isSafeInteger(group.sets) || group.sets <= 0) {
      return null;
    }
    const product = group.reps * group.sets;
    if (!Number.isSafeInteger(product)) return null;
    total += product;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}
