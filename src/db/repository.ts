import type { IDBPDatabase } from 'idb';
import { isDateWithinRange, isValidDateOnly } from '../domain/dateOnly';
import { projectPlannedExercises } from '../domain/dailyRecords';
import { compareProgramContent, programContentSignature, withProgramMetadata } from '../domain/programs';
import { validateProgram } from '../domain/schemas';
import type { DailyExerciseRecord, DailyRecord, DateOnly, Program, SyncStatus } from '../domain/types';
import type { SprintLogDb, StoredProgram } from './schema';

export type DailyView = Readonly<{
  programId: string;
  date: DateOnly;
  exercises: readonly DailyExerciseRecord[];
  record: DailyRecord | null;
}>;

export type ImportResult = 'new' | 'duplicate' | 'conflict';

export class TrainingRepository {
  constructor(private readonly db: IDBPDatabase<SprintLogDb>) {}

  async importProgram(input: unknown, now = new Date()): Promise<ImportResult> {
    const parsed = validateProgram(input);
    if (!parsed.success) throw new Error(`課表驗證失敗：${parsed.errors[0]?.path ?? '$'}`);
    const program = parsed.data;
    const transaction = this.db.transaction('programs', 'readwrite');
    try {
      const store = transaction.objectStore('programs');
      const previous = await store.get(program.programId);
      const comparison = compareProgramContent(previous?.program, program);
      if (comparison === 'new') {
        const stored: StoredProgram = {
          programId: program.programId,
          program,
          programHash: programContentSignature(program),
          importedAt: now.toISOString(),
        };
        await store.put(stored);
      }
      await transaction.done;
      return comparison;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async getProgram(programId: string): Promise<Program | null> {
    return (await this.db.get('programs', programId))?.program ?? null;
  }

  async listPrograms(): Promise<readonly StoredProgram[]> {
    return this.db.getAll('programs');
  }

  async getActiveProgramId(): Promise<string | null> {
    const setting = await this.db.get('settings', 'activeProgramId');
    return setting?.key === 'activeProgramId' ? setting.value : null;
  }

  async setActiveProgramId(programId: string): Promise<void> {
    const transaction = this.db.transaction(['programs', 'settings'], 'readwrite');
    try {
      if (!await transaction.objectStore('programs').get(programId)) throw new Error('找不到週期');
      await transaction.objectStore('settings').put({ key: 'activeProgramId', value: programId });
      await transaction.done;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async getSpreadsheetId(): Promise<string | null> {
    const setting = await this.db.get('settings', 'spreadsheetId');
    return setting?.key === 'spreadsheetId' ? setting.value : null;
  }

  async setSpreadsheetId(id: string): Promise<void> {
    if (!id.trim()) throw new Error('試算表 ID 不可空白');
    await this.db.put('settings', { key: 'spreadsheetId', value: id });
  }

  async updateProgramMetadata(programId: string, metadata: Pick<Program, 'name' | 'goal'>): Promise<StoredProgram> {
    const transaction = this.db.transaction('programs', 'readwrite');
    try {
      const store = transaction.objectStore('programs');
      const previous = await store.get(programId);
      if (!previous) throw new Error('找不到週期');
      const program = withProgramMetadata(previous.program, metadata);
      const changed = program.name !== previous.program.name || program.goal !== previous.program.goal;
      const updated: StoredProgram = {
        ...previous,
        program,
        metadataSyncStatus: changed ? 'dirty' : previous.metadataSyncStatus,
      };
      if (changed) await store.put(updated);
      await transaction.done;
      return updated;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async getDailyRecord(programId: string, date: DateOnly): Promise<DailyRecord | null> {
    this.assertDate(date);
    return (await this.db.get('dailyRecords', [programId, date])) ?? null;
  }

  async listDailyRecords(programId: string, startDate: DateOnly, endDate: DateOnly): Promise<readonly DailyRecord[]> {
    this.assertDate(startDate);
    this.assertDate(endDate);
    if (startDate > endDate) throw new RangeError('結束日期不可早於開始日期');
    return this.db.getAll('dailyRecords', IDBKeyRange.bound([programId, startDate], [programId, endDate]));
  }

  async getWeeklyProgressExpanded(): Promise<boolean> {
    const setting = await this.db.get('settings', 'uiPreferences');
    return setting?.key === 'uiPreferences' ? setting.value.weeklyProgressExpanded !== false : true;
  }

  async setWeeklyProgressExpanded(expanded: boolean): Promise<void> {
    const transaction = this.db.transaction('settings', 'readwrite');
    try {
      const store = transaction.objectStore('settings');
      const previous = await store.get('uiPreferences');
      const value = previous?.key === 'uiPreferences' ? previous.value : {};
      await store.put({ key: 'uiPreferences', value: { ...value, weeklyProgressExpanded: expanded } });
      await transaction.done;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async getDailyView(programId: string, date: DateOnly): Promise<DailyView> {
    this.assertDate(date);
    const transaction = this.db.transaction(['programs', 'dailyRecords'], 'readonly');
    const program = (await transaction.objectStore('programs').get(programId))?.program;
    if (!program) throw new Error('找不到週期');
    this.assertInProgram(date, program);
    const record = (await transaction.objectStore('dailyRecords').get([programId, date])) ?? null;
    await transaction.done;
    return {
      programId,
      date,
      exercises: record?.exercises ?? projectPlannedExercises(program, date),
      record,
    };
  }

  /** Mutation is synchronous so the transaction stays active until put commits. */
  async updateDailyRecord(
    programId: string,
    date: DateOnly,
    mutate: (exercises: readonly DailyExerciseRecord[]) => readonly DailyExerciseRecord[],
    now = new Date(),
  ): Promise<DailyRecord> {
    this.assertDate(date);
    const transaction = this.db.transaction(['programs', 'dailyRecords'], 'readwrite');
    try {
      const program = (await transaction.objectStore('programs').get(programId))?.program;
      if (!program) throw new Error('找不到週期');
      this.assertInProgram(date, program);
      const store = transaction.objectStore('dailyRecords');
      const previous = await store.get([programId, date]);
      const source = previous?.exercises ?? projectPlannedExercises(program, date);
      const exercises = structuredClone(mutate(structuredClone(source)));
      const record: DailyRecord = {
        programId,
        date,
        exercises,
        updatedAt: now.toISOString(),
        localRevision: (previous?.localRevision ?? 0) + 1,
        syncStatus: 'dirty',
      };
      await store.put(record);
      await transaction.done;
      return record;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  /** A stale upload cannot overwrite the status of a newer local edit. */
  async setSyncStatusIfRevision(
    programId: string,
    date: DateOnly,
    expectedRevision: number,
    status: SyncStatus,
  ): Promise<boolean> {
    this.assertDate(date);
    const transaction = this.db.transaction('dailyRecords', 'readwrite');
    try {
      const store = transaction.objectStore('dailyRecords');
      const previous = await store.get([programId, date]);
      if (!previous || previous.localRevision !== expectedRevision) {
        await transaction.done;
        return false;
      }
      await store.put({ ...previous, syncStatus: status });
      await transaction.done;
      return true;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  private assertDate(date: DateOnly): void {
    if (!isValidDateOnly(date)) throw new RangeError(`無效日期：${date}`);
  }

  private assertInProgram(date: DateOnly, program: Program): void {
    if (!isDateWithinRange(date, program)) throw new RangeError('日期不在週期內');
  }
}
