import 'fake-indexeddb/auto';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { DEFAULT_DATABASE_NAME, openSprintLogDb } from '../db';
import { TrainingRepository } from '../db/repository';

afterEach(async () => {
  cleanup();
  await deleteDB(DEFAULT_DATABASE_NAME);
});

describe('empty home', () => {
  it('shows a Traditional Chinese empty state without slogan and with unified backup/cloud panel', async () => {
    render(<App />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('SprintLog');
    expect(screen.queryByText(/每一次訓練/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('heading', { name: '準備好開始記錄了嗎？' })).toBeInTheDocument());
    expect(screen.getByText('匯入 JSON 課表')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '驗證並預覽' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '備份與雲端同步' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '私人雲端同步' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '本機備份' })).toBeInTheDocument();
  });

  it('locks local training workspace UI (hiding programs, daily records, and local backup) when activeUserId mismatches localOwnerUserId', async () => {
    const db = await openSprintLogDb(DEFAULT_DATABASE_NAME);
    const repo = new TrainingRepository(db);
    await repo.bindLocalWorkspaceToUser('alice@example.com');
    await repo.importProgram({
      schemaVersion: 1,
      programId: 'alice-secret-plan',
      name: '愛麗絲私密課表',
      goal: '私人訓練',
      startDate: '2026-12-01',
      endDate: '2026-12-14',
      sessions: [{
        sessionId: 's1',
        date: '2026-12-01',
        title: 'Day 1',
        exercises: [{
          exerciseId: 'e1',
          exerciseKey: 'barbell_squat',
          name: '槓鈴深蹲',
          primaryMuscle: 'quads',
          plannedGroups: [{ sets: 3, reps: 8, weightKg: 80 }],
        }],
      }],
    });
    await repo.switchActiveUserContext('bob@example.com');
    db.close();

    render(<App />);
    await waitFor(() => expect(screen.getByRole('heading', { name: '本機訓練工作區已鎖定' })).toBeInTheDocument());
    expect(screen.queryByText('愛麗絲私密課表')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '訓練週期' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '當日課表' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '本機備份' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '動作資料庫' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '私人雲端同步' })).toBeInTheDocument();
  });
});
