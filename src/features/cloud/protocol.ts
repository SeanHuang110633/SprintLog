import type { DailyRecord, Program } from '../../domain/types';

export type CloudItem<T> = Readonly<{ data: T; revision: number }>;
export type CloudSnapshot = Readonly<{
  userId: string;
  programs: readonly CloudItem<Program>[];
  records: readonly CloudItem<DailyRecord>[];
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
    exercises: record.exercises,
    updatedAt: record.updatedAt,
  });
}
