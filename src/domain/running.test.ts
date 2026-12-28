import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getWeekRange } from './dateOnly';
import { getCycleWeeklyProgress } from './progress';
import {
  checkSessionMainDistance,
  computeProgramPlannedMainDistance,
  computeRunningSessionActualDistance,
  computeSessionPlannedMainDistance,
  getWeeklyRunningStats,
  projectRunningSession,
  resolveRunningCategory,
} from './running';
import { parseProgramJson, validateProgram } from './schemas';
import { getTrainingType, isRunningProgram, isStrengthProgram } from './types';
import type { DailyRecord, RunningProgram } from './types';
import { SYNTHETIC_GPP1_RUNNING_RAW, SYNTHETIC_GPP1_STRENGTH } from '../test/fixtures/gpp1Fixtures';

function parseSyntheticRunning(): RunningProgram {
  const result = parseProgramJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
  if (!result.success || !isRunningProgram(result.data)) {
    throw new Error(`Expected valid running program: ${JSON.stringify(result)}`);
  }
  return result.data;
}

describe('running program validation and detection', () => {
  it('auto-detects running program without explicit trainingType and preserves 5,330 m total main distance', () => {
    const running = parseSyntheticRunning();
    expect(getTrainingType(running)).toBe('running');
    expect(running.sessions).toHaveLength(9);
    expect(running.missingPlanDates).toEqual([
      '2026-12-03', '2026-12-06', '2026-12-10', '2026-12-13', '2026-12-17',
    ]);
    expect(running.fieldNotes).toHaveLength(3);
    expect(computeProgramPlannedMainDistance(running)).toEqual({ kind: 'fixed', meters: 5330 });

    for (const session of running.sessions) {
      const check = checkSessionMainDistance(session);
      expect(check.mismatch).toBe(false);
    }
  });

  it('validates local real GPP-1 attachments when present on disk', () => {
    const strengthPath = 'docs/06_課表範本/01_GPP-1_重訓課表.json';
    const runningPath = 'docs/06_課表範本/02_GPP-1_跑動課表.json';
    if (!existsSync(strengthPath) || !existsSync(runningPath)) return;

    const strengthRes = parseProgramJson(readFileSync(strengthPath, 'utf8'));
    expect(strengthRes.success).toBe(true);
    if (strengthRes.success) {
      expect(isStrengthProgram(strengthRes.data)).toBe(true);
      expect(strengthRes.data.sessions).toHaveLength(35);
    }

    const runningRes = parseProgramJson(readFileSync(runningPath, 'utf8'));
    expect(runningRes.success).toBe(true);
    if (runningRes.success && isRunningProgram(runningRes.data)) {
      expect(runningRes.data.sessions).toHaveLength(9);
      expect(runningRes.data.missingPlanDates).toEqual([
        '2026-12-03', '2026-12-06', '2026-12-10', '2026-12-13', '2026-12-17',
      ]);
      expect(computeProgramPlannedMainDistance(runningRes.data)).toEqual({ kind: 'fixed', meters: 5330 });
    }
  });

  it('preserves unknown extra fields at every level for running programs while rejecting bad versions or contradictions', () => {
    const withExtras = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    withExtras.coachVersion = 'v2026-winter';
    const sessions = withExtras.sessions as Record<string, unknown>[];
    sessions[0].surface = 'synthetic_track';
    const exercises = sessions[0].exercises as Record<string, unknown>[];
    exercises[0].footwear = 'spikes';
    const groups = exercises[0].plannedGroups as Record<string, unknown>[];
    groups[0].windMs = 0.8;
    const splitSession = sessions.find((s) => s.date === '2027-01-07')!;
    const splitMain = (splitSession.exercises as Record<string, unknown>[]).find((e) => e.phase === 'main')!;
    const splitGroup = (splitMain.plannedGroups as Record<string, unknown>[])[0];
    (splitGroup.segments as Record<string, unknown>[])[0].cue = 'relax_shoulders';
    const actualSession = sessions.find((s) => s.date === '2026-12-24')!;
    (actualSession.actual as Record<string, unknown>).timingMethod = 'hand';

    const parsed = validateProgram(withExtras);
    expect(parsed.success).toBe(true);
    if (!parsed.success || !isRunningProgram(parsed.data)) throw new Error('expected running');
    expect((parsed.data as Record<string, unknown>).coachVersion).toBe('v2026-winter');
    expect((parsed.data.sessions[0] as Record<string, unknown>).surface).toBe('synthetic_track');
    expect((parsed.data.sessions[0].exercises[0] as Record<string, unknown>).footwear).toBe('spikes');
    expect((parsed.data.sessions[0].exercises[0].plannedGroups[0] as Record<string, unknown>).windMs).toBe(0.8);
    const parsedSplit = parsed.data.sessions.find((s) => s.date === '2027-01-07')!;
    const parsedSplitMain = parsedSplit.exercises.find((e) => e.phase === 'main')!;
    expect((parsedSplitMain.plannedGroups[0].segments![0] as Record<string, unknown>).cue).toBe('relax_shoulders');
    const parsedActual = parsed.data.sessions.find((s) => s.date === '2026-12-24')!;
    expect((parsedActual.actual as Record<string, unknown>).timingMethod).toBe('hand');

    // Unknown schemaVersion rejected
    expect(validateProgram({ ...SYNTHETIC_GPP1_RUNNING_RAW, schemaVersion: 2 }).success).toBe(false);

    // Contradictory trainingType rejected
    const contradiction = validateProgram({ ...SYNTHETIC_GPP1_RUNNING_RAW, trainingType: 'strength' });
    expect(contradiction.success).toBe(false);
    if (!contradiction.success) expect(contradiction.errors[0].reason).toContain('矛盾');

    // Mixing primaryMuscle into running rejected
    const mixed = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    ((mixed.sessions as Record<string, unknown>[])[0].exercises as Record<string, unknown>[])[0].primaryMuscle = 'quads';
    expect(validateProgram(mixed).success).toBe(false);
  });

  it('rejects reversed ranges, mismatched effortPctByRep length, and unparseable main groups', () => {
    const badRange = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const mainEx = ((badRange.sessions as Record<string, unknown>[])[3].exercises as Record<string, unknown>[])
      .find((e) => e.phase === 'main')!;
    ((mainEx.plannedGroups as Record<string, unknown>[])[0]).targetTimeSec = [35, 33];
    const r1 = validateProgram(badRange);
    expect(r1.success).toBe(false);
    if (!r1.success) expect(r1.errors[0].path).toContain('targetTimeSec');

    const badEffortLen = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const buildUp = ((badEffortLen.sessions as Record<string, unknown>[])[4].exercises as Record<string, unknown>[])
      .find((e) => e.phase === 'build_up')!;
    ((buildUp.plannedGroups as Record<string, unknown>[])[0]).effortPctByRep = [50, 60, 70]; // reps is 2
    const r2 = validateProgram(badEffortLen);
    expect(r2.success).toBe(false);
    if (!r2.success) expect(r2.errors[0].path).toContain('effortPctByRep');

    // Decreasing effortPctByRep like [80, 70] IS valid because it's ordered per-rep, not a range!
    const validPerRep = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const buildUp2 = ((validPerRep.sessions as Record<string, unknown>[])[4].exercises as Record<string, unknown>[])
      .find((e) => e.phase === 'build_up')!;
    ((buildUp2.plannedGroups as Record<string, unknown>[])[0]).effortPctByRep = [80, 70];
    expect(validateProgram(validPerRep).success).toBe(true);

    // Unparseable main group (no distanceM, segments, or durationSec) is rejected rather than silently 0m
    const unparseableMain = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const mainEx2 = ((unparseableMain.sessions as Record<string, unknown>[])[3].exercises as Record<string, unknown>[])
      .find((e) => e.phase === 'main')!;
    mainEx2.plannedGroups = [{ sets: 1, reps: 4 }];
    expect(validateProgram(unparseableMain).success).toBe(false);
  });
});

describe('running distance, segments, actual projection, and weekly stats', () => {
  it('projects 12/24 source actual as 1x5x150m = 750m without adding a 6th rep or splitting into 2 sets', () => {
    const running = parseSyntheticRunning();
    const dec24 = running.sessions.find((s) => s.date === '2026-12-24')!;
    expect(computeSessionPlannedMainDistance(dec24)).toEqual({ kind: 'fixed', meters: 900 });

    const projected = projectRunningSession(running, dec24, { applySourceActual: true });
    expect(projected.status).toBe('completed');
    expect(projected.rawActualMatchesPlan).toBe(false);
    expect(projected.rawActual?.timesSec).toEqual([25, 23, 22, 21, 21]);
    expect(projected.rawActual?.repRestSec).toEqual([180, 240]);
    const main = projected.exercises.find((e) => e.phase === 'main')!;
    expect(main.reps).toHaveLength(5);
    expect(main.reps.every((r) => r.setIndex === 1)).toBe(true);
    expect(main.reps.map((r) => r.timeSec)).toEqual([25, 23, 22, 21, 21]);
    expect(main.reps[0].restSec).toEqual([180, 240]);
    expect(main.reps[4].restSec).toBeNull(); // no rest after final rep
    expect(computeRunningSessionActualDistance(projected)).toBe(750);
  });

  it('computes 12/31–1/3 week as 800m + 290m = 1,090m, excludes non-main phases, and separates 3 acceleration exercises', () => {
    const running = parseSyntheticRunning();
    const dec31 = running.sessions.find((s) => s.date === '2026-12-31')!;
    const jan03 = running.sessions.find((s) => s.date === '2027-01-03')!;
    expect(computeSessionPlannedMainDistance(dec31)).toEqual({ kind: 'fixed', meters: 800 });
    expect(computeSessionPlannedMainDistance(jan03)).toEqual({ kind: 'fixed', meters: 290 });

    // 1/3 build_up has effortPctByRep [50, 70]
    const buildUp = jan03.exercises.find((e) => e.phase === 'build_up')!;
    expect(buildUp.plannedGroups[0].effortPctByRep).toEqual([50, 70]);

    // 1/3 has three distinct acceleration exercises with distinct instanceIds
    const jan03Proj = projectRunningSession(running, jan03);
    const accelExercises = jan03Proj.exercises.filter((e) => e.exerciseKey === 'acceleration');
    expect(accelExercises).toHaveLength(3);
    expect(new Set(accelExercises.map((e) => e.instanceId)).size).toBe(3);

    // 12/31 partial completion: 3 of 4 reps completed -> 600 / 800 m, 4th stays null
    const dec31Proj = projectRunningSession(running, dec31);
    const dec31Edited = {
      ...dec31Proj,
      status: 'completed' as const,
      exercises: dec31Proj.exercises.map((ex) => ex.phase !== 'main' ? ex : {
        ...ex,
        reps: ex.reps.map((rep, idx) => idx < 3 ? { ...rep, completed: true, timeSec: [34.2, 33.8, 35.0][idx] } : rep),
      }),
    };
    expect(dec31Edited.exercises.find((e) => e.phase === 'main')!.reps[3].timeSec).toBeNull();
    expect(computeRunningSessionActualDistance(dec31Edited)).toBe(600);

    const week = getWeekRange('2026-12-31'); // 2026-12-28 .. 2027-01-03
    const records: DailyRecord[] = [{
      programId: running.programId,
      date: '2026-12-31',
      recordType: 'running',
      formatVersion: 2,
      exercises: [],
      runningSessions: [dec31Edited],
      updatedAt: '2026-12-31T10:00:00.000Z',
      localRevision: 1,
      syncStatus: 'dirty',
    }];
    const stats = getWeeklyRunningStats([running], records, week);
    expect(stats.plannedSessions).toBe(2);
    expect(stats.completedSessions).toBe(1);
    expect(stats.plannedMainDistanceM).toBe(1090);
    expect(stats.actualMainDistanceM).toBe(600);
    expect(stats.categories.map((c) => ({ cat: c.category, planned: c.plannedMainDistanceM, actual: c.actualMainDistanceM }))).toEqual([
      { cat: 'Run A', planned: 290, actual: 0 },
      { cat: 'Run B', planned: 800, actual: 600 },
    ]);
    // Timing stats: fastest 33.8, avg (34.2+33.8+35.0)/3 = 34.33, target [33, 35] -> all 3 inclusive on target!
    expect(stats.timings).toEqual([expect.objectContaining({
      exerciseKey: 'repeat_200',
      distanceM: 200,
      count: 3,
      fastestSec: 33.8,
      averageSec: 34.33,
      targetRange: [33, 35],
      onTargetCount: 3,
    })]);

    // Strength muscle totals remain completely untouched by running / Pogo
    const strengthProgress = getCycleWeeklyProgress([SYNTHETIC_GPP1_STRENGTH, running], records, week);
    const strengthOnly = getCycleWeeklyProgress([SYNTHETIC_GPP1_STRENGTH], [], week);
    expect(strengthProgress).toEqual(strengthOnly);
  });

  it('computes 1/7 split segments 2 x (300m + 100m) = 800m, and 1st set completed = 400m while 2nd stays empty', () => {
    const running = parseSyntheticRunning();
    const jan07 = running.sessions.find((s) => s.date === '2027-01-07')!;
    expect(computeSessionPlannedMainDistance(jan07)).toEqual({ kind: 'fixed', meters: 800 });

    const proj = projectRunningSession(running, jan07);
    const main = proj.exercises.find((e) => e.phase === 'main')!;
    expect(main.reps).toHaveLength(2);
    expect(main.reps[0].restSec).toEqual([600, 720]);
    expect(main.reps[0].segments).toHaveLength(2);
    expect(main.reps[0].segments![0].restAfterSec).toBe(60);
    expect(main.reps[1].restSec).toBeNull();

    // Complete set 1 segments only (300m in 54.0s, 100m in 16.5s); leave set 2 untouched
    const edited = {
      ...proj,
      exercises: proj.exercises.map((ex) => ex.phase !== 'main' ? ex : {
        ...ex,
        reps: ex.reps.map((rep, idx) => idx !== 0 ? rep : {
          ...rep,
          completed: true,
          segments: rep.segments!.map((seg, segIdx) => ({
            ...seg,
            completed: true,
            timeSec: segIdx === 0 ? 54.0 : 16.5,
          })),
        }),
      }),
    };
    expect(computeRunningSessionActualDistance(edited)).toBe(400);

    // Check segment timing stats do not mix 300m and 100m
    const week = getWeekRange('2027-01-07');
    const stats = getWeeklyRunningStats([running], [{
      programId: running.programId,
      date: '2027-01-07',
      recordType: 'running',
      formatVersion: 2,
      exercises: [],
      runningSessions: [edited],
      updatedAt: '2027-01-07T10:00:00.000Z',
      localRevision: 1,
      syncStatus: 'dirty',
    }], week);
    expect(stats.timings).toHaveLength(2);
    expect(stats.timings.find((t) => t.distanceM === 300)).toMatchObject({ fastestSec: 54, onTargetCount: 1 });
    expect(stats.timings.find((t) => t.distanceM === 100)).toMatchObject({ fastestSec: 16.5, onTargetCount: 1 });
  });

  it('detects declared mainDistanceM mismatch and resolves custom or uncategorized session categories', () => {
    const running = parseSyntheticRunning();
    const modifiedSession = { ...running.sessions[0], mainDistanceM: 999 };
    const check = checkSessionMainDistance(modifiedSession);
    expect(check.mismatch).toBe(true);
    expect(check.computed).toEqual({ kind: 'fixed', meters: 260 });

    expect(resolveRunningCategory({ sessionId: 's1', title: 'Run A｜加速' })).toBe('Run A');
    expect(resolveRunningCategory({ sessionId: 's2', title: '自由跑課' })).toBe('未分類');
    expect(resolveRunningCategory({ sessionId: 's2', title: '自由跑課' }, { categoryOverrides: { s2: 'Run B' } })).toBe('Run B');
  });
});
