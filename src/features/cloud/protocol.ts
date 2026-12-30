import type { DailyRecord, ExerciseDefinition, ExerciseKeyMapping, Program } from '../../domain/types';

export type CloudItem<T> = Readonly<{ data: T; revision: number; userId?: string }>;
export type CloudSnapshot = Readonly<{
  userId: string;
  programs: readonly CloudItem<Program>[];
  records: readonly CloudItem<DailyRecord>[];
  exercises?: readonly CloudItem<ExerciseDefinition>[];
  mappings?: readonly CloudItem<ExerciseKeyMapping>[];
}>;

export function programFingerprint(program: Program): string {
  return JSON.stringify(program);
}

/** Transport and device-specific sync flags do not define training content. */
export function recordFingerprint(record: DailyRecord): string {
  if (record.recordType === 'running') {
    const rest: Record<string, unknown> = { ...record };
    delete rest.localRevision;
    delete rest.syncStatus;
    return JSON.stringify(rest);
  }
  return JSON.stringify({
    programId: record.programId,
    date: record.date,
    ...(record.formatVersion !== undefined ? { formatVersion: record.formatVersion } : {}),
    exercises: record.exercises,
    updatedAt: record.updatedAt,
  });
}

export function exerciseFingerprint(def: ExerciseDefinition): string {
  const rest: Record<string, unknown> = { ...def };
  delete rest.userId;
  delete rest.revision;
  return JSON.stringify(rest);
}

export function mappingFingerprint(mapping: ExerciseKeyMapping): string {
  const rest: Record<string, unknown> = { ...mapping };
  delete rest.userId;
  delete rest.revision;
  return JSON.stringify(rest);
}
