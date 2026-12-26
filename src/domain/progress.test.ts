import { describe, expect, it } from 'vitest';
import { addCalendarDays, getWeekRange, toTaipeiDateOnly } from './dateOnly';
import { summarizeDailyExercisesByKey } from './exerciseSummary';
import { getCompletedSetsByMuscle, getPlannedSetsByMuscle, getWeeklyProgress } from './progress';
import { getVolumeLoadByExercise, getWeeklyVolumeLoad } from './volume';
import { MUSCLE_GROUPS } from './types';
import type { DailyExerciseRecord, DailyRecord, Program } from './types';

const program: Program = {
  schemaVersion: 1,
  programId: 'hypertrophy-october',
  name: '十月週期',
  goal: '肌肥大',
  startDate: '2026-10-06',
  endDate: '2026-10-26',
  sessions: [{
    sessionId: 'lower-a',
    date: '2026-10-06',
    title: '下肢 A',
    exercises: [
      { exerciseId: 'squat', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads', plannedGroups: [{ sets: 4, reps: 8, weightKg: 80 }] },
      { exerciseId: 'split', exerciseKey: 'split_squat', name: '分腿蹲', primaryMuscle: 'quads', plannedGroups: [{ sets: 3, reps: 10, weightKg: 20 }] },
    ],
  }],
};

const squat: DailyExerciseRecord = {
  instanceId: 'planned:["lower-a","squat"]',
  source: 'planned',
  exerciseKey: 'squat',
  name: '深蹲',
  primaryMuscle: 'quads',
  actualGroups: [{ sets: 4, reps: 8, weightKg: 80 }],
  completed: true,
};

function record(exercises: readonly DailyExerciseRecord[], date = '2026-10-06', programId = program.programId): DailyRecord {
  return {
    programId,
    date,
    exercises,
    updatedAt: '2026-10-06T12:00:00.000Z',
    localRevision: 1,
    syncStatus: 'dirty',
  };
}

const week = getWeekRange('2026-10-06');
const quadProgress = (records: readonly DailyRecord[]) =>
  getWeeklyProgress(program, records, week).find((item) => item.muscle === 'quads');

describe('calendar date and week boundaries', () => {
  it('converts an explicit instant to the Taipei day at midnight', () => {
    expect(toTaipeiDateOnly(new Date('2026-10-23T15:59:59Z'))).toBe('2026-10-23');
    expect(toTaipeiDateOnly(new Date('2026-10-23T16:00:00Z'))).toBe('2026-10-24');
    expect(() => toTaipeiDateOnly(new Date(Number.NaN))).toThrow(RangeError);
  });

  it('uses Monday–Sunday across months and years', () => {
    expect(getWeekRange('2026-10-01')).toEqual({ startDate: '2026-09-28', endDate: '2026-10-04' });
    expect(getWeekRange('2027-01-01')).toEqual({ startDate: '2026-12-28', endDate: '2027-01-03' });
    expect(getWeekRange('2026-10-25')).toEqual({ startDate: '2026-10-19', endDate: '2026-10-25' });
    expect(getWeekRange('2026-10-26')).toEqual({ startDate: '2026-10-26', endDate: '2026-11-01' });
  });

  it('adds days by calendar rules without shifting at leap day or year end', () => {
    expect(addCalendarDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addCalendarDays('2024-02-29', 1)).toBe('2024-03-01');
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(() => addCalendarDays('2026-02-30', 1)).toThrow(RangeError);
    expect(() => addCalendarDays('2026-10-24', Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
  });
});

describe('weekly muscle progress', () => {
  it('reproduces the 0/7 → 4/7 → 3/7 → 0/7 → 3/7 → 8/7 reference sequence', () => {
    const programBefore = JSON.stringify(program);
    expect(quadProgress([])).toMatchObject({ plannedSets: 7, completedSets: 0 });
    expect(quadProgress([record([squat])])).toMatchObject({ plannedSets: 7, completedSets: 4 });

    const partial = { ...squat, actualGroups: [{ sets: 3, reps: 8, weightKg: 80 }] };
    expect(quadProgress([record([partial])])).toMatchObject({ plannedSets: 7, completedSets: 3 });
    expect(quadProgress([record([{ ...partial, completed: false }])])).toMatchObject({ plannedSets: 7, completedSets: 0 });
    expect(quadProgress([record([{ ...partial, completed: true }])])).toMatchObject({ plannedSets: 7, completedSets: 3 });

    const extra: DailyExerciseRecord = {
      ...squat,
      instanceId: 'custom:extra',
      source: 'custom',
      exerciseKey: 'leg_extension',
      actualGroups: [{ sets: 5, reps: 12, weightKg: 20 }],
    };
    expect(quadProgress([record([partial, extra])])).toMatchObject({
      plannedSets: 7, completedSets: 8, achievementRate: 8 / 7, barFraction: 1,
    });
    expect(JSON.stringify(program)).toBe(programBefore);
  });

  it('keeps planned muscle allocation when the actual muscle changes or a planned action is removed', () => {
    const changed = record([{ ...squat, primaryMuscle: 'hamstrings' }]);
    expect(getPlannedSetsByMuscle(program, week).quads).toBe(7);
    expect(getCompletedSetsByMuscle(program, [changed], week)).toMatchObject({ quads: 0, hamstrings: 4 });
    expect(getCompletedSetsByMuscle(program, [record([{ ...squat, removedFromDay: true }])], week).quads).toBe(0);
    expect(getPlannedSetsByMuscle(program, week).quads).toBe(7);
  });

  it('filters by program ID, week and inclusive program bounds', () => {
    const records = [
      record([squat]),
      record([squat], '2026-10-07', 'another-program'),
      record([squat], '2026-10-13'),
      record([squat], '2026-10-05'),
    ];
    expect(getCompletedSetsByMuscle(program, records, week).quads).toBe(4);
    expect(getPlannedSetsByMuscle(program, getWeekRange('2026-10-01')).quads).toBe(0);
    expect(getPlannedSetsByMuscle(program, getWeekRange('2026-10-26')).quads).toBe(0);
  });

  it('counts only the included days of a short program spanning the new year', () => {
    const shortProgram: Program = {
      ...program,
      programId: 'new-year',
      startDate: '2026-12-31',
      endDate: '2027-01-02',
      sessions: [
        { ...program.sessions[0], sessionId: 'dec-31', date: '2026-12-31', exercises: [{ ...program.sessions[0].exercises[0], plannedGroups: [{ sets: 2, reps: 8, weightKg: 80 }] }] },
        { ...program.sessions[0], sessionId: 'jan-02', date: '2027-01-02', exercises: [{ ...program.sessions[0].exercises[0], plannedGroups: [{ sets: 3, reps: 8, weightKg: 80 }] }] },
      ],
    };
    const yearWeek = getWeekRange('2027-01-01');
    const records = [
      record([{ ...squat, actualGroups: [{ sets: 2, reps: 8, weightKg: 80 }] }], '2026-12-31', 'new-year'),
      record([{ ...squat, actualGroups: [{ sets: 3, reps: 8, weightKg: 80 }] }], '2027-01-02', 'new-year'),
      record([squat], '2027-01-03', 'new-year'),
    ];
    expect(getPlannedSetsByMuscle(shortProgram, yearWeek).quads).toBe(5);
    expect(getCompletedSetsByMuscle(shortProgram, records, yearWeek).quads).toBe(5);
    expect(getWeeklyProgress(shortProgram, records, yearWeek).find((item) => item.muscle === 'quads')).toMatchObject({
      plannedSets: 5, completedSets: 5, achievementRate: 1,
    });
  });

  it('returns no target for a zero-plan week, even with a completed custom exercise', () => {
    const emptyWeek = getWeekRange('2026-10-13');
    const custom = record([{ ...squat, source: 'custom', instanceId: 'custom:1', actualGroups: [{ sets: 5, reps: 8, weightKg: 0 }] }], '2026-10-13');
    const quads = getWeeklyProgress(program, [custom], emptyWeek).find((item) => item.muscle === 'quads');
    expect(quads).toMatchObject({ plannedSets: 0, completedSets: 5, achievementRate: null, barFraction: null });
    expect(getWeeklyProgress(program, [], emptyWeek)).toHaveLength(MUSCLE_GROUPS.length);
  });

  it('tracks planned, actual, zero-target, and over-100% progress for calves, glutes, and adductors', () => {
    const expandedProgram: Program = {
      ...program,
      programId: 'expanded-muscles',
      sessions: [{
        sessionId: 'lower-expanded',
        date: '2026-10-06',
        title: '下肢完整課表',
        exercises: [
          { exerciseId: 'calf-1', exerciseKey: 'standing_calf', name: '站姿單腳提踵', primaryMuscle: 'calves', plannedGroups: [{ sets: 3, reps: 12, weightKg: 10 }] },
          { exerciseId: 'glute-1', exerciseKey: 'hip_thrust', name: '單腳臀推', primaryMuscle: 'glutes', plannedGroups: [{ sets: 4, reps: 10, weightKg: 20 }] },
          { exerciseId: 'add-1', exerciseKey: 'copenhagen', name: '短槓桿哥本哈根棒式', primaryMuscle: 'adductors', plannedGroups: [{ sets: 2, reps: 8, weightKg: 0 }] },
        ],
      }],
    };
    const daily = record([
      { instanceId: 'planned:["lower-expanded","calf-1"]', source: 'planned', exerciseKey: 'standing_calf', name: '站姿單腳提踵', primaryMuscle: 'calves', actualGroups: [{ sets: 3, reps: 12, weightKg: 10 }], completed: true },
      { instanceId: 'planned:["lower-expanded","glute-1"]', source: 'planned', exerciseKey: 'hip_thrust', name: '單腳臀推', primaryMuscle: 'glutes', actualGroups: [{ sets: 5, reps: 10, weightKg: 20 }], completed: true },
      { instanceId: 'planned:["lower-expanded","add-1"]', source: 'planned', exerciseKey: 'copenhagen', name: '短槓桿哥本哈根棒式', primaryMuscle: 'adductors', actualGroups: [{ sets: 2, reps: 8, weightKg: 0 }], completed: false },
    ], '2026-10-06', 'expanded-muscles');

    const progress = getWeeklyProgress(expandedProgram, [daily], week);
    expect(progress).toHaveLength(11);
    expect(progress.find((item) => item.muscle === 'calves')).toMatchObject({ plannedSets: 3, completedSets: 3, achievementRate: 1, barFraction: 1 });
    expect(progress.find((item) => item.muscle === 'glutes')).toMatchObject({ plannedSets: 4, completedSets: 5, achievementRate: 1.25, barFraction: 1 });
    expect(progress.find((item) => item.muscle === 'adductors')).toMatchObject({ plannedSets: 2, completedSets: 0, achievementRate: 0, barFraction: 0 });
    expect(progress.find((item) => item.muscle === 'chest')).toMatchObject({ plannedSets: 0, completedSets: 0, achievementRate: null, barFraction: null });
  });
});

describe('volume load and same-key projection', () => {
  it('computes 80kg×8×2 + 85kg×6×2 = 2300kg', () => {
    const splitWeights = { ...squat, actualGroups: [{ sets: 2, reps: 8, weightKg: 80 }, { sets: 2, reps: 6, weightKg: 85 }] };
    expect(getVolumeLoadByExercise(splitWeights)).toBe(2300);
    expect(getWeeklyVolumeLoad(program, [record([splitWeights])], week)).toBe(2300);
  });

  it('does not count unfinished or removed work, and keeps 0kg distinct from N/A', () => {
    expect(getVolumeLoadByExercise({ ...squat, completed: false })).toBe(0);
    expect(getVolumeLoadByExercise({ ...squat, removedFromDay: true })).toBe(0);
    const bodyweight = { ...squat, actualGroups: [{ sets: 3, reps: 10, weightKg: 0 }] };
    expect(getVolumeLoadByExercise(bodyweight)).toBe(0);
    expect(getCompletedSetsByMuscle(program, [record([bodyweight])], week).quads).toBe(3);
    expect(getVolumeLoadByExercise({ ...squat, actualGroups: [{ sets: 1, reps: 8, weightKg: Number.NaN }] })).toBeNull();
    expect(getVolumeLoadByExercise({ ...squat, actualGroups: [] })).toBeNull();
    expect(getWeeklyVolumeLoad(program, [record([squat, { ...squat, instanceId: 'custom:bad', actualGroups: [] }])], week)).toBeNull();
  });

  it('merges same-key instances for one date while retaining their separate source records', () => {
    const first = { ...squat, actualGroups: [{ sets: 2, reps: 8, weightKg: 80 }] };
    const second = { ...squat, instanceId: 'custom:squat', source: 'custom' as const, actualGroups: [{ sets: 2, reps: 6, weightKg: 85 }] };
    const unfinished = { ...squat, instanceId: 'custom:unfinished', completed: false };
    const summary = summarizeDailyExercisesByKey(record([first, second, unfinished]));
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({ exerciseKey: 'squat', completedSets: 4, totalReps: 28, volumeLoadKg: 2300 });
    expect(summary[0].instances.map((exercise) => exercise.instanceId)).toEqual([
      first.instanceId, second.instanceId, unfinished.instanceId,
    ]);
    expect(summary[0].instances[1].source).toBe('custom');
  });

  it('marks total repetitions and load unavailable when a completed instance has no groups', () => {
    const summary = summarizeDailyExercisesByKey(record([{ ...squat, actualGroups: [] }]));
    expect(summary[0]).toMatchObject({ completedSets: 0, totalReps: null, volumeLoadKg: null });
  });
});
