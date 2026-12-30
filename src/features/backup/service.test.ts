import 'fake-indexeddb/auto';
import { deleteDB, openDB } from 'idb';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import type { SprintLogDb } from '../../db/schema';
import { plannedInstanceId } from '../../domain/programs';
import { isStrengthProgram } from '../../domain/types';
import type { StrengthProgram } from '../../domain/types';
import { TrainingService } from '../training/service';
import { parseBackupJson } from './format';
import { BackupService } from './service';

const date = '2026-10-06';
const program: StrengthProgram = {
  schemaVersion: 1, programId: 'backup-plan', name: '備份測試', goal: '', startDate: date, endDate: '2026-10-12',
  sessions: [{ sessionId: 'day', date, title: 'A', exercises: [{
    exerciseId: 'squat', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads',
    plannedGroups: [{ sets: 4, reps: 8, weightKg: 80 }],
  }] }],
};
let sourceName: string;
let targetName: string;
let sourceDb: Awaited<ReturnType<typeof openSprintLogDb>>;
let targetDb: Awaited<ReturnType<typeof openSprintLogDb>>;
let sourceRepo: TrainingRepository;
let targetRepo: TrainingRepository;
let source: BackupService;
let target: BackupService;

beforeEach(async () => {
  sourceName = `backup-source-${crypto.randomUUID()}`;
  targetName = `backup-target-${crypto.randomUUID()}`;
  sourceDb = await openSprintLogDb(sourceName);
  targetDb = await openSprintLogDb(targetName);
  sourceRepo = new TrainingRepository(sourceDb);
  targetRepo = new TrainingRepository(targetDb);
  source = new BackupService(sourceDb);
  target = new BackupService(targetDb);
  await sourceRepo.importProgram(program);
  await sourceRepo.setActiveProgramId(program.programId);
});
afterEach(async () => {
  sourceDb.close(); targetDb.close();
  await deleteDB(sourceName); await deleteDB(targetName);
});

it('round trips programs and full snapshots, keeps a pre-import checkpoint, and marks records dirty', async () => {
  const training = new TrainingService(sourceRepo);
  const id = plannedInstanceId('day', 'squat');
  await training.replaceExerciseForDay(program.programId, date, id, {
    exerciseKey: 'romanian_deadlift', name: '羅馬尼亞硬舉', primaryMuscle: 'hamstrings',
  });
  await training.updateExerciseSets(program.programId, date, id, [
    { weightKg: 80, reps: 8, completed: false },
    { weightKg: 80, reps: 8, completed: false },
    { weightKg: 85, reps: 6, completed: false },
  ]);
  await training.updateExerciseNote(program.programId, date, id, '最後一組 RPE 8.5');
  const record = await training.setExerciseCompletion(program.programId, date, id, true);
  await sourceRepo.setSyncStatusIfRevision(program.programId, date, record.localRevision, 'synced');
  await sourceDb.put('settings', { key: 'spreadsheetId', value: 'private-sheet-marker' });
  const json = await source.exportJson();
  expect(json).not.toContain('private-sheet-marker');
  expect(json).not.toContain('token');
  const preview = await target.previewImport(json);
  if ('errors' in preview) throw new Error(JSON.stringify(preview.errors));
  expect(preview.items.map((item) => item.status)).toEqual(['new', 'new']);
  const applied = await target.applyImport(preview, preview.items.map((item) => item.key));
  expect(applied).toMatchObject({ importedPrograms: 1, importedRecords: 1 });
  expect(await targetRepo.getActiveProgramId()).toBe(program.programId);
  expect((await targetRepo.getDailyRecord(program.programId, date))?.exercises).toEqual(record.exercises);
  expect((await targetRepo.getDailyRecord(program.programId, date))?.syncStatus).toBe('dirty');
  const checkpoint = await target.getCheckpoint(applied.checkpointId);
  expect(JSON.parse(checkpoint!).programs).toEqual([]);
  expect((await target.previewImport(json))).toMatchObject({ items: [{ status: 'identical' }, { status: 'identical' }] });
});

it('rejects damaged, unsupported and duplicate payloads without writing anything', async () => {
  const base = JSON.parse(await source.exportJson());
  expect(parseBackupJson('{bad')).toEqual({ success: false, errors: [{ path: '$', reason: 'JSON 格式錯誤' }] });
  const unsupported = parseBackupJson(JSON.stringify({ ...base, schemaVersion: 2 }));
  expect(unsupported.success).toBe(false);
  const secret = parseBackupJson(JSON.stringify({ ...base, accessToken: 'secret' }));
  expect(secret.success).toBe(false);
  const duplicated = parseBackupJson(JSON.stringify({ ...base, programs: [program, program] }));
  expect(duplicated.success).toBe(false);
  const missingMuscle = JSON.parse(JSON.stringify(program));
  delete missingMuscle.sessions[0].exercises[0].primaryMuscle;
  const invalid = await target.previewImport(JSON.stringify({ ...base, programs: [missingMuscle] }));
  expect(invalid).toMatchObject({ errors: expect.arrayContaining([
    expect.objectContaining({ path: '$.programs[0].sessions[0].exercises[0].primaryMuscle' }),
  ]) });
  await sourceRepo.updateDailyRecord(program.programId, date, (items) => items);
  const withRecord = JSON.parse(await source.exportJson());
  const missingSnapshot = parseBackupJson(JSON.stringify({
    ...withRecord, dailyRecords: [{ ...withRecord.dailyRecords[0], exercises: [] }],
  }));
  expect(missingSnapshot.success).toBe(false);
  const duplicateRecord = parseBackupJson(JSON.stringify({
    ...withRecord, dailyRecords: [withRecord.dailyRecords[0], withRecord.dailyRecords[0]],
  }));
  expect(duplicateRecord.success).toBe(false);
  expect(await targetRepo.listPrograms()).toHaveLength(0);
});

it('requires explicit conflict choices and does not partially overwrite local records', async () => {
  await targetRepo.importProgram({ ...program, sessions: [] });
  const local = await targetRepo.updateDailyRecord(program.programId, date, (items) => items);
  const sourceTraining = new TrainingService(sourceRepo);
  await sourceTraining.setExerciseCompletion(program.programId, date, plannedInstanceId('day', 'squat'), true);
  const json = await source.exportJson();
  const preview = await target.previewImport(json);
  if ('errors' in preview) throw new Error(JSON.stringify(preview.errors));
  expect(preview.items.map((item) => item.status)).toEqual(['conflict', 'conflict']);
  await expect(target.applyImport(preview, [preview.items[1].key])).rejects.toThrow('週期尚未匯入');
  expect(await targetRepo.getDailyRecord(program.programId, date)).toEqual(local);
  expect((await targetRepo.getProgram(program.programId))?.sessions).toEqual([]);
  const applied = await target.applyImport(preview, preview.items.map((item) => item.key));
  expect(applied.importedRecords).toBe(1);
  expect((await targetRepo.getProgram(program.programId))?.sessions).toHaveLength(1);
  expect((await targetRepo.getDailyRecord(program.programId, date))?.exercises[0].completed).toBe(true);
  const checkpoint = JSON.parse((await target.getCheckpoint(applied.checkpointId))!);
  expect(checkpoint.programs[0].sessions).toEqual([]);
  expect(checkpoint.dailyRecords[0].localRevision).toBe(local.localRevision);
});

it('migrates v2 data to v3 without clearing any rows', async () => {
  targetDb.close();
  await deleteDB(targetName);
  const v2 = await openDB<SprintLogDb>(targetName, 2, {
    upgrade(database, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1) {
        database.createObjectStore('programs', { keyPath: 'programId' });
        database.createObjectStore('dailyRecords', { keyPath: ['programId', 'date'] });
        database.createObjectStore('settings', { keyPath: 'key' });
      }
      if (oldVersion < 2) {
        database.createObjectStore('syncMetadata', { keyPath: 'programId' });
        transaction.objectStore('dailyRecords').createIndex('by-program', 'programId');
        transaction.objectStore('dailyRecords').createIndex('by-sync-status', 'syncStatus');
      }
    },
  });
  await v2.put('programs', { programId: program.programId, program, programHash: 'old', importedAt: '2026-10-06T00:00:00.000Z' });
  v2.close();
  targetDb = await openSprintLogDb(targetName);
  targetRepo = new TrainingRepository(targetDb);
  expect((await targetRepo.getProgram(program.programId))?.name).toBe(program.name);
  expect(targetDb.objectStoreNames.contains('backupSnapshots')).toBe(true);
});

it('exports and imports backups containing calves, glutes, and adductors exercises alongside legacy programs', async () => {
  const expanded: StrengthProgram = {
    schemaVersion: 1,
    programId: 'expanded-backup-plan',
    name: '十一肌群備份測試',
    goal: '',
    startDate: date,
    endDate: '2026-10-12',
    sessions: [{
      sessionId: 'day-expanded',
      date,
      title: '下肢與內收',
      exercises: [
        { exerciseId: 'calf-1', exerciseKey: 'calf', name: '站姿單腳提踵', primaryMuscle: 'calves', plannedGroups: [{ sets: 3, reps: 12, weightKg: 10 }] },
        { exerciseId: 'glute-1', exerciseKey: 'glute', name: '單腳臀推', primaryMuscle: 'glutes', plannedGroups: [{ sets: 3, reps: 10, weightKg: 20 }] },
        { exerciseId: 'add-1', exerciseKey: 'adductor', name: '短槓桿哥本哈根棒式', primaryMuscle: 'adductors', plannedGroups: [{ sets: 3, reps: 8, weightKg: 0 }] },
      ],
    }],
  };
  await sourceRepo.importProgram(expanded);
  const training = new TrainingService(sourceRepo);
  await training.setExerciseCompletion(expanded.programId, date, plannedInstanceId('day-expanded', 'add-1'), true);

  const exported = await source.exportJson();
  const preview = await target.previewImport(exported);
  if ('errors' in preview) throw new Error(JSON.stringify(preview.errors));
  const applied = await target.applyImport(preview, preview.items.map((item) => item.key));
  expect(applied).toMatchObject({ importedPrograms: 2, importedRecords: 1 });
  const restoredProgram = await targetRepo.getProgram(expanded.programId);
  expect(restoredProgram && isStrengthProgram(restoredProgram) ? restoredProgram.sessions[0].exercises.map((item) => item.primaryMuscle) : []).toEqual(['calves', 'glutes', 'adductors']);
  const restoredRecord = await targetRepo.getDailyRecord(expanded.programId, date);
  expect(restoredRecord?.exercises.find((item) => item.primaryMuscle === 'adductors')?.completed).toBe(true);
});
