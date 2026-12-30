import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import { plannedInstanceId } from '../../domain/programs';
import { MUSCLE_GROUPS, MUSCLE_LABELS } from '../../domain/types';
import type { Program } from '../../domain/types';
import { TrainingService } from './service';
import { WeeklyProgressPanel } from './WeeklyProgressPanel';

const program: Program = {
  schemaVersion: 1, programId: 'week-plan', name: '測試', goal: '',
  startDate: '2026-10-05', endDate: '2026-10-25',
  sessions: [
    { sessionId: 'a', date: '2026-10-06', title: 'A', exercises: [{
      exerciseId: 'squat', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads',
      plannedGroups: [{ sets: 4, reps: 8, weightKg: 80 }],
    }] },
    { sessionId: 'b', date: '2026-10-08', title: 'B', exercises: [{
      exerciseId: 'lunge', exerciseKey: 'lunge', name: '分腿蹲', primaryMuscle: 'quads',
      plannedGroups: [{ sets: 3, reps: 10, weightKg: 20 }],
    }] },
  ],
};
let name: string;
let db: Awaited<ReturnType<typeof openSprintLogDb>>;
let repository: TrainingRepository;
let service: TrainingService;

beforeEach(async () => {
  name = `weekly-${crypto.randomUUID()}`;
  db = await openSprintLogDb(name);
  repository = new TrainingRepository(db);
  await repository.importProgram(program);
  service = new TrainingService(repository);
});
afterEach(async () => { cleanup(); db.close(); await deleteDB(name); });

it('replays 0/7 to 8/7 from saved records and caps only the bar', async () => {
  const view = render(<WeeklyProgressPanel program={program} selectedDate="2026-10-06" service={service} refreshToken={0} />);
  await waitFor(() => expect(screen.getByText('0 / 7 組')).toBeInTheDocument());
  expect(screen.getByText('2026-10-05 ～ 2026-10-11（週一至週日）')).toBeInTheDocument();
  expect(screen.getAllByText(/組$/)).toHaveLength(MUSCLE_GROUPS.length);
  expect(screen.getAllByText('— 無目標')).toHaveLength(MUSCLE_GROUPS.length - 1);
  for (const muscle of MUSCLE_GROUPS) {
    expect(screen.getByText(MUSCLE_LABELS[muscle])).toBeInTheDocument();
  }
  let revision = 0;
  const update = async (expected: string) => {
    revision += 1;
    view.rerender(<WeeklyProgressPanel program={program} selectedDate="2026-10-06" service={service} refreshToken={revision} />);
    await waitFor(() => expect(screen.getByText(expected)).toBeInTheDocument());
  };
  const id = plannedInstanceId('a', 'squat');
  await service.setExerciseCompletion(program.programId, '2026-10-06', id, true);
  await update('4 / 7 組');
  await service.updateExerciseSets(program.programId, '2026-10-06', id, [
    { weightKg: 80, reps: 8, completed: true },
    { weightKg: 80, reps: 8, completed: true },
    { weightKg: 80, reps: 8, completed: true },
  ]);
  await update('3 / 7 組');
  await service.setExerciseCompletion(program.programId, '2026-10-06', id, false);
  await update('0 / 7 組');
  await service.setExerciseCompletion(program.programId, '2026-10-06', id, true);
  await update('3 / 7 組');
  const extra = await service.addCustomExercise(program.programId, '2026-10-06', 'extra', {
    name: '額外腿推', primaryMuscle: 'quads', actualGroups: [{ sets: 5, reps: 10, weightKg: 100 }],
  });
  await service.setExerciseCompletion(program.programId, '2026-10-06', extra.exercises.at(-1)!.instanceId, true);
  await update('8 / 7 組');
  expect(screen.getByText('114%')).toBeInTheDocument();
  expect(screen.getByRole('progressbar', { name: '股四頭肌達成率' })).toHaveAttribute('aria-valuenow', '100');
  expect(screen.getByRole('progressbar', { name: '股四頭肌達成率' })).toHaveAttribute('aria-valuetext', '8 / 7 組，114%');
});

it('switches weeks and programs, preserves collapse, and assigns actual sets to edited muscle', async () => {
  const view = render(<WeeklyProgressPanel program={program} selectedDate="2026-10-06" service={service} refreshToken={0} />);
  await waitFor(() => expect(screen.getByText('0 / 7 組')).toBeInTheDocument());
  await service.replaceExerciseForDay(program.programId, '2026-10-06', plannedInstanceId('a', 'squat'), {
    exerciseKey: 'romanian_deadlift', name: '羅馬尼亞硬舉', primaryMuscle: 'hamstrings',
  });
  await service.updateExerciseSets(program.programId, '2026-10-06', plannedInstanceId('a', 'squat'), [
    { weightKg: 80, reps: 8, completed: false },
    { weightKg: 80, reps: 8, completed: false },
  ]);
  await service.setExerciseCompletion(program.programId, '2026-10-06', plannedInstanceId('a', 'squat'), true);
  view.rerender(<WeeklyProgressPanel program={program} selectedDate="2026-10-06" service={service} refreshToken={1} />);
  await waitFor(() => expect(screen.getByText('2 / 0 組')).toBeInTheDocument());
  expect(screen.getByText('0 / 7 組')).toBeInTheDocument();
  expect(screen.getAllByText('— 無目標')).toHaveLength(MUSCLE_GROUPS.length - 1);

  view.rerender(<WeeklyProgressPanel program={program} selectedDate="2026-10-13" service={service} refreshToken={1} />);
  await waitFor(() => expect(screen.getAllByText('0 / 0 組')).toHaveLength(MUSCLE_GROUPS.length));
  const other = { ...program, programId: 'other', sessions: program.sessions.slice(0, 1) };
  await repository.importProgram(other);
  view.rerender(<WeeklyProgressPanel program={other} selectedDate="2026-10-06" service={service} refreshToken={1} />);
  await waitFor(() => expect(screen.getByText('0 / 4 組')).toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: '收合本週組數 ▴' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '展開本週組數 ▾' })).toHaveAttribute('aria-expanded', 'false'));
  view.unmount();
  render(<WeeklyProgressPanel program={other} selectedDate="2026-10-06" service={service} refreshToken={0} />);
  await waitFor(() => expect(screen.getByRole('button', { name: '展開本週組數 ▾' })).toHaveAttribute('aria-expanded', 'false'));
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
});
