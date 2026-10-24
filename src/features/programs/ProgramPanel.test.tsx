import 'fake-indexeddb/auto';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, expect, it, vi } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import { ProgramPanel } from './ProgramPanel';
import { ProgramService } from './service';

const name = `program-panel-${crypto.randomUUID()}`;
let db: Awaited<ReturnType<typeof openSprintLogDb>>;
afterEach(async () => { db?.close(); await deleteDB(name); });

it('shows exact errors and imports only after a valid preview is confirmed', async () => {
  db = await openSprintLogDb(name);
  const repository = new TrainingRepository(db);
  const service = new ProgramService(repository);
  const onChange = vi.fn(async () => undefined);
  render(<ProgramPanel service={service} programs={[]} activeProgramId={null} onChange={onChange} />);
  const input = screen.getByRole('textbox', { name: '或貼上 JSON 內容' });
  fireEvent.change(input, { target: { value: '{bad' } });
  fireEvent.click(screen.getByRole('button', { name: '驗證並預覽' }));
  expect(screen.getByRole('alert')).toHaveTextContent('$：JSON 格式錯誤');
  expect(await service.listPrograms()).toHaveLength(0);

  const example = screen.getByText(/"programId": "my-program-2026-10"/).textContent ?? '';
  fireEvent.change(input, { target: { value: example } });
  fireEvent.click(screen.getByRole('button', { name: '驗證並預覽' }));
  expect(screen.getByLabelText('課表預覽')).toHaveTextContent('1 個訓練日 · 1 個動作');
  expect(await service.listPrograms()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '確認匯入' }));
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
  expect(await service.listPrograms()).toHaveLength(1);
});
