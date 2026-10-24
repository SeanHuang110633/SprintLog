import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, expect, it, vi } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import type { Program } from '../../domain/types';
import { BackupPanel } from './BackupPanel';
import { BackupService } from './service';

const program: Program = {
  schemaVersion: 1, programId: 'ui-backup', name: '測試週期', goal: '',
  startDate: '2026-10-06', endDate: '2026-10-12', sessions: [],
};
const sourceName = `backup-ui-source-${crypto.randomUUID()}`;
const targetName = `backup-ui-target-${crypto.randomUUID()}`;
let sourceDb: Awaited<ReturnType<typeof openSprintLogDb>>;
let targetDb: Awaited<ReturnType<typeof openSprintLogDb>>;
afterEach(async () => {
  cleanup(); sourceDb?.close(); targetDb?.close();
  await deleteDB(sourceName); await deleteDB(targetName);
});

it('previews errors, then applies only selected items and keeps the safety checkpoint', async () => {
  sourceDb = await openSprintLogDb(sourceName);
  targetDb = await openSprintLogDb(targetName);
  await new TrainingRepository(sourceDb).importProgram(program);
  const source = new BackupService(sourceDb);
  const target = new BackupService(targetDb);
  const onImported = vi.fn(async () => undefined);
  render(<BackupPanel service={target} onImported={onImported} />);
  fireEvent.click(screen.getByText('匯入備份'));
  const input = screen.getByRole('textbox', { name: '或貼上備份 JSON' });
  fireEvent.change(input, { target: { value: '{bad' } });
  fireEvent.click(screen.getByRole('button', { name: '驗證並比較備份' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('JSON 格式錯誤'));
  fireEvent.change(input, { target: { value: await source.exportJson() } });
  fireEvent.click(screen.getByRole('button', { name: '驗證並比較備份' }));
  await waitFor(() => expect(screen.getByLabelText('備份差異預覽')).toHaveTextContent('測試週期'));
  expect((await targetDb.getAll('programs'))).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '套用選取項目' }));
  await waitFor(() => expect(onImported).toHaveBeenCalledOnce());
  expect((await targetDb.getAll('programs'))).toHaveLength(1);
  expect(await targetDb.count('backupSnapshots')).toBe(1);
  fireEvent.click(screen.getByText('匯入前快照（1）'));
  expect(screen.getByRole('button', { name: '下載匯入前快照' })).toBeInTheDocument();
});
