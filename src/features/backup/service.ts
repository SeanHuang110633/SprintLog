import type { IDBPDatabase } from 'idb';
import { compareProgramContent, programContentSignature } from '../../domain/programs';
import { getCycleId, isRunningProgram } from '../../domain/types';
import type { DailyRecord } from '../../domain/types';
import type { SprintLogDb, StoredProgram } from '../../db/schema';
import { parseBackupJson } from './format';
import type { BackupData, BackupParseResult } from './format';

export type BackupItem = Readonly<{
  key: string;
  programId: string;
  kind: 'program' | 'record';
  label: string;
  status: 'new' | 'identical' | 'conflict';
  contentConflict?: boolean;
  localUnsynced?: boolean;
}>;
export type BackupPreview = Readonly<{
  data: BackupData;
  items: readonly BackupItem[];
  hasUnsyncedConflicts: boolean;
}>;

function recordKey(record: Pick<DailyRecord, 'programId' | 'date'>): string {
  return `record:${JSON.stringify([record.programId, record.date])}`;
}

function recordSignature(record: DailyRecord): string {
  if (record.recordType === 'running') {
    const rest: Record<string, unknown> = { ...record };
    delete rest.syncStatus;
    return JSON.stringify(rest);
  }
  return JSON.stringify({
    programId: record.programId,
    date: record.date,
    exercises: record.exercises.map((exercise) => ({
      instanceId: exercise.instanceId,
      source: exercise.source,
      exerciseKey: exercise.exerciseKey,
      name: exercise.name,
      primaryMuscle: exercise.primaryMuscle,
      actualGroups: exercise.actualGroups.map((group) => ({
        sets: group.sets, reps: group.reps, weightKg: group.weightKg,
      })),
      completed: exercise.completed,
      removedFromDay: exercise.removedFromDay ?? false,
      ...(exercise.note !== undefined ? { note: exercise.note } : {}),
    })),
    updatedAt: record.updatedAt,
    localRevision: record.localRevision,
  });
}

function compareRecord(existing: DailyRecord | undefined, incoming: DailyRecord): BackupItem['status'] {
  if (!existing) return 'new';
  return recordSignature(existing) === recordSignature(incoming) ? 'identical' : 'conflict';
}

function compareBackupProgram(existing: StoredProgram | undefined, incoming: BackupData['programs'][number]): BackupItem['status'] {
  if (!existing) return 'new';
  return compareProgramContent(existing.program, incoming) === 'duplicate'
    && existing.program.name === incoming.name
    && existing.program.goal === incoming.goal
    && getCycleId(existing.program) === getCycleId(incoming)
    && JSON.stringify(isRunningProgram(existing.program) ? existing.program.categoryOverrides ?? {} : {})
      === JSON.stringify(isRunningProgram(incoming) ? incoming.categoryOverrides ?? {} : {})
    ? 'identical'
    : 'conflict';
}

export class BackupService {
  constructor(private readonly db: IDBPDatabase<SprintLogDb>) {}

  async exportData(): Promise<BackupData> {
    const transaction = this.db.transaction(['programs', 'dailyRecords', 'settings'], 'readonly');
    const programs = await transaction.objectStore('programs').getAll();
    const dailyRecords = await transaction.objectStore('dailyRecords').getAll();
    const active = await transaction.objectStore('settings').get('activeProgramId');
    const activeCycle = await transaction.objectStore('settings').get('activeCycleId');
    await transaction.done;
    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      activeProgramId: active?.key === 'activeProgramId' ? active.value : null,
      ...(activeCycle?.key === 'activeCycleId' ? { activeCycleId: activeCycle.value } : {}),
      programs: programs.map((entry) => entry.program),
      dailyRecords,
    };
  }

  async exportJson(): Promise<string> { return JSON.stringify(await this.exportData(), null, 2); }

  parseJson(text: string): BackupParseResult { return parseBackupJson(text); }

  async previewImport(text: string): Promise<BackupPreview | { errors: readonly { path: string; reason: string }[] }> {
    const parsed = parseBackupJson(text);
    if (!parsed.success) return { errors: parsed.errors };
    const transaction = this.db.transaction(['programs', 'dailyRecords'], 'readonly');
    const items: BackupItem[] = [];
    for (const program of parsed.data.programs) {
      const existing = await transaction.objectStore('programs').get(program.programId);
      const status = compareBackupProgram(existing, program);
      const contentConflict = existing
        ? (!isRunningProgram(program) && compareProgramContent(existing.program, program) === 'conflict')
        : false;
      items.push({
        key: `program:${program.programId}`,
        programId: program.programId,
        kind: 'program',
        label: `${program.name}（${program.programId}）`,
        status,
        contentConflict,
        localUnsynced: status === 'conflict' && existing?.metadataSyncStatus === 'dirty',
      });
    }
    for (const record of parsed.data.dailyRecords) {
      const existing = await transaction.objectStore('dailyRecords').get([record.programId, record.date]);
      const status = compareRecord(existing, record);
      items.push({
        key: recordKey(record),
        programId: record.programId,
        kind: 'record',
        label: `${record.programId} · ${record.date}`,
        status,
        localUnsynced: status === 'conflict' && existing !== undefined && existing.syncStatus !== 'synced',
      });
    }
    await transaction.done;
    return {
      data: parsed.data,
      items,
      hasUnsyncedConflicts: items.some((item) => item.localUnsynced),
    };
  }

  async getCheckpoint(backupId: string): Promise<string | null> {
    return (await this.db.get('backupSnapshots', backupId))?.json ?? null;
  }

  async listCheckpoints(): Promise<readonly { backupId: string; createdAt: string }[]> {
    return (await this.db.getAll('backupSnapshots'))
      .map(({ backupId, createdAt }) => ({ backupId, createdAt }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** A durable checkpoint is committed before any import writes begin. */
  async applyImport(preview: BackupPreview, selectedKeys: readonly string[]): Promise<{
    checkpointId: string;
    importedPrograms: number;
    importedRecords: number;
  }> {
    const selected = new Set(selectedKeys);
    const replacedProgramIds = new Set(preview.items.filter((item) => item.kind === 'program' && item.contentConflict && selected.has(item.key))
      .map((item) => item.key.slice('program:'.length)));
    const candidates = preview.items.filter((item) => selected.has(item.key) && (
      item.status !== 'identical' || (item.kind === 'record' && replacedProgramIds.has(item.programId))
    ));
    if (candidates.length === 0) throw new Error('請選擇要匯入的項目');
    if (selectedKeys.some((key) => !preview.items.some((item) => item.key === key))) throw new Error('包含未知的匯入項目');

    const checkpointId = crypto.randomUUID();
    const checkpointJson = await this.exportJson();
    const checkpoint = this.db.transaction('backupSnapshots', 'readwrite');
    await checkpoint.store.put({ backupId: checkpointId, createdAt: new Date().toISOString(), json: checkpointJson });
    await checkpoint.done;

    const transaction = this.db.transaction(['programs', 'dailyRecords', 'settings'], 'readwrite');
    let importedPrograms = 0;
    let importedRecords = 0;
    try {
      const programs = transaction.objectStore('programs');
      const records = transaction.objectStore('dailyRecords');
      for (const item of candidates.filter((entry) => entry.kind === 'program')) {
        const incoming = preview.data.programs.find((program) => `program:${program.programId}` === item.key)!;
        const existing = await programs.get(incoming.programId);
        if (compareBackupProgram(existing, incoming) !== item.status) throw new Error('本機資料已變更，請重新預覽備份');
        if (item.status === 'conflict' && existing && !isRunningProgram(incoming) && compareProgramContent(existing.program, incoming) === 'conflict') {
          const priorRecords = await records.getAll(IDBKeyRange.bound([incoming.programId, '0000-01-01'], [incoming.programId, '9999-12-31']));
          if (priorRecords.some((record) => !selected.has(recordKey(record)))) {
            throw new Error('要替換週期，必須同時選擇該週期所有既有每日紀錄');
          }
        }
        const stored: StoredProgram = {
          programId: incoming.programId,
          program: incoming,
          programHash: programContentSignature(incoming),
          importedAt: new Date().toISOString(),
          metadataSyncStatus: 'dirty',
        };
        await programs.put(stored);
        importedPrograms += 1;
      }
      for (const item of candidates.filter((entry) => entry.kind === 'record')) {
        const incoming = preview.data.dailyRecords.find((record) => recordKey(record) === item.key)!;
        const existing = await records.get([incoming.programId, incoming.date]);
        if (compareRecord(existing, incoming) !== item.status) throw new Error('本機資料已變更，請重新預覽備份');
        const storedProgram = await programs.get(incoming.programId);
        const backupProgram = preview.data.programs.find((program) => program.programId === incoming.programId)!;
        if (!storedProgram) {
          throw new Error('每日紀錄的週期尚未匯入，或內容與本機週期不同');
        }
        if (!isRunningProgram(backupProgram) && compareProgramContent(storedProgram.program, backupProgram) !== 'duplicate') {
          throw new Error('每日紀錄的週期尚未匯入，或內容與本機週期不同');
        }
        await records.put({ ...incoming, syncStatus: 'dirty' });
        importedRecords += 1;
      }
      const settings = transaction.objectStore('settings');
      const active = await settings.get('activeProgramId');
      if (!active && preview.data.activeProgramId && await programs.get(preview.data.activeProgramId)) {
        await settings.put({ key: 'activeProgramId', value: preview.data.activeProgramId });
      }
      const activeCycle = await settings.get('activeCycleId');
      if (!activeCycle && preview.data.activeCycleId) {
        const allStored = await programs.getAll();
        if (allStored.some((entry) => getCycleId(entry.program) === preview.data.activeCycleId)) {
          await settings.put({ key: 'activeCycleId', value: preview.data.activeCycleId });
        }
      }
      await transaction.done;
      return { checkpointId, importedPrograms, importedRecords };
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }
}
