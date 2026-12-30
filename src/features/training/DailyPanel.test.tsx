import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import { addCalendarDays, toTaipeiDateOnly } from '../../domain/dateOnly';
import type { Program } from '../../domain/types';
import { DailyPanel } from './DailyPanel';
import { TrainingService } from './service';

const today = toTaipeiDateOnly(new Date());
const tomorrow = addCalendarDays(today, 1);
const later = addCalendarDays(today, 2);
const program: Program = {
  schemaVersion: 1, programId: 'daily-test', name: '測試週期', goal: '', startDate: today, endDate: later,
  sessions: [{ sessionId: 'day-one', date: today, title: '下肢訓練', exercises: [{
    exerciseId: 'squat', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads',
    plannedGroups: [{ sets: 4, reps: 8, weightKg: 80 }],
  }] }],
};

let name: string;
let db: Awaited<ReturnType<typeof openSprintLogDb>>;
let repository: TrainingRepository;
let service: TrainingService;

beforeEach(async () => {
  name = `daily-panel-${crypto.randomUUID()}`;
  db = await openSprintLogDb(name);
  repository = new TrainingRepository(db);
  await repository.importProgram(program);
  service = new TrainingService(repository);
});
afterEach(async () => { cleanup(); vi.restoreAllMocks(); db.close(); await deleteDB(name); });

async function showPanel() {
  const view = render(<DailyPanel program={program} service={service} onUnsavedChange={() => undefined} />);
  await waitFor(() => expect(screen.getByRole('heading', { name: '下肢訓練' })).toBeInTheDocument());
  return view;
}

it('checks, edits multi-weight groups, cancels without saving, and restores after remount', async () => {
  const view = await showPanel();
  const check = screen.getByRole('checkbox', { name: '深蹲：未完成' });
  fireEvent.click(check);
  await waitFor(() => expect(screen.getByRole('checkbox', { name: '深蹲：已完成' })).toBeChecked());

  fireEvent.click(screen.getByRole('button', { name: '編輯 深蹲' }));
  let form = screen.getByRole('form', { name: '編輯 深蹲' });
  expect(within(form).queryByLabelText('動作名稱')).not.toBeInTheDocument();
  expect(within(form).queryByLabelText('主要肌群')).not.toBeInTheDocument();
  expect(within(form).getByLabelText('組數')).toHaveFocus();
  fireEvent.change(within(form).getByLabelText('重量 kg'), { target: { value: '999' } });
  fireEvent.click(within(form).getByRole('button', { name: '取消' }));
  expect(screen.queryByText(/999 kg/)).not.toBeInTheDocument();
  expect((await repository.getDailyRecord(program.programId, today))?.exercises[0].actualGroups[0].weightKg).toBe(80);

  fireEvent.click(screen.getByRole('button', { name: '編輯 深蹲' }));
  form = screen.getByRole('form', { name: '編輯 深蹲' });
  fireEvent.change(within(form).getByLabelText('組數'), { target: { value: '2' } });
  fireEvent.click(within(form).getByRole('button', { name: '新增重量組別' }));
  const sets = within(form).getAllByLabelText('組數');
  const reps = within(form).getAllByLabelText('次數');
  const weights = within(form).getAllByLabelText('重量 kg');
  fireEvent.change(sets[1], { target: { value: '2' } });
  fireEvent.change(reps[1], { target: { value: '6' } });
  fireEvent.change(weights[1], { target: { value: '85' } });
  fireEvent.submit(form);
  await waitFor(() => expect(screen.getByText('85 kg × 6 次 × 2 組')).toBeInTheDocument());
  const saved = await repository.getDailyRecord(program.programId, today);
  expect(saved?.exercises[0].actualGroups).toHaveLength(2);
  expect(saved?.exercises[0].completed).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: '深蹲：已完成' }));
  await waitFor(() => expect(screen.getByRole('checkbox', { name: '深蹲：未完成' })).not.toBeChecked());
  expect((await repository.getDailyRecord(program.programId, today))?.exercises[0].actualGroups[1].weightKg).toBe(85);

  view.unmount();
  await showPanel();
  expect(screen.getByText('85 kg × 6 次 × 2 組')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '深蹲：未完成' })).not.toBeChecked();
});

it('separates dates, supports custom and removed actions, and guards unsaved navigation', async () => {
  await showPanel();
  fireEvent.click(screen.getByRole('button', { name: '深蹲：從當日移除' }));
  await waitFor(() => expect(screen.getByText('已從當日移除，原課表仍保留。')).toBeInTheDocument());
  expect((await repository.getProgram(program.programId))?.sessions[0].exercises[0].name).toBe('深蹲');
  fireEvent.click(screen.getByRole('button', { name: '深蹲：恢復當日動作' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '深蹲：從當日移除' })).toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: '後一天' }));
  expect(await screen.findByText('當天沒有課表。你仍可新增當日自訂訓練。')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '新增當日自訂動作' }));
  const form = screen.getByRole('form', { name: '新增自訂動作' });
  fireEvent.change(within(form).getByLabelText('動作名稱'), { target: { value: '彎舉' } });
  fireEvent.change(within(form).getByLabelText('動作種類 ID'), { target: { value: 'curl' } });
  fireEvent.change(within(form).getByLabelText('組數'), { target: { value: '3' } });
  fireEvent.change(within(form).getByLabelText('重量 kg'), { target: { value: '12.5' } });
  fireEvent.submit(form);
  await waitFor(() => expect(screen.getByText('彎舉')).toBeInTheDocument());
  expect((await repository.getDailyRecord(program.programId, tomorrow))?.exercises[0].source).toBe('custom');
  fireEvent.click(screen.getByRole('button', { name: '彎舉：刪除自訂動作' }));
  await waitFor(() => expect(screen.queryByText('彎舉')).not.toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: '新增當日自訂動作' }));
  fireEvent.change(screen.getByLabelText('動作名稱'), { target: { value: '未保存' } });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button', { name: '前一天' }));
  expect(confirm).toHaveBeenCalled();
  expect(screen.getByLabelText('選擇日期')).toHaveValue(tomorrow);
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button', { name: '前一天' }));
  await waitFor(() => expect(screen.getByRole('heading', { name: '下肢訓練' })).toBeInTheDocument());
  expect((await repository.getDailyRecord(program.programId, today))?.exercises[0].name).toBe('深蹲');
  fireEvent.click(screen.getByRole('button', { name: '前一天' }));
  expect(screen.getByText(/不在目前週期/)).toBeInTheDocument();
});

it('shows a save error when a zero-set exercise is marked complete', async () => {
  await showPanel();
  fireEvent.click(screen.getByRole('button', { name: '編輯 深蹲' }));
  const form = screen.getByRole('form', { name: '編輯 深蹲' });
  fireEvent.click(within(form).getByRole('button', { name: '移除這組' }));
  fireEvent.submit(form);
  await waitFor(() => expect(screen.queryByRole('form', { name: '編輯 深蹲' })).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('checkbox', { name: '深蹲：未完成' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('零實際組數'));
  expect((await repository.getDailyRecord(program.programId, today))?.exercises[0].completed).toBe(false);
});

it('allows selecting newly added muscle groups (calves, glutes, adductors) in custom exercise form', async () => {
  await showPanel();
  fireEvent.click(screen.getByRole('button', { name: '新增當日自訂動作' }));
  const form = screen.getByRole('form', { name: '新增自訂動作' });
  const muscleSelect = within(form).getByLabelText('主要肌群');
  expect(within(muscleSelect).getAllByRole('option')).toHaveLength(11);
  expect(within(muscleSelect).getByRole('option', { name: '小腿肌群' })).toHaveValue('calves');
  expect(within(muscleSelect).getByRole('option', { name: '臀肌' })).toHaveValue('glutes');
  expect(within(muscleSelect).getByRole('option', { name: '內收肌群' })).toHaveValue('adductors');

  fireEvent.change(within(form).getByLabelText('動作名稱'), { target: { value: '短槓桿哥本哈根棒式' } });
  fireEvent.change(within(form).getByLabelText('動作種類 ID'), { target: { value: 'copenhagen' } });
  fireEvent.change(muscleSelect, { target: { value: 'adductors' } });
  fireEvent.change(within(form).getByLabelText('組數'), { target: { value: '3' } });
  fireEvent.submit(form);

  await waitFor(() => expect(screen.getByText('短槓桿哥本哈根棒式')).toBeInTheDocument());
  expect(screen.getByText('內收肌群')).toBeInTheDocument();
  const saved = await repository.getDailyRecord(program.programId, today);
  expect(saved?.exercises.at(-1)).toMatchObject({ name: '短槓桿哥本哈根棒式', primaryMuscle: 'adductors', source: 'custom' });
});

it('hides visible date label while preserving aria-label and places card actions in side column', async () => {
  const { container } = await showPanel();
  expect(screen.queryByText('選擇日期')).not.toBeInTheDocument();
  expect(screen.getByLabelText('選擇日期')).toHaveValue(today);

  const row = container.querySelector('.exercise-card .exercise-row');
  expect(row).not.toBeNull();
  const actions = row?.querySelector('.exercise-actions');
  expect(actions).not.toBeNull();
  expect(within(actions as HTMLElement).getByRole('button', { name: '編輯 深蹲' })).toBeInTheDocument();
  expect(within(actions as HTMLElement).getByRole('button', { name: '深蹲：從當日移除' })).toBeInTheDocument();
});

it('saves, displays, updates, and clears per-exercise notes on planned and custom exercises', async () => {
  const view = await showPanel();
  expect(view.container.querySelector('.exercise-note')).toBeNull();

  // Add note on planned exercise
  fireEvent.click(screen.getByRole('button', { name: '編輯 深蹲' }));
  let form = screen.getByRole('form', { name: '編輯 深蹲' });
  fireEvent.change(within(form).getByLabelText('備註（選填）'), { target: { value: '  RPE 8\n第三組速度稍慢  ' } });
  fireEvent.submit(form);
  await waitFor(() => expect(view.container.querySelector('.exercise-note')).toHaveTextContent('RPE 8 第三組速度稍慢'));

  // Persist across remount
  view.unmount();
  const remounted = await showPanel();
  expect(remounted.container.querySelector('.exercise-note')).toHaveTextContent('RPE 8 第三組速度稍慢');
  expect((await repository.getDailyRecord(program.programId, today))?.exercises[0].note).toBe('RPE 8\n第三組速度稍慢');

  // Clear note -> omits note field and hides note block
  fireEvent.click(screen.getByRole('button', { name: '編輯 深蹲' }));
  form = screen.getByRole('form', { name: '編輯 深蹲' });
  fireEvent.change(within(form).getByLabelText('備註（選填）'), { target: { value: '   ' } });
  fireEvent.submit(form);
  await waitFor(() => expect(remounted.container.querySelector('.exercise-note')).toBeNull());
  const cleared = (await repository.getDailyRecord(program.programId, today))?.exercises[0];
  expect(cleared && 'note' in cleared).toBe(false);

  // Add custom exercise with note
  fireEvent.click(screen.getByRole('button', { name: '新增當日自訂動作' }));
  const customForm = screen.getByRole('form', { name: '新增自訂動作' });
  fireEvent.change(within(customForm).getByLabelText('動作名稱'), { target: { value: '農夫走路' } });
  fireEvent.change(within(customForm).getByLabelText('動作種類 ID'), { target: { value: 'farmers_walk' } });
  fireEvent.change(within(customForm).getByLabelText('組數'), { target: { value: '3' } });
  fireEvent.change(within(customForm).getByLabelText('重量 kg'), { target: { value: '24' } });
  fireEvent.change(within(customForm).getByLabelText('備註（選填）'), { target: { value: '單趟 30 公尺' } });
  fireEvent.submit(customForm);
  await waitFor(() => expect(screen.getByText('單趟 30 公尺')).toBeInTheDocument());
  expect((await repository.getDailyRecord(program.programId, today))?.exercises.at(-1)?.note).toBe('單趟 30 公尺');
});
