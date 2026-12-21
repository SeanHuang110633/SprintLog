import 'fake-indexeddb/auto';
import { deleteDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import type { Program } from '../../domain/types';
import { projectPlannedExercises } from '../../domain/dailyRecords';
import { SheetsClient } from './sheets';
import type { Cell, CloudRow, ProgramMeta, SheetInfo } from './sheets';
import { SyncService } from './syncService';
import { GoogleApiError } from './googleApi';

const date = '2026-10-06';
const program: Program = {
  schemaVersion: 1, programId: 'plan', name: '測試週期', goal: '', startDate: date, endDate: '2026-10-07',
  sessions: [{ sessionId: 'day', date, title: 'A', exercises: [{
    exerciseId: 'squat', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads', plannedGroups: [{ sets: 2, reps: 8, weightKg: 80 }],
  }] }],
};

class FakeSheets extends SheetsClient {
  sheetList: SheetInfo[] = [{ sheetId: 1, title: 'Sheet1' }];
  metadata: ProgramMeta[] = [];
  cloudRows: CloudRow[] = [];
  writes: { title: string; range: string; values: readonly (readonly Cell[])[] }[] = [];
  loseResponse = false;
  failRows = 0;
  failPutDate: string | null = null;
  duringWrite?: () => Promise<void>;
  constructor() { super('test', 'token'); }
  override async sheets() { return this.sheetList; }
  override async ensureMeta() { if (!this.sheetList.some((sheet) => sheet.title === '_APP_META')) this.sheetList.push({ sheetId: 2, title: '_APP_META', hidden: true }); }
  override async meta() { return this.metadata; }
  override async createProgramSheet(title: string) { const sheet = { sheetId: 3, title }; this.sheetList.push(sheet); return sheet; }
  override async renameSheet(sheetId: number, title: string) { this.sheetList = this.sheetList.map((sheet) => sheet.sheetId === sheetId ? { ...sheet, title } : sheet); }
  override async ensureGrid() { /* Fake grid grows automatically. */ }
  override async ensureHeaders() { this.writes.push({ title: 'header', range: 'A1:Z1', values: [] }); }
  override async putMeta(entry: ProgramMeta) { this.metadata = [entry]; }
  override async rows() {
    if (this.failRows-- > 0) throw new GoogleApiError('rate-limited', 429);
    return this.cloudRows.map((row) => ({ ...row }));
  }
  override async put(title: string, range: string, values: readonly (readonly Cell[])[]) {
    this.writes.push({ title, range, values });
    if (range.startsWith('A1:')) return;
    if (values[0]?.[0] === this.failPutDate) throw new GoogleApiError('forbidden', 403);
    await this.duringWrite?.();
    const row = Number(range.match(/^A(\d+):/)?.[1]);
    const data = values[0];
    const cloud: CloudRow = { row, date: String(data[0]), raw: String(data[1]), updatedAt: String(data[2]), version: String(data[3]) };
    this.cloudRows = [...this.cloudRows.filter((item) => item.row !== row), cloud];
    if (this.loseResponse) { this.loseResponse = false; throw new Error('response lost'); }
  }
}

let name: string;
let db: Awaited<ReturnType<typeof openSprintLogDb>>;
let repository: TrainingRepository;
let cloud: FakeSheets;
beforeEach(async () => {
  name = `sync-${crypto.randomUUID()}`;
  db = await openSprintLogDb(name);
  repository = new TrainingRepository(db);
  cloud = new FakeSheets();
  await repository.importProgram(program);
  await repository.updateDailyRecord('plan', date, () => projectPlannedExercises(program, date).map((exercise) => ({ ...exercise, completed: true })));
});
afterEach(async () => { db.close(); await deleteDB(name); });

it('creates one row, then treats repeat sync and a lost response as idempotent', async () => {
  const service = new SyncService(repository, () => cloud);
  cloud.loseResponse = true;
  expect(await service.sync('sheet', 'token')).toMatchObject({ records: 1, conflicts: [], errors: [] });
  expect(cloud.cloudRows).toHaveLength(1);
  expect((await repository.getDailyRecord('plan', date))?.syncStatus).toBe('synced');
  expect(await service.sync('sheet', 'token')).toMatchObject({ records: 0, conflicts: [], errors: [] });
  expect(cloud.cloudRows).toHaveLength(1);
  expect(cloud.writes.find((write) => write.values[0]?.[0] === date)?.range).toMatch(/^A2:/);
});

it('updates the original date row after a local edit', async () => {
  const service = new SyncService(repository, () => cloud);
  await service.sync('sheet', 'token');
  await repository.updateDailyRecord('plan', date, (items) => items.map((item) => ({ ...item, actualGroups: [{ sets: 3, reps: 6, weightKg: 90 }] })));
  expect(await service.sync('sheet', 'token')).toMatchObject({ records: 1, conflicts: [] });
  expect(cloud.cloudRows).toHaveLength(1);
  expect(JSON.parse(cloud.cloudRows[0].raw).exercises[0].actualGroups[0].weightKg).toBe(90);
});

it('stops on remote edits and preserves the local record', async () => {
  const service = new SyncService(repository, () => cloud);
  await service.sync('sheet', 'token');
  await repository.updateDailyRecord('plan', date, (items) => items);
  cloud.cloudRows[0] = { ...cloud.cloudRows[0], raw: '{"someone":"else"}' };
  const writes = cloud.writes.length;
  const result = await service.sync('sheet', 'token');
  expect(result.conflicts).toEqual(['測試週期 · 2026-10-06']);
  expect(cloud.writes.length).toBe(writes + 1); // header only
  expect((await repository.getDailyRecord('plan', date))?.syncStatus).toBe('conflict');
});

it('keeps a newer local revision dirty when it changes during upload', async () => {
  const service = new SyncService(repository, () => cloud);
  cloud.duringWrite = vi.fn(async () => {
    cloud.duringWrite = undefined;
    await repository.updateDailyRecord('plan', date, (items) => items.map((item) => ({ ...item, name: '新名稱' })));
  });
  await service.sync('sheet', 'token');
  expect((await repository.getDailyRecord('plan', date))?.syncStatus).toBe('dirty');
  expect((await repository.getSyncBaseline('sheet', 'plan', date))?.raw).toBe(cloud.cloudRows[0].raw);
});

it('adds new exercise columns after existing keys and preserves the date row', async () => {
  const service = new SyncService(repository, () => cloud);
  await service.sync('sheet', 'token');
  await repository.updateDailyRecord('plan', date, (items) => [...items, {
    instanceId: 'custom:new', source: 'custom', exerciseKey: 'bench', name: '臥推', primaryMuscle: 'chest',
    actualGroups: [{ sets: 1, reps: 10, weightKg: 50 }], completed: true,
  }]);
  expect(await service.sync('sheet', 'token')).toMatchObject({ records: 1, conflicts: [], errors: [] });
  expect(cloud.metadata[0].keys).toEqual(['squat', 'bench']);
  expect(cloud.cloudRows).toHaveLength(1);
  expect(cloud.writes.filter((write) => write.values[0]?.[0] === date).at(-1)?.values[0].length).toBe(12);
});

it('retries transient failures and leaves data unsynced on final failure', async () => {
  const service = new SyncService(repository, () => cloud);
  cloud.failRows = 2;
  expect(await service.sync('sheet', 'token')).toMatchObject({ records: 1, errors: [] });
  await repository.updateDailyRecord('plan', date, (items) => items);
  cloud.failRows = 3;
  const result = await service.sync('sheet', 'token');
  expect(result.errors).toHaveLength(1);
  expect((await repository.getDailyRecord('plan', date))?.syncStatus).toBe('error');
  expect(cloud.cloudRows).toHaveLength(1);
});

it('renames by stable sheet ID after program metadata changes', async () => {
  const service = new SyncService(repository, () => cloud);
  await service.sync('sheet', 'token');
  await repository.updateProgramMetadata('plan', { name: '新週期名稱', goal: '新目標' });
  const result = await service.sync('sheet', 'token');
  expect(result.errors).toEqual([]);
  expect(cloud.sheetList.find((sheet) => sheet.sheetId === 3)?.title).toBe('新週期名稱');
  expect(cloud.metadata[0].sheetId).toBe(3);
});

it('records partial success without clearing the failed local change', async () => {
  const otherDate = '2026-10-07';
  await repository.updateDailyRecord('plan', otherDate, () => []);
  cloud.failPutDate = otherDate;
  const result = await new SyncService(repository, () => cloud).sync('sheet', 'token');
  expect(result.records).toBe(1);
  expect(result.errors).toHaveLength(1);
  expect((await repository.getDailyRecord('plan', date))?.syncStatus).toBe('synced');
  expect((await repository.getDailyRecord('plan', otherDate))?.syncStatus).toBe('error');
  expect(cloud.cloudRows).toHaveLength(1);
});
