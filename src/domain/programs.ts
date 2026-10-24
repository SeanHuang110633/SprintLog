import { programMetadataSchema } from './schemas';
import type { Program } from './types';

/** The tuple encoding keeps ("ab", "c") distinct from ("a", "bc"). */
export function plannedInstanceId(sessionId: string, exerciseId: string): string {
  return `planned:${JSON.stringify([sessionId, exerciseId])}`;
}

/** Only editable metadata can change; planned sessions remain the same objects. */
export function withProgramMetadata(program: Program, metadata: Pick<Program, 'name' | 'goal'>): Program {
  const parsed = programMetadataSchema.parse(metadata);
  return { ...program, name: parsed.name, goal: parsed.goal };
}

/**
 * Exact content signature, not a cryptographic hash. Object field order is fixed;
 * session, exercise, and group array order is preserved because it is meaningful
 * to the plan. Editable name and goal are deliberately excluded.
 */
export function programContentSignature(program: Program): string {
  return JSON.stringify({
    schemaVersion: program.schemaVersion,
    programId: program.programId,
    startDate: program.startDate,
    endDate: program.endDate,
    sessions: program.sessions.map((session) => ({
      sessionId: session.sessionId,
      date: session.date,
      title: session.title,
      exercises: session.exercises.map((exercise) => ({
        exerciseId: exercise.exerciseId,
        exerciseKey: exercise.exerciseKey,
        name: exercise.name,
        primaryMuscle: exercise.primaryMuscle,
        plannedGroups: exercise.plannedGroups.map((group) => ({
          sets: group.sets,
          reps: group.reps,
          weightKg: group.weightKg,
        })),
      })),
    })),
  });
}

export type ProgramContentComparison = 'new' | 'duplicate' | 'conflict';

/** Compare a validated incoming program with an existing program, if present. */
export function compareProgramContent(existing: Program | undefined, incoming: Program): ProgramContentComparison {
  if (!existing || existing.programId !== incoming.programId) return 'new';
  return programContentSignature(existing) === programContentSignature(incoming) ? 'duplicate' : 'conflict';
}
