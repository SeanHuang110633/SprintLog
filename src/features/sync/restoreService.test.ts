import 'fake-indexeddb/auto';
import { deleteDB } from 'idb';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import type { DailyRecord, Program } from '../../domain/types';
import { projectPlannedExercises } from '../../domain/dailyRecords';
import { BackupService } from '../backup/service';
import { RestoreService } from './restoreService';
import { recordRaw, SheetsClient } from './sheets';

const date = '2026-10-06';
const program: Program = {
  schemaVersion: 1, programId: 'p', name: '週期', goal: '', startDate: date, endDate: date,
  sessions: [{ sessionId: 's', date, title: 'A', exercises: [{ exerciseId: 'e', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads', plannedGroups: [{ sets: 2, reps: 8, weightKg: 80 }] }] }],
};
const record: DailyRecord = {
  programId: 'p', date, exercises: projectPlannedExercises(program, date).map((exercise) => ({ ...exercise, completed: true })),
  updatedAt: '2026-10-06T12:00:00.000Z', localRevision: 1, syncStatus: 'synced',
};
class FakeCloud extends SheetsClient {
  raw = recordRaw(record);
  constructor() { super('sheet', 'token'); }
  override async sheets() { return [{ sheetId: 1, title: '_APP_META', hidden: true }, { sheetId: 2, title: '週期' }]; }
  override async meta() { return [{ programId: 'p', sheetId: 2, program, keys: ['squat'], row: 2, updatedAt: record.updatedAt }]; }
  override async rows() { return [{ row: 2, date, raw: this.raw, updatedAt: record.updatedAt, version: '1' }]; }
}
let name: string;
let db: Awaited<ReturnType<typeof openSprintLogDb>>;
let repo: TrainingRepository;
let cloud: FakeCloud;
let service: RestoreService;
beforeEach(async () => {
  name = `restore-${crypto.randomUUID()}`;
  db = await openSprintLogDb(name);
  repo = new TrainingRepository(db);
  cloud = new FakeCloud();
  service = new RestoreService(repo, new BackupService(db), () => cloud);
});
afterEach(async () => { db.close(); await deleteDB(name); });

it('previews and restores full raw records with a local checkpoint', async () => {
  const preview = await service.preview('sheet', 'token');
  expect(preview.backup.items.map((item) => item.status)).toEqual(['new', 'new']);
  const choices = new Map(preview.backup.items.map((item) => [item.key, 'cloud' as const]));
  const applied = await service.apply('sheet', 'token', preview, choices);
  expect(applied).toMatchObject({ importedPrograms: 1, importedRecords: 1 });
  expect(applied.checkpointId).toBeTruthy();
  expect(await repo.getProgram('p')).toEqual(program);
  expect((await repo.getDailyRecord('p', date))?.syncStatus).toBe('synced');
  expect((await repo.getSyncBaseline('sheet', 'p', date))?.raw).toBe(cloud.raw);
});

it('refuses a stale preview before changing local data', async () => {
  const preview = await service.preview('sheet', 'token');
  cloud.raw = recordRaw({ ...record, localRevision: 2 });
  const choices = new Map(preview.backup.items.map((item) => [item.key, 'cloud' as const]));
  await expect(service.apply('sheet', 'token', preview, choices)).rejects.toThrow('已變更');
  expect(await repo.getProgram('p')).toBeNull();
});

it('rejects missing raw data instead of reconstructing from visible columns', async () => {
  cloud.raw = '';
  await expect(service.preview('sheet', 'token')).rejects.toThrow('缺少原始紀錄');
});

it('keeps a conflicting local record and records the reviewed cloud baseline', async () => {
  await repo.importProgram(program);
  await repo.updateDailyRecord('p', date, (items) => items.map((item) => ({ ...item, name: '本機修改' })));
  const preview = await service.preview('sheet', 'token');
  const item = preview.backup.items.find((entry) => entry.kind === 'record')!;
  expect(item.status).toBe('conflict');
  await service.apply('sheet', 'token', preview, new Map([[item.key, 'local']]));
  expect((await repo.getDailyRecord('p', date))?.exercises[0].name).toBe('本機修改');
  expect((await repo.getDailyRecord('p', date))?.syncStatus).toBe('dirty');
  expect((await repo.getSyncBaseline('sheet', 'p', date))?.raw).toBe(cloud.raw);
});
