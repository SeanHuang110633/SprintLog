import type { ActualSetRecord, DailyExerciseRecord, PlannedExerciseSnapshot, SetGroup } from './types';

/** Deterministic, reproducible setId for unpersisted planned sets (stable across reads and first write). */
export function plannedSetId(instanceId: string, groupIndex: number, setInGroupIndex: number): string {
  return `planned:${instanceId}:g${groupIndex}:s${setInGroupIndex}`;
}

/**
 * Expand weight groups (e.g. 65kg × 8 × 3 sets) into distinct ordered ActualSetRecord entries.
 * Pass `deterministicInstanceId` for unpersisted planned prescriptions so read-time and write-time
 * setIds match deterministically without creating a DailyRecord on view.
 */
export function expandGroupsToActualSets(
  groups: readonly SetGroup[],
  completed = false,
  deterministicInstanceId?: string,
): ActualSetRecord[] {
  const result: ActualSetRecord[] = [];
  let setIndex = 0;
  groups.forEach((group, groupIndex) => {
    for (let i = 0; i < group.sets; i += 1) {
      setIndex += 1;
      result.push({
        setId: deterministicInstanceId
          ? plannedSetId(deterministicInstanceId, groupIndex, i + 1)
          : `set-${crypto.randomUUID()}`,
        setIndex,
        weightKg: group.weightKg,
        reps: group.reps,
        completed,
      });
    }
  });
  return result;
}

/** Reassign 1-based setIndex while strictly preserving array order and persisted setIds. */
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

/** Whether an exercise is a legacy record stored only with actualGroups or converted with unconfirmed set order. */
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

/**
 * Resolve the root instanceId of a (possibly multi-hop) replacement chain safely with cycle protection.
 * Supports both new flat root-pointing links and legacy multi-level replacedFromInstanceId chains.
 */
export function resolveRootInstanceId(
  exercise: DailyExerciseRecord,
  allExercises: readonly DailyExerciseRecord[],
): string {
  const byId = new Map(allExercises.map((item) => [item.instanceId, item]));
  let current: DailyExerciseRecord = exercise;
  const visited = new Set<string>([current.instanceId]);
  while (current.replacedFromInstanceId) {
    const parentId = current.replacedFromInstanceId;
    if (visited.has(parentId)) break;
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) return parentId;
    current = parent;
  }
  return current.instanceId;
}

/**
 * Return the root exercise and all chained replacements belonging to it in actual execution order.
 */
export function getExerciseChainForRoot(
  rootInstanceId: string,
  allExercises: readonly DailyExerciseRecord[],
): DailyExerciseRecord[] {
  return allExercises.filter(
    (item) => item.instanceId === rootInstanceId || resolveRootInstanceId(item, allExercises) === rootInstanceId,
  );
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
