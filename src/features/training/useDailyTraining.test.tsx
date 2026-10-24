import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, expect, it, vi } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import type { Program } from '../../domain/types';
import { TrainingService } from './service';
import { useDailyTraining } from './useDailyTraining';

const name = `sprint-hook-${crypto.randomUUID()}`;
const date = '2026-10-06';
const program: Program = {
  schemaVersion: 1, programId: 'plan', name: '測試', goal: '', startDate: date, endDate: date,
  sessions: [{ sessionId: 'day', date, title: '訓練', exercises: [{
    exerciseId: 'one', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads',
    plannedGroups: [{ sets: 2, reps: 8, weightKg: 80 }],
  }] }],
};
let db: Awaited<ReturnType<typeof openSprintLogDb>>;

afterEach(async () => {
  db?.close();
  await deleteDB(name);
});

it('exposes save failure and retry input without reporting an unsaved record', async () => {
  db = await openSprintLogDb(name);
  const repository = new TrainingRepository(db);
  await repository.importProgram(program);
  const service = new TrainingService(repository);
  const realEdit = service.editExercise.bind(service);
  const spy = vi.spyOn(service, 'editExercise').mockRejectedValueOnce(new Error('磁碟保存失敗'));
  const { result } = renderHook(() => useDailyTraining(service, 'plan', date));
  await waitFor(() => expect(result.current.view?.exercises).toHaveLength(1));
  const instanceId = result.current.view!.exercises[0].instanceId;
  const input = { name: '深蹲', primaryMuscle: 'quads' as const, actualGroups: [{ sets: 3, reps: 6, weightKg: 90 }] };
  await act(async () => {
    await expect(result.current.saveEdit(instanceId, input)).rejects.toThrow('磁碟保存失敗');
  });
  expect(result.current.error).toBe('磁碟保存失敗');
  expect(result.current.pendingEdit?.input).toEqual(input);
  expect(result.current.view?.record).toBeNull();
  expect(await repository.getDailyRecord('plan', date)).toBeNull();
  spy.mockImplementation(realEdit);
  await act(async () => { await result.current.retryEdit(); });
  expect(result.current.error).toBeNull();
  expect(result.current.pendingEdit).toBeNull();
  expect(result.current.view?.record?.localRevision).toBe(1);
});
