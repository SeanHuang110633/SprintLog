import { plannedInstanceId } from './programs';
import { expandGroupsToActualSets } from './strength';
import { isRunningProgram } from './types';
import type { DailyExerciseRecord, DateOnly, Program } from './types';

/** A fresh value on every read; editing the projection cannot change Program. */
export function projectPlannedExercises(program: Program, date: DateOnly): DailyExerciseRecord[] {
  if (isRunningProgram(program)) return [];
  return program.sessions
    .filter((session) => session.date === date)
    .flatMap((session) => session.exercises.map((exercise) => {
      const note = exercise.note?.trim();
      const plannedGroups = exercise.plannedGroups.map((group) => ({ ...group }));
      const instanceId = plannedInstanceId(session.sessionId, exercise.exerciseId);
      return {
        instanceId,
        source: 'planned' as const,
        exerciseKey: exercise.exerciseKey,
        name: exercise.name,
        primaryMuscle: exercise.primaryMuscle,
        actualGroups: plannedGroups,
        actualSets: expandGroupsToActualSets(plannedGroups, false, instanceId),
        plannedSnapshot: {
          exerciseKey: exercise.exerciseKey,
          name: exercise.name,
          primaryMuscle: exercise.primaryMuscle,
          plannedGroups,
          ...(note ? { note } : {}),
        },
        completed: false,
        ...(note ? { note } : {}),
      };
    }));
}
