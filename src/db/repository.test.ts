import 'fake-indexeddb/auto';
import { deleteDB, openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { plannedInstanceId } from '../domain/programs';
import { isStrengthProgram } from '../domain/types';
import type { StrengthProgram } from '../domain/types';
import { TrainingService } from '../features/training/service';
import { openSprintLogDb } from './index';
import { TrainingRepository } from './repository';
import type { SprintLogDb } from './schema';

const date = '2026-10-06';
const firstId = plannedInstanceId('lower-a', 'squat');
const secondId = plannedInstanceId('lower-b', 'row');
const plan: StrengthProgram = {
  schemaVersion: 1,
  programId: 'plan-a',
  name: '測試週期',
  goal: '',
  startDate: '2026-10-06',
  endDate: '2026-10-26',
  sessions: [
    { sessionId: 'lower-a', date, title: 'A', exercises: [{
      exerciseId: 'squat', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads',
      plannedGroups: [{ sets: 4, reps: 8, weightKg: 80 }],
    }] },
    { sessionId: 'lower-b', date, title: 'B', exercises: [{
      exerciseId: 'row', exerciseKey: 'row', name: '划船', primaryMuscle: 'back',
      plannedGroups: [{ sets: 3, reps: 10, weightKg: 40 }],
    }] },
  ],
};

let name: string;
let db: Awaited<ReturnType<typeof openSprintLogDb>>;
let repository: TrainingRepository;
let service: TrainingService;

beforeEach(async () => {
  name = `sprint-test-${crypto.randomUUID()}`;
  db = await openSprintLogDb(name);
  repository = new TrainingRepository(db);
  service = new TrainingService(repository);
  expect(await repository.importProgram(plan)).toBe('new');
});

afterEach(async () => {
  db.close();
  await deleteDB(name);
});

describe('IndexedDB daily records', () => {
  it('uses the required keys and indexes and keeps first view unpersisted', async () => {
    expect(db.objectStoreNames.contains('programs')).toBe(true);
    expect(db.objectStoreNames.contains('dailyRecords')).toBe(true);
    expect(db.objectStoreNames.contains('syncMetadata')).toBe(true);
    expect(db.objectStoreNames.contains('settings')).toBe(true);
    const tx = db.transaction('dailyRecords');
    expect(tx.store.keyPath).toEqual(['programId', 'date']);
    expect(tx.store.indexNames.contains('by-program')).toBe(true);
    expect(tx.store.indexNames.contains('by-sync-status')).toBe(true);
    await tx.done;
    const view = await service.getDailyView('plan-a', date);
    expect(view.record).toBeNull();
    expect(view.exercises.map((item) => item.instanceId)).toEqual([firstId, secondId]);
    expect(await repository.getDailyRecord('plan-a', date)).toBeNull();
  });

  it('snapshots all same-day sessions and isolates actual groups from the plan', async () => {
    const projection = await service.getDailyView('plan-a', date);
    (projection.exercises[0].actualGroups[0] as { weightKg: number }).weightKg = 999;
    const storedBefore = await repository.getProgram('plan-a');
    expect(storedBefore && isStrengthProgram(storedBefore) ? storedBefore.sessions[0].exercises[0].plannedGroups[0].weightKg : null).toBe(80);
    const saved = await service.editExercise('plan-a', date, firstId, {
      name: '窄站距深蹲', primaryMuscle: 'hamstrings', actualGroups: [{ sets: 2, reps: 6, weightKg: 95 }],
    });
    expect(saved.exercises).toHaveLength(2);
    expect(saved.exercises[0].actualGroups[0].weightKg).toBe(95);
    expect(saved.localRevision).toBe(1);
    expect(saved.syncStatus).toBe('dirty');
    expect(saved.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    const storedAfter = await repository.getProgram('plan-a');
    expect(storedAfter && isStrengthProgram(storedAfter) ? storedAfter.sessions[0].exercises[0].plannedGroups[0].weightKg : null).toBe(80);
  });

  it('preserves edited groups when unchecking and survives reopening', async () => {
    await service.editExercise('plan-a', date, firstId, {
      name: '深蹲', primaryMuscle: 'quads', actualGroups: [{ sets: 2, reps: 7, weightKg: 85 }],
    });
    expect((await service.setExerciseCompletion('plan-a', date, firstId, true)).localRevision).toBe(2);
    const unchecked = await service.setExerciseCompletion('plan-a', date, firstId, false);
    expect(unchecked.localRevision).toBe(3);
    expect(unchecked.exercises[0]).toMatchObject({ completed: false, actualGroups: [{ sets: 2, reps: 7, weightKg: 85 }] });
    db.close();
    db = await openSprintLogDb(name);
    repository = new TrainingRepository(db);
    service = new TrainingService(repository);
    expect((await service.getDailyView('plan-a', date)).record).toEqual(unchecked);
    expect((await service.setExerciseCompletion('plan-a', date, firstId, true)).exercises[0].actualGroups[0].weightKg).toBe(85);
  });

  it('blocks zero-set completion and rolls back invalid edits without a revision bump', async () => {
    const zero = await service.editExercise('plan-a', date, firstId, {
      name: '深蹲', primaryMuscle: 'quads', actualGroups: [],
    });
    await expect(service.setExerciseCompletion('plan-a', date, firstId, true)).rejects.toThrow('零實際組數');
    expect(await repository.getDailyRecord('plan-a', date)).toEqual(zero);
    expect(() => service.editExercise('plan-a', date, firstId, {
      name: '深蹲', primaryMuscle: 'quads', actualGroups: [{ sets: -1, reps: 5, weightKg: 5 }],
    })).toThrow();
    expect(await repository.getDailyRecord('plan-a', date)).toEqual(zero);
  });

  it('aborts a failed transaction and leaves the previous record intact', async () => {
    const saved = await service.setExerciseCompletion('plan-a', date, firstId, true);
    await expect(repository.updateDailyRecord('plan-a', date, () => {
      throw new Error('simulated failure');
    })).rejects.toThrow('simulated failure');
    expect(await repository.getDailyRecord('plan-a', date)).toEqual(saved);
  });

  it('isolates dates and programs, including after a new import', async () => {
    const first = await service.setRemovedFromDay('plan-a', date, firstId, true);
    expect(first.exercises[0]).toMatchObject({ removedFromDay: true, completed: false });
    const otherDate = await service.addCustomExercise('plan-a', '2026-10-07', 'curl', {
      name: '彎舉', primaryMuscle: 'biceps', actualGroups: [{ sets: 2, reps: 10, weightKg: 10 }],
    });
    expect(otherDate.exercises[0]).toMatchObject({ source: 'custom', completed: false });
    expect((await service.getDailyView('plan-a', date)).exercises).toEqual(first.exercises);
    expect(await repository.importProgram({ ...plan, programId: 'plan-b' })).toBe('new');
    expect((await service.getDailyView('plan-b', date)).record).toBeNull();
    expect(await repository.getDailyRecord('plan-a', date)).toEqual(first);
    expect(await repository.getDailyRecord('plan-a', '2026-10-07')).toEqual(otherDate);
    expect(await repository.importProgram(plan)).toBe('duplicate');
    expect(await repository.importProgram({ ...plan, sessions: [] })).toBe('conflict');
  });

  it('keeps a newer dirty revision when an older upload completes', async () => {
    const first = await service.setExerciseCompletion('plan-a', date, firstId, true);
    expect(await repository.setSyncStatusIfRevision('plan-a', date, first.localRevision, 'syncing')).toBe(true);
    const second = await service.setExerciseCompletion('plan-a', date, firstId, false);
    expect(await repository.setSyncStatusIfRevision('plan-a', date, first.localRevision, 'synced')).toBe(false);
    expect(await repository.getDailyRecord('plan-a', date)).toEqual(second);
    expect(await repository.setSyncStatusIfRevision('plan-a', date, second.localRevision, 'synced')).toBe(true);
    expect((await repository.getDailyRecord('plan-a', date))?.syncStatus).toBe('synced');
  });

  it('serializes concurrent edits to the same record', async () => {
    const [first, second] = await Promise.all([
      service.setExerciseCompletion('plan-a', date, firstId, true),
      service.setExerciseCompletion('plan-a', date, secondId, true),
    ]);
    expect([first.localRevision, second.localRevision].sort()).toEqual([1, 2]);
    const saved = await repository.getDailyRecord('plan-a', date);
    expect(saved?.localRevision).toBe(2);
    expect(saved?.exercises.map((exercise) => exercise.completed)).toEqual([true, true]);
    expect(await db.getAllFromIndex('dailyRecords', 'by-sync-status', 'dirty')).toHaveLength(1);
  });

  it('upgrades a v1 database without clearing records', async () => {
    db.close();
    await deleteDB(name);
    const v1 = await openDB<SprintLogDb>(name, 1, {
      upgrade(database) {
        database.createObjectStore('programs', { keyPath: 'programId' });
        database.createObjectStore('dailyRecords', { keyPath: ['programId', 'date'] });
        database.createObjectStore('settings', { keyPath: 'key' });
      },
    });
    await v1.put('programs', {
      programId: plan.programId, program: plan, programHash: 'old', importedAt: '2026-10-06T00:00:00.000Z',
    });
    await v1.put('dailyRecords', {
      programId: plan.programId, date, exercises: [], updatedAt: '2026-10-06T00:00:00.000Z', localRevision: 7, syncStatus: 'dirty',
    });
    v1.close();
    db = await openSprintLogDb(name);
    repository = new TrainingRepository(db);
    expect((await repository.getDailyRecord('plan-a', date))?.localRevision).toBe(7);
    expect((await repository.getProgram('plan-a'))?.programId).toBe('plan-a');
    expect(db.objectStoreNames.contains('syncMetadata')).toBe(true);
    expect(db.transaction('dailyRecords').store.indexNames.contains('by-program')).toBe(true);
  });
});
