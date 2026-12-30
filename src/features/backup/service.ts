import type { IDBPDatabase } from 'idb';
import { BUILTIN_EXERCISE_MAP } from '../../data/builtinExercises';
import { compareProgramContent, programContentSignature } from '../../domain/programs';
import { getCycleId, isRunningProgram } from '../../domain/types';
import type { DailyRecord, ExerciseDefinition, ExerciseKeyMapping } from '../../domain/types';
import {
  DEFAULT_LOCAL_USER_ID,
  type SprintLogDb,
  type StoredExerciseDefinition,
  type StoredExerciseMapping,
  type StoredProgram,
} from '../../db/schema';
import { parseBackupJson } from './format';
import type { BackupData, BackupParseResult } from './format';

export type BackupItem = Readonly<{
  key: string;
  programId: string;
  kind: 'program' | 'record' | 'exercise' | 'mapping';
  label: string;
  status: 'new' | 'identical' | 'conflict';
  contentConflict?: boolean;
  localUnsynced?: boolean;
}>;

export const BACKUP_KIND_LABELS: Readonly<Record<BackupItem['kind'], string>> = {
  program: '課表',
  record: '每日紀錄',
  exercise: '自訂動作',
  mapping: '動作對應',
};
export type BackupPreview = Readonly<{
  data: BackupData;
  items: readonly BackupItem[];
  hasUnsyncedConflicts: boolean;
}>;

function recordKey(record: Pick<DailyRecord, 'programId' | 'date'>): string {
  return `record:${JSON.stringify([record.programId, record.date])}`;
}

function exerciseItemKey(exerciseKey: string): string {
  return `exercise:${exerciseKey}`;
}

function mappingItemKey(sourceKey: string): string {
  return `mapping:${sourceKey}`;
}

function exerciseSignature(def: ExerciseDefinition): string {
  return JSON.stringify({
    exerciseKey: def.exerciseKey,
    name: def.name,
    englishName: def.englishName ?? null,
    primaryMuscle: def.primaryMuscle,
    secondaryMuscles: def.secondaryMuscles ?? [],
    equipment: def.equipment ?? null,
    aliases: def.aliases,
    isCustom: def.isCustom,
    isActive: def.isActive,
  });
}

function mappingSignature(mapping: ExerciseKeyMapping): string {
  return JSON.stringify({
    sourceKey: mapping.sourceKey,
    targetExerciseKey: mapping.targetExerciseKey,
    sourceName: mapping.sourceName ?? null,
  });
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
    ...(record.formatVersion !== undefined ? { formatVersion: record.formatVersion } : {}),
    exercises: record.exercises.map((exercise) => ({
      instanceId: exercise.instanceId,
      source: exercise.source,
      exerciseKey: exercise.exerciseKey,
      name: exercise.name,
      primaryMuscle: exercise.primaryMuscle,
      actualGroups: exercise.actualGroups.map((group) => ({
        sets: group.sets, reps: group.reps, weightKg: group.weightKg,
      })),
      ...(exercise.actualSets !== undefined ? { actualSets: exercise.actualSets } : {}),
      ...(exercise.plannedSnapshot !== undefined ? { plannedSnapshot: exercise.plannedSnapshot } : {}),
      ...(exercise.replacedFromInstanceId !== undefined ? { replacedFromInstanceId: exercise.replacedFromInstanceId } : {}),
      ...(exercise.legacyGroupsOrderUnknown !== undefined ? { legacyGroupsOrderUnknown: exercise.legacyGroupsOrderUnknown } : {}),
      completed: exercise.completed,
      removedFromDay: exercise.removedFromDay ?? false,
      ...(exercise.note !== undefined ? { note: exercise.note } : {}),
    })),
    updatedAt: record.updatedAt,
    localRevision: record.localRevision,
  });
}

function compareExercise(existing: StoredExerciseDefinition | undefined, incoming: ExerciseDefinition): BackupItem['status'] {
  if (!existing) return 'new';
  return exerciseSignature(existing.definition) === exerciseSignature(incoming) ? 'identical' : 'conflict';
}

function compareMapping(existing: StoredExerciseMapping | undefined, incoming: ExerciseKeyMapping): BackupItem['status'] {
  if (!existing) return 'new';
  return mappingSignature(existing.mapping) === mappingSignature(incoming) ? 'identical' : 'conflict';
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

  private async resolveActiveUserId(): Promise<string> {
    const setting = await this.db.get('settings', 'activeUserId');
    return setting?.key === 'activeUserId' && setting.value.trim()
      ? setting.value.trim().toLowerCase()
      : DEFAULT_LOCAL_USER_ID;
  }

  private async assertWorkspaceAccess(explicitUserId?: string): Promise<string> {
    const [activeUid, ownerSetting] = await Promise.all([
      explicitUserId ? Promise.resolve(explicitUserId.trim().toLowerCase()) : this.resolveActiveUserId(),
      this.db.get('settings', 'localOwnerUserId'),
    ]);
    const owner = ownerSetting?.key === 'localOwnerUserId' && ownerSetting.value.trim()
      ? ownerSetting.value.trim().toLowerCase()
      : null;
    if (owner !== null && activeUid !== owner) {
      throw new Error(
        `目前帳戶（${activeUid}）與本機訓練資料擁有者（${owner}）不一致，已鎖定原帳戶的備份匯出、還原與快照存取。`,
      );
    }
    return activeUid;
  }

  async exportData(userId?: string): Promise<BackupData> {
    const uid = await this.assertWorkspaceAccess(userId);
    const transaction = this.db.transaction(
      ['programs', 'dailyRecords', 'settings', 'exerciseLibrary', 'exerciseMappings'],
      'readonly',
    );
    const programs = await transaction.objectStore('programs').getAll();
    const dailyRecords = await transaction.objectStore('dailyRecords').getAll();
    const active = await transaction.objectStore('settings').get('activeProgramId');
    const activeCycle = await transaction.objectStore('settings').get('activeCycleId');
    const userExercises = await transaction.objectStore('exerciseLibrary').index('by-user').getAll(uid);
    const userMappings = await transaction.objectStore('exerciseMappings').index('by-user').getAll(uid);
    await transaction.done;
    const cleanExercises: ExerciseDefinition[] = userExercises.map((entry) => entry.definition);
    const cleanMappings: ExerciseKeyMapping[] = userMappings.map((entry) => entry.mapping);
    return {
      schemaVersion: 1,
      formatVersions: { program: 1, backup: 2, dailyRecord: 2, exerciseLibrary: 1 },
      exportedAt: new Date().toISOString(),
      activeProgramId: active?.key === 'activeProgramId' ? active.value : null,
      ...(activeCycle?.key === 'activeCycleId' ? { activeCycleId: activeCycle.value } : {}),
      programs: programs.map((entry) => entry.program),
      dailyRecords,
      ...(cleanExercises.length > 0 ? { exercises: cleanExercises } : {}),
      ...(cleanMappings.length > 0 ? { exerciseMappings: cleanMappings } : {}),
    };
  }

  async exportJson(userId?: string): Promise<string> { return JSON.stringify(await this.exportData(userId), null, 2); }

  parseJson(text: string): BackupParseResult { return parseBackupJson(text); }

  async previewImport(text: string, userId?: string): Promise<BackupPreview | { errors: readonly { path: string; reason: string }[] }> {
    const uid = await this.assertWorkspaceAccess(userId);
    const parsed = parseBackupJson(text);
    if (!parsed.success) return { errors: parsed.errors };
    const transaction = this.db.transaction(
      ['programs', 'dailyRecords', 'exerciseLibrary', 'exerciseMappings'],
      'readonly',
    );
    const items: BackupItem[] = [];
    // Order: exercises -> mappings -> programs -> records (ensures references exist before dependent entities)
    for (const def of parsed.data.exercises ?? []) {
      const existing = await transaction.objectStore('exerciseLibrary').get([uid, def.exerciseKey]);
      const status = compareExercise(existing, def);
      items.push({
        key: exerciseItemKey(def.exerciseKey),
        programId: def.exerciseKey,
        kind: 'exercise',
        label: `${def.name}（${def.exerciseKey}）`,
        status,
        localUnsynced: status === 'conflict' && existing !== undefined && existing.syncStatus !== 'synced',
      });
    }
    for (const mapping of parsed.data.exerciseMappings ?? []) {
      const existing = await transaction.objectStore('exerciseMappings').get([uid, mapping.sourceKey]);
      const status = compareMapping(existing, mapping);
      items.push({
        key: mappingItemKey(mapping.sourceKey),
        programId: mapping.sourceKey,
        kind: 'mapping',
        label: `${mapping.sourceKey} → ${mapping.targetExerciseKey}`,
        status,
        localUnsynced: status === 'conflict' && existing !== undefined && existing.syncStatus !== 'synced',
      });
    }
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
    await this.assertWorkspaceAccess();
    return (await this.db.get('backupSnapshots', backupId))?.json ?? null;
  }

  async listCheckpoints(): Promise<readonly { backupId: string; createdAt: string }[]> {
    await this.assertWorkspaceAccess();
    return (await this.db.getAll('backupSnapshots'))
      .map(({ backupId, createdAt }) => ({ backupId, createdAt }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** A durable checkpoint is committed before any import writes begin. */
  async applyImport(preview: BackupPreview, selectedKeys: readonly string[], userId?: string): Promise<{
    checkpointId: string;
    importedPrograms: number;
    importedRecords: number;
    importedExercises: number;
    importedMappings: number;
  }> {
    const uid = await this.assertWorkspaceAccess(userId);
    const selected = new Set(selectedKeys);
    const replacedProgramIds = new Set(preview.items.filter((item) => item.kind === 'program' && item.contentConflict && selected.has(item.key))
      .map((item) => item.key.slice('program:'.length)));
    const candidates = preview.items.filter((item) => selected.has(item.key) && (
      item.status !== 'identical' || (item.kind === 'record' && replacedProgramIds.has(item.programId))
    ));
    if (candidates.length === 0) throw new Error('請選擇要匯入的項目');
    if (selectedKeys.some((key) => !preview.items.some((item) => item.key === key))) throw new Error('包含未知的匯入項目');

    const checkpointId = crypto.randomUUID();
    const checkpointJson = await this.exportJson(uid);
    const checkpoint = this.db.transaction('backupSnapshots', 'readwrite');
    await checkpoint.store.put({ backupId: checkpointId, createdAt: new Date().toISOString(), json: checkpointJson });
    await checkpoint.done;

    const transaction = this.db.transaction(
      ['programs', 'dailyRecords', 'settings', 'exerciseLibrary', 'exerciseMappings'],
      'readwrite',
    );
    let importedPrograms = 0;
    let importedRecords = 0;
    let importedExercises = 0;
    let importedMappings = 0;
    try {
      const programs = transaction.objectStore('programs');
      const records = transaction.objectStore('dailyRecords');
      const exerciseStore = transaction.objectStore('exerciseLibrary');
      const mappingStore = transaction.objectStore('exerciseMappings');

      // 1. Exercises first
      for (const item of candidates.filter((entry) => entry.kind === 'exercise')) {
        const incoming = (preview.data.exercises ?? []).find((def) => exerciseItemKey(def.exerciseKey) === item.key)!;
        const existing = await exerciseStore.get([uid, incoming.exerciseKey]);
        if (compareExercise(existing, incoming) !== item.status) throw new Error('本機動作資料已變更，請重新預覽備份');
        await exerciseStore.put({ userId: uid, exerciseKey: incoming.exerciseKey, definition: incoming, syncStatus: 'dirty' });
        importedExercises += 1;
      }

      // 2. Mappings second
      for (const item of candidates.filter((entry) => entry.kind === 'mapping')) {
        const incoming = (preview.data.exerciseMappings ?? []).find((m) => mappingItemKey(m.sourceKey) === item.key)!;
        const existing = await mappingStore.get([uid, incoming.sourceKey]);
        if (compareMapping(existing, incoming) !== item.status) throw new Error('本機對應關係已變更，請重新預覽備份');
        if (BUILTIN_EXERCISE_MAP.has(incoming.sourceKey) || await exerciseStore.get([uid, incoming.sourceKey])) {
          throw new Error(`不可匯入覆蓋正式動作 Key 的對應關係：${incoming.sourceKey}`);
        }
        await mappingStore.put({ userId: uid, sourceKey: incoming.sourceKey, mapping: incoming, syncStatus: 'dirty' });
        importedMappings += 1;
      }

      // 3. Programs third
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

      // 4. Records fourth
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
      return { checkpointId, importedPrograms, importedRecords, importedExercises, importedMappings };
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }
}
