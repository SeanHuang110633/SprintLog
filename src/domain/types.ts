export const MUSCLE_GROUPS = [
  'chest',
  'back',
  'biceps',
  'triceps',
  'quads',
  'hamstrings',
  'shoulders',
  'core',
  'calves',
  'glutes',
  'adductors',
] as const;

export type MuscleGroup = (typeof MUSCLE_GROUPS)[number];

export const MUSCLE_LABELS: Readonly<Record<MuscleGroup, string>> = {
  chest: '胸肌',
  back: '背肌',
  biceps: '二頭肌',
  triceps: '三頭肌',
  quads: '股四頭肌',
  hamstrings: '腿後肌群',
  shoulders: '三角肌',
  core: '核心',
  calves: '小腿肌群',
  glutes: '臀肌',
  adductors: '內收肌群',
};

export type TrainingType = 'strength' | 'running';

export const RUNNING_PHASES = [
  'warmup',
  'coordination',
  'plyometrics',
  'drills',
  'build_up',
  'main',
  'cooldown',
] as const;

export type RunningPhase = (typeof RUNNING_PHASES)[number];

export const RUNNING_PHASE_LABELS: Readonly<Record<RunningPhase, string>> = {
  warmup: '熱身',
  coordination: '協調／繩梯',
  plyometrics: '增強式跳躍',
  drills: '跑姿操',
  build_up: '漸速跑',
  main: '主課表',
  cooldown: '收操',
};

export type DateOnly = string; // An existing Gregorian date in YYYY-MM-DD form after validation.

export type NumberOrRange = number | readonly [number, number];
export type RestValue = NumberOrRange | string;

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
  note?: string;
}>;

export type PlannedSession = Readonly<{
  sessionId: string;
  date: DateOnly;
  title: string;
  exercises: readonly PlannedExercise[];
}>;

export type StrengthProgram = Readonly<{
  schemaVersion: 1;
  programId: string;
  cycleId?: string;
  trainingType?: 'strength';
  planRevision?: number;
  name: string;
  goal: string;
  startDate: DateOnly;
  endDate: DateOnly;
  sessions: readonly PlannedSession[];
}>;

export type RunningSegment = Readonly<{
  distanceM: NumberOrRange;
  targetTimeSec?: NumberOrRange;
  restAfterSec?: NumberOrRange;
  recovery?: RestValue;
  notes?: string;
}>;

export type RunningPlannedGroup = Readonly<{
  sets: number;
  reps: number;
  distanceM?: NumberOrRange;
  durationSec?: NumberOrRange;
  targetTimeSec?: NumberOrRange;
  effortPct?: NumberOrRange;
  effortPctByRep?: readonly number[];
  repRestSec?: RestValue;
  setRestSec?: RestValue;
  recovery?: RestValue;
  segments?: readonly RunningSegment[];
  notes?: string;
}>;

export type RunningPlannedExercise = Readonly<{
  exerciseId: string;
  exerciseKey: string;
  name: string;
  phase: RunningPhase;
  plannedGroups: readonly RunningPlannedGroup[];
  note?: string;
  notes?: string;
}>;

export type MainDistanceSource = 'computed' | 'declared';

export type RunningSourceActualSegment = Readonly<{
  distanceM: number;
  timeSec?: number | null;
  restAfterSec?: RestValue;
  completed?: boolean;
  notes?: string;
}>;

export type RunningSourceActualSegmentRep = Readonly<{
  setIndex?: number;
  repIndex?: number;
  restSec?: RestValue;
  skipped?: boolean;
  segments: readonly RunningSourceActualSegment[];
  notes?: string;
}>;

export type RunningSourceActualExercise = Readonly<{
  exerciseId: string;
  sets?: number;
  reps?: number;
  distanceM?: NumberOrRange;
  timesSec?: readonly (number | null)[];
  repRestSec?: RestValue;
  setRestSec?: RestValue;
  recovery?: RestValue;
  segmentReps?: readonly RunningSourceActualSegmentRep[];
  completed?: boolean;
  notes?: string;
}>;

export type RunningSourceActual = Readonly<{
  exerciseId?: string;
  distanceM?: NumberOrRange;
  sets?: number;
  reps?: number;
  timesSec?: readonly (number | null)[];
  repRestSec?: RestValue;
  setRestSec?: RestValue;
  recovery?: RestValue;
  segmentReps?: readonly RunningSourceActualSegmentRep[];
  exercises?: readonly RunningSourceActualExercise[];
  status?: 'in_progress' | 'completed';
  notes?: string;
}>;

export type RunningPlannedSession = Readonly<{
  sessionId: string;
  date: DateOnly;
  title: string;
  category?: string;
  maxDurationMin?: number;
  mainDistanceM?: number;
  mainDistanceSource?: MainDistanceSource;
  actual?: RunningSourceActual;
  exercises: readonly RunningPlannedExercise[];
}>;

export type RunningProgram = Readonly<{
  schemaVersion: 1;
  programId: string;
  cycleId?: string;
  trainingType: 'running';
  planRevision?: number;
  name: string;
  goal: string;
  startDate: DateOnly;
  endDate: DateOnly;
  missingPlanDates?: readonly DateOnly[];
  fieldNotes?: readonly string[];
  categoryOverrides?: Readonly<Record<string, string>>;
  sessions: readonly RunningPlannedSession[];
}>;

export type Program = StrengthProgram | RunningProgram;

export function getTrainingType(program: Program): TrainingType {
  return program.trainingType === 'running' ? 'running' : 'strength';
}

export function isRunningProgram(program: Program): program is RunningProgram {
  return program.trainingType === 'running';
}

export function isStrengthProgram(program: Program): program is StrengthProgram {
  return program.trainingType !== 'running';
}

export function getCycleId(program: Program): string {
  return program.cycleId?.trim() ? program.cycleId : program.programId;
}

export type ExerciseDefinition = Readonly<{
  exerciseKey: string;
  name: string;
  englishName?: string;
  primaryMuscle: MuscleGroup;
  secondaryMuscles?: readonly MuscleGroup[];
  equipment?: string;
  aliases: readonly string[];
  isCustom: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  revision: number;
  userId?: string;
}>;

export type ExerciseKeyMapping = Readonly<{
  sourceKey: string;
  targetExerciseKey: string;
  sourceName?: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  userId?: string;
}>;

export type PlannedExerciseSnapshot = Readonly<{
  exerciseKey: string;
  name: string;
  primaryMuscle: MuscleGroup;
  plannedGroups: readonly SetGroup[];
  note?: string;
}>;

export type ActualSetRecord = Readonly<{
  setId: string;
  setIndex: number;
  weightKg: number;
  reps: number;
  completed: boolean;
  rpe?: number;
  rir?: number;
  restSec?: number;
  note?: string;
  completedAt?: string;
}>;

export type DailyExerciseRecord = Readonly<{
  instanceId: string;
  source: 'planned' | 'custom';
  exerciseKey: string;
  name: string;
  primaryMuscle: MuscleGroup;
  actualGroups: readonly SetGroup[];
  actualSets?: readonly ActualSetRecord[];
  plannedSnapshot?: PlannedExerciseSnapshot;
  replacedFromInstanceId?: string;
  legacyGroupsOrderUnknown?: boolean;
  completed: boolean;
  removedFromDay?: boolean;
  note?: string;
}>;

export type RunningActualSegment = Readonly<{
  segmentIndex: number;
  distanceM: number | null;
  timeSec: number | null;
  restAfterSec?: RestValue | null;
  completed: boolean;
  notes?: string;
}>;

export type RunningActualRep = Readonly<{
  repId: string;
  setIndex: number;
  repIndex: number;
  distanceM: number | null;
  timeSec: number | null;
  restSec?: RestValue | null;
  completed: boolean;
  skipped?: boolean;
  segments?: readonly RunningActualSegment[];
  notes?: string;
}>;

export type RunningExerciseRecord = Readonly<{
  instanceId: string;
  source: 'planned' | 'custom';
  exerciseKey: string;
  name: string;
  phase: RunningPhase;
  completed: boolean;
  removedFromDay?: boolean;
  reps: readonly RunningActualRep[];
  plannedGroupsSnapshot?: readonly RunningPlannedGroup[];
  note?: string;
}>;

export type RunningSessionRecord = Readonly<{
  recordId: string;
  source: 'planned' | 'unplanned';
  sessionId?: string;
  planRevision?: number;
  importActualId?: string;
  title: string;
  category?: string;
  status: 'in_progress' | 'completed';
  plannedMainDistanceM?: number | null;
  plannedMainDistanceSource?: MainDistanceSource;
  plannedDeclaredMainDistanceM?: number;
  plannedComputedMainDistanceM?: number | null;
  exercises: readonly RunningExerciseRecord[];
  rawActual?: RunningSourceActual;
  rawActualMatchesPlan?: boolean;
  rawActualUnmappedReason?: string;
  note?: string;
  updatedAt: string;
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
  recordType?: TrainingType;
  formatVersion?: number;
  exercises: readonly DailyExerciseRecord[];
  runningSessions?: readonly RunningSessionRecord[];
  updatedAt: string;
  localRevision: number;
  syncStatus: SyncStatus;
}>;
