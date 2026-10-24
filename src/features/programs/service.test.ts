import 'fake-indexeddb/auto';
import { deleteDB } from 'idb';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import type { Program } from '../../domain/types';
import { ProgramService } from './service';

const program: Program = {
  schemaVersion: 1, programId: 'p1', name: '訓練週期', goal: '增加力量',
  startDate: '2026-10-05', endDate: '2026-10-18',
  sessions: [
    { sessionId: 'one', date: '2026-10-05', title: 'A', exercises: [{
      exerciseId: 'squat', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads',
      plannedGroups: [{ sets: 4, reps: 8, weightKg: 80 }],
    }] },
    { sessionId: 'two', date: '2026-10-05', title: 'B', exercises: [{
      exerciseId: 'curl', exerciseKey: 'curl', name: '彎舉', primaryMuscle: 'biceps',
      plannedGroups: [{ sets: 2, reps: 10, weightKg: 10 }],
    }] },
    { sessionId: 'three', date: '2026-10-13', title: 'C', exercises: [] },
  ],
};
let name: string;
let db: Awaited<ReturnType<typeof openSprintLogDb>>;
let repository: TrainingRepository;
let service: ProgramService;

beforeEach(async () => {
  name = `program-test-${crypto.randomUUID()}`;
  db = await openSprintLogDb(name);
  repository = new TrainingRepository(db);
  service = new ProgramService(repository);
});
afterEach(async () => { db.close(); await deleteDB(name); });

it('previews unique training dates, exercises and weekly muscle targets', () => {
  const result = service.previewJson(JSON.stringify(program));
  expect(result.success).toBe(true);
  if (!result.success) return;
  expect(result.preview?.trainingDays).toBe(2);
  expect(result.preview?.exerciseCount).toBe(2);
  expect(result.preview?.weeklyTargets).toHaveLength(2);
  expect(result.preview?.weeklyTargets[0].setsByMuscle.quads).toBe(4);
  expect(result.preview?.weeklyTargets[0].setsByMuscle.biceps).toBe(2);
});

it('rejects invalid input without writing, including missing muscle and malformed JSON', async () => {
  const invalid = JSON.parse(JSON.stringify(program));
  delete invalid.sessions[0].exercises[0].primaryMuscle;
  const result = service.previewJson(JSON.stringify(invalid));
  expect(result.success).toBe(false);
  if (!result.success) expect(result.errors[0].path).toBe('$.sessions[0].exercises[0].primaryMuscle');
  expect(service.previewJson('{bad').success).toBe(false);
  await expect(repository.importProgram(invalid)).rejects.toThrow();
  expect(await service.listPrograms()).toHaveLength(0);
});

it('imports once, rejects conflicting content, and persists selection and metadata without changing records', async () => {
  const preview = service.previewJson(JSON.stringify(program));
  if (!preview.success || !preview.preview) throw new Error('預期合法預覽');
  expect(await service.listPrograms()).toHaveLength(0);
  expect(await service.confirmImport(preview.preview)).toBe('new');
  expect(await service.confirmImport(preview.preview)).toBe('duplicate');
  expect(await service.getActiveProgramId()).toBe('p1');
  const conflict = service.previewJson(JSON.stringify({ ...program, sessions: [] }));
  if (!conflict.success || !conflict.preview) throw new Error('預期合法預覽');
  expect(await service.confirmImport(conflict.preview)).toBe('conflict');
  expect((await repository.getProgram('p1'))?.sessions).toHaveLength(3);
  await repository.updateDailyRecord('p1', '2026-10-05', (items) => items);
  const record = await repository.getDailyRecord('p1', '2026-10-05');
  const metadata = await service.updateMetadata('p1', { name: '新名稱', goal: '新目標' });
  expect(metadata.metadataSyncStatus).toBe('dirty');
  expect(metadata.program.sessions).toEqual(program.sessions);
  expect(await repository.getDailyRecord('p1', '2026-10-05')).toEqual(record);
  expect(await service.confirmImport(service.previewJson(JSON.stringify({ ...program, programId: 'p2' })).preview!)).toBe('new');
  await service.setActiveProgramId('p2');
  db.close();
  db = await openSprintLogDb(name);
  repository = new TrainingRepository(db);
  service = new ProgramService(repository);
  expect(await service.getActiveProgramId()).toBe('p2');
  expect((await service.listPrograms()).map((entry) => entry.program.name).sort()).toEqual(['新名稱', '訓練週期']);
  expect(await repository.getDailyRecord('p1', '2026-10-05')).toEqual(record);
});
