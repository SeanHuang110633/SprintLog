import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import type { DailyRecord, Program } from '../../domain/types';
import { projectPlannedExercises } from '../../domain/dailyRecords';
import { BackupService } from '../backup/service';
import { CloudApi } from './api';
import { CloudService } from './service';
import type { CloudItem, CloudSnapshot } from './protocol';

const program: Program = {
  schemaVersion: 1, programId: 'p1', name: '第一週期', goal: '',
  startDate: '2026-10-25', endDate: '2026-10-25',
  sessions: [{ sessionId: 's1', date: '2026-10-25', title: '訓練',
    exercises: [{ exerciseId: 'e1', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads',
      plannedGroups: [{ sets: 2, reps: 8, weightKg: 60 }] }] }],
};

class FakeApi extends CloudApi {
  programs: CloudItem<Program>[] = [];
  records: CloudItem<DailyRecord>[] = [];
  writes = 0;
  onRecordWrite?: () => Promise<void>;
  override async snapshot(): Promise<CloudSnapshot> {
    return { userId: 'owner@example.com', programs: structuredClone(this.programs), records: structuredClone(this.records) };
  }
  override async putProgram(data: Program, expectedRevision: number | null): Promise<CloudItem<Program>> {
    this.writes++;
    const existing = this.programs.find((item) => item.data.programId === data.programId);
    if (existing && expectedRevision !== existing.revision) throw new Error('版本衝突');
    const item = { data, revision: (existing?.revision ?? 0) + 1 };
    this.programs = [item];
    return item;
  }
  override async putRecord(data: DailyRecord, expectedRevision: number | null): Promise<CloudItem<DailyRecord>> {
    this.writes++;
    const existing = this.records.find((item) => item.data.programId === data.programId && item.data.date === data.date);
    if (existing && expectedRevision !== existing.revision) throw new Error('版本衝突');
    const item = { data, revision: (existing?.revision ?? 0) + 1 };
    this.records = [item];
    await this.onRecordWrite?.();
    return item;
  }
}

const databases: { close(): void; name: string }[] = [];
afterEach(() => { for (const db of databases.splice(0)) { db.close(); indexedDB.deleteDatabase(db.name); } });

async function setup() {
  const db = await openSprintLogDb(`cloud-test-${crypto.randomUUID()}`);
  databases.push(db);
  const repository = new TrainingRepository(db);
  await repository.importProgram(program);
  const api = new FakeApi();
  const service = new CloudService(repository, new BackupService(db), api);
  await service.confirmBindLocalWorkspace('owner@example.com');
  return { repository, api, service };
}

describe('CloudService', () => {
  it('uploads old local data once and confirms revisions without relying on Google sync flags', async () => {
    const { repository, api, service } = await setup();
    const record = await repository.updateDailyRecord('p1', '2026-10-25', () => projectPlannedExercises(program, '2026-10-25'));
    await repository.confirmRecordUpload('legacy-google-id', record, JSON.stringify(record));
    const first = await service.sync();
    expect(first).toMatchObject({ programs: 1, records: 1, conflicts: [], errors: [] });
    expect(api.writes).toBe(2);
    await service.sync();
    expect(api.writes).toBe(2);
    expect((await repository.getDailyRecord('p1', '2026-10-25'))?.syncStatus).toBe('synced');
  });

  it('keeps a newer local edit dirty when an older snapshot finishes uploading', async () => {
    const { repository, api, service } = await setup();
    await repository.updateDailyRecord('p1', '2026-10-25', () => projectPlannedExercises(program, '2026-10-25'));
    api.onRecordWrite = async () => {
      await repository.updateDailyRecord('p1', '2026-10-25', (items) => items, new Date('2026-10-25T14:00:00.000Z'));
    };
    await service.sync();
    expect((await repository.getDailyRecord('p1', '2026-10-25'))?.syncStatus).toBe('dirty');
    expect((await repository.getCloudVersion('owner@example.com', 'record', 'p1', '2026-10-25'))?.revision).toBe(1);
  });

  it('previews and restores a missing cloud record with a local checkpoint', async () => {
    const { repository, api, service } = await setup();
    const remoteRecord: DailyRecord = {
      programId: 'p1', date: '2026-10-25',
      exercises: projectPlannedExercises(program, '2026-10-25'),
      updatedAt: '2026-10-25T12:00:00.000Z', localRevision: 1, syncStatus: 'dirty',
    };
    api.programs = [{ data: program, revision: 1 }];
    api.records = [{ data: remoteRecord, revision: 1 }];
    const preview = await service.previewRestore();
    expect(preview.backup.items.find((item) => item.kind === 'record')?.status).toBe('new');
    const result = await service.applyRestore(preview, new Map([
      ['program:p1', 'cloud'], ['record:["p1","2026-10-25"]', 'cloud'],
    ]));
    expect(result).toMatchObject({ importedPrograms: 0, importedRecords: 1 });
    expect(result.checkpointId).toBeTruthy();
    expect((await repository.getDailyRecord('p1', '2026-10-25'))?.syncStatus).toBe('synced');
  });
});
