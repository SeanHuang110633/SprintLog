export const MUSCLE_GROUPS = [
  'chest',
  'back',
  'biceps',
  'triceps',
  'quads',
  'hamstrings',
  'shoulders',
  'core',
] as const;

export type MuscleGroup = (typeof MUSCLE_GROUPS)[number];
export type DateOnly = string; // An existing Gregorian date in YYYY-MM-DD form after validation.

export type SetGroup = Readonly<{
  sets: number;
  reps: number;
  weightKg: number;
}>;

export type PlannedExercise = Readonly<{
  exerciseId: string;
  exerciseKey: string;
  name: string;
  primaryMuscle: MuscleGroup;
  plannedGroups: readonly SetGroup[];
}>;

export type PlannedSession = Readonly<{
  sessionId: string;
  date: DateOnly;
  title: string;
  exercises: readonly PlannedExercise[];
}>;

export type Program = Readonly<{
  schemaVersion: 1;
  programId: string;
  name: string;
  goal: string;
  startDate: DateOnly;
  endDate: DateOnly;
  sessions: readonly PlannedSession[];
}>;

export type DailyExerciseRecord = Readonly<{
  instanceId: string;
  source: 'planned' | 'custom';
  exerciseKey: string;
  name: string;
  primaryMuscle: MuscleGroup;
  actualGroups: readonly SetGroup[];
  completed: boolean;
  removedFromDay?: boolean;
}>;

export type SyncStatus =
  | 'local_only'
  | 'dirty'
  | 'syncing'
  | 'synced'
  | 'error'
  | 'conflict';

export type DailyRecord = Readonly<{
  programId: string;
  date: DateOnly;
  exercises: readonly DailyExerciseRecord[];
  updatedAt: string;
  localRevision: number;
  syncStatus: SyncStatus;
}>;
