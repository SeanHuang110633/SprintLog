import { plannedInstanceId } from './programs';
import type { DailyExerciseRecord, DateOnly, Program } from './types';

/** A fresh value on every read; editing the projection cannot change Program. */
export function projectPlannedExercises(program: Program, date: DateOnly): DailyExerciseRecord[] {
  return program.sessions
    .filter((session) => session.date === date)
    .flatMap((session) => session.exercises.map((exercise) => {
      const note = exercise.note?.trim();
      return {
        instanceId: plannedInstanceId(session.sessionId, exercise.exerciseId),
        source: 'planned' as const,
        exerciseKey: exercise.exerciseKey,
        name: exercise.name,
        primaryMuscle: exercise.primaryMuscle,
        actualGroups: exercise.plannedGroups.map((group) => ({ ...group })),
        completed: false,
        ...(note ? { note } : {}),
      };
    }));
}
