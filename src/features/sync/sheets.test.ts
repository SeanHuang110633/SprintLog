import { expect, it } from 'vitest';
import type { DailyRecord } from '../../domain/types';
import { columnHeaders, columnName, projectRow, recordRaw, validateSheetTitle } from './sheets';

const record: DailyRecord = {
  programId: 'plan', date: '2026-10-06', updatedAt: '2026-10-06T12:00:00.000Z', localRevision: 1, syncStatus: 'dirty',
  exercises: [
    { instanceId: 'a', source: 'planned', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads', completed: true,
      actualGroups: [{ sets: 2, reps: 8, weightKg: 80 }] },
    { instanceId: 'b', source: 'planned', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads', completed: true,
      actualGroups: [{ sets: 1, reps: 6, weightKg: 90 }] },
    { instanceId: 'c', source: 'custom', exerciseKey: 'bench', name: '=SUM(A1)', primaryMuscle: 'chest', completed: false,
      actualGroups: [{ sets: 3, reps: 10, weightKg: 50 }] },
  ],
};

it('keeps technical columns fixed and combines matching exercises by key', () => {
  expect(columnHeaders(['squat', 'bench']).slice(0, 4)).toEqual(['日期', '__record_json', '__record_updated_at', '__record_version']);
  const row = projectRow(record, ['squat', 'bench']);
  expect(row.slice(4, 8)).toEqual(['80kg×8×2；90kg×6×1', 3, 22, 1820]);
  expect(row.slice(8)).toEqual(['未完成：50kg×10×3', 0, 0, 0]);
  expect(JSON.parse(recordRaw(record)).exercises).toHaveLength(3);
  expect(columnName(26)).toBe('AA');
});

it('rejects invalid or colliding worksheet names and oversized raw data', () => {
  expect(() => validateSheetTitle('bad/name', [])).toThrow();
  expect(() => validateSheetTitle('Test', [{ sheetId: 1, title: 'test' }])).toThrow();
  expect(() => recordRaw({ ...record, exercises: [{ ...record.exercises[0], name: 'x'.repeat(46_000) }] })).toThrow('單格上限');
});
