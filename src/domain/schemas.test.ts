import { describe, expect, it } from 'vitest';
import { isValidDateOnly } from './dateOnly';
import { compareProgramContent, plannedInstanceId, programContentSignature, withProgramMetadata } from './programs';
import { parseProgramJson, validateProgram } from './schemas';
import type { ProgramValidationError } from './schemas';
import { isStrengthProgram, MUSCLE_GROUPS, MUSCLE_LABELS } from './types';
import type { PlannedExercise, PlannedSession, StrengthProgram } from './types';

const squat: PlannedExercise = {
  exerciseId: 'squat-1',
  exerciseKey: 'barbell_squat',
  name: '深蹲',
  primaryMuscle: 'quads',
  plannedGroups: [{ sets: 4, reps: 8, weightKg: 80 }],
};

const firstSession: PlannedSession = {
  sessionId: 'lower-a',
  date: '2026-10-06',
  title: '下肢 A',
  exercises: [squat],
};

const program: StrengthProgram = {
  schemaVersion: 1,
  programId: '20261006-hypertrophy',
  name: '三週肌肥大訓練',
  goal: '維持基礎力量',
  startDate: '2026-10-06',
  endDate: '2026-10-26',
  sessions: [firstSession],
};

function errorsFor(input: unknown): readonly ProgramValidationError[] {
  const result = validateProgram(input);
  if (result.success) throw new Error('預期驗證失敗');
  return result.errors;
}

describe('program JSON validation', () => {
  it('accepts a valid plan and keeps the complete structure', () => {
    const result = parseProgramJson(JSON.stringify(program));
    expect(result.success).toBe(true);
    if (result.success && isStrengthProgram(result.data)) {
      expect(result.data.sessions[0].exercises[0].plannedGroups[0].weightKg).toBe(80);
    }
  });

  it('checks real Gregorian dates, including century leap years', () => {
    expect(isValidDateOnly('2024-02-29')).toBe(true);
    expect(isValidDateOnly('2000-02-29')).toBe(true);
    for (const value of ['2025-02-29', '1900-02-29', '2026-04-31', '2026-13-01', '0000-01-01', '2026-2-01']) {
      expect(isValidDateOnly(value)).toBe(false);
      expect(errorsFor({ ...program, startDate: value })).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: '$.startDate' })]),
      );
    }
  });

  it('accepts an inclusive boundary date and rejects reversed or out-of-range dates', () => {
    expect(validateProgram({ ...program, sessions: [{ ...firstSession, date: program.endDate }] }).success).toBe(true);
    expect(errorsFor({ ...program, endDate: '2026-10-05' })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.endDate' })]),
    );
    expect(errorsFor({ ...program, sessions: [{ ...firstSession, date: '2026-10-27' }] })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].date' })]),
    );
  });

  it('reports exact paths and reasons for missing fields and invalid values without partial data', () => {
    const invalid = {
      ...program,
      sessions: [{
        ...firstSession,
        exercises: [{ exerciseId: 'squat-1', exerciseKey: 'barbell_squat', name: '深蹲', plannedGroups: [{ sets: -2, reps: 8, weightKg: 80 }] }],
      }],
    };
    const result = validateProgram(invalid);
    expect(result.success).toBe(false);
    if (result.success) throw new Error('預期驗證失敗');
    expect(result.errors).toEqual(expect.arrayContaining([
      { path: '$.sessions[0].exercises[0].primaryMuscle', reason: expect.any(String) },
      { path: '$.sessions[0].exercises[0].plannedGroups[0].sets', reason: expect.any(String) },
    ]));
    expect(result).not.toHaveProperty('data');
  });

  it('rejects duplicate IDs at the correct scope', () => {
    const secondSession = { ...firstSession, sessionId: 'upper-a', exercises: [{ ...squat, exerciseId: 'squat-1' }] };
    expect(validateProgram({ ...program, sessions: [firstSession, secondSession] }).success).toBe(true);
    expect(errorsFor({ ...program, sessions: [firstSession, { ...secondSession, sessionId: 'lower-a' }] })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.sessions[1].sessionId' })]),
    );
    expect(errorsFor({ ...program, sessions: [{ ...firstSession, exercises: [squat, squat] }] })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].exercises[1].exerciseId' })]),
    );
  });

  it('rejects unsupported versions, invalid groups, unknown muscles and unknown fields', () => {
    expect(errorsFor({ ...program, schemaVersion: 2 })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.schemaVersion' })]),
    );
    expect(errorsFor({ ...program, sessions: [{ ...firstSession, exercises: [{ ...squat, primaryMuscle: 'legs' }] }] })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].exercises[0].primaryMuscle' })]),
    );
    expect(errorsFor({ ...program, sessions: [{ ...firstSession, exercises: [{ ...squat, plannedGroups: [] }] }] })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].exercises[0].plannedGroups' })]),
    );
    expect(errorsFor({ ...program, sessions: [{ ...firstSession, exercises: [{ ...squat, plannedGroups: [{ sets: 1, reps: 1, weightKg: Number.POSITIVE_INFINITY }] }] }] })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].exercises[0].plannedGroups[0].weightKg' })]),
    );
    expect(errorsFor({ ...program, unexpected: true })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.unexpected' })]),
    );
    expect(errorsFor({ ...program, sessions: [{ ...firstSession, exercises: [{ ...squat, extra: 1 }] }] })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].exercises[0].extra' })]),
    );
  });

  it('requires nonblank identifiers and names while allowing an empty goal and no sessions', () => {
    expect(validateProgram({ ...program, goal: '', sessions: [] }).success).toBe(true);
    for (const key of ['programId', 'name'] as const) {
      expect(errorsFor({ ...program, [key]: '  ' })).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: `$.${key}` })]),
      );
    }
    expect(errorsFor({ ...program, sessions: [{ ...firstSession, exercises: [{ ...squat, exerciseKey: ' ' }] }] })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].exercises[0].exerciseKey' })]),
    );
  });

  it('returns a root error for malformed JSON', () => {
    expect(parseProgramJson('{bad')).toEqual({ success: false, errors: [{ path: '$', reason: 'JSON 格式錯誤' }] });
  });

  it('accepts all 11 supported muscle groups with matching labels and rejects unsupported values', () => {
    expect(MUSCLE_GROUPS).toHaveLength(11);
    expect(MUSCLE_LABELS).toEqual({
      chest: '胸肌',
      back: '背肌',
      biceps: '二頭肌',
      triceps: '三頭肌',
      quads: '股四頭肌',
      hamstrings: '腿後肌群',
      shoulders: '三角肌',
      core: '核心',
      calves: '小腿肌群',
      glutes: '臀肌',
      adductors: '內收肌群',
    });

    const allMusclesProgram: StrengthProgram = {
      ...program,
      programId: 'all-11-muscles',
      sessions: [{
        sessionId: 'all-muscles-day',
        date: '2026-10-06',
        title: '全肌群驗證日',
        exercises: MUSCLE_GROUPS.map((muscle, index) => ({
          exerciseId: `ex-${index + 1}`,
          exerciseKey: `exercise_${muscle}`,
          name: `${MUSCLE_LABELS[muscle]}訓練`,
          primaryMuscle: muscle,
          plannedGroups: [{ sets: 2, reps: 10, weightKg: 20 }],
        })),
      }],
    };
    const result = validateProgram(allMusclesProgram);
    expect(result.success).toBe(true);

    for (const badMuscle of ['legs', 'forearms', 'CALVES', 'glute', '']) {
      expect(errorsFor({ ...program, sessions: [{ ...firstSession, exercises: [{ ...squat, primaryMuscle: badMuscle }] }] })).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].exercises[0].primaryMuscle' })]),
      );
    }
  });

  it('validates a minimal GPP-1 fixture containing calves, glutes, and adductors exercises', () => {
    const gppFixture: StrengthProgram = {
      schemaVersion: 1,
      programId: 'gpp-1-minimal-fixture',
      name: 'GPP-1 最小驗證課表',
      goal: '驗證新增三肌群動作',
      startDate: '2026-10-05',
      endDate: '2026-11-22',
      sessions: [
        {
          sessionId: 'gpp-day-1',
          date: '2026-10-05',
          title: '下肢與內收肌訓練',
          exercises: [
            { exerciseId: 'calf-stand', exerciseKey: 'single_leg_standing_calf_raise', name: '站姿單腳提踵', primaryMuscle: 'calves', plannedGroups: [{ sets: 3, reps: 12, weightKg: 10 }] },
            { exerciseId: 'calf-seat', exerciseKey: 'seated_calf_raise', name: '坐姿提踵', primaryMuscle: 'calves', plannedGroups: [{ sets: 3, reps: 15, weightKg: 30 }] },
            { exerciseId: 'glute-thrust', exerciseKey: 'single_leg_hip_thrust', name: '單腳臀推', primaryMuscle: 'glutes', plannedGroups: [{ sets: 3, reps: 10, weightKg: 20 }] },
            { exerciseId: 'glute-ext', exerciseKey: 'roman_chair_hip_extension', name: '羅馬椅髖伸', primaryMuscle: 'glutes', plannedGroups: [{ sets: 3, reps: 12, weightKg: 10 }] },
            { exerciseId: 'adductor-copenhagen', exerciseKey: 'short_lever_copenhagen_plank', name: '短槓桿哥本哈根棒式', primaryMuscle: 'adductors', plannedGroups: [{ sets: 3, reps: 8, weightKg: 0 }] },
          ],
        },
      ],
    };
    const result = parseProgramJson(JSON.stringify(gppFixture));
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.sessions[0].exercises).toHaveLength(5);
  });

  it('supports optional exercise note up to 500 chars and rejects over-length or non-string notes', () => {
    const withNote = {
      ...program,
      sessions: [{ ...firstSession, exercises: [{ ...squat, note: '保持核心收緊，下蹲控制速度' }] }],
    };
    const valid = validateProgram(withNote);
    expect(valid.success).toBe(true);
    if (valid.success) expect(valid.data.sessions[0].exercises[0].note).toBe('保持核心收緊，下蹲控制速度');

    expect(errorsFor({
      ...program,
      sessions: [{ ...firstSession, exercises: [{ ...squat, note: 'a'.repeat(501) }] }],
    })).toEqual(expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].exercises[0].note' })]));

    expect(errorsFor({
      ...program,
      sessions: [{ ...firstSession, exercises: [{ ...squat, note: 123 }] }],
    })).toEqual(expect.arrayContaining([expect.objectContaining({ path: '$.sessions[0].exercises[0].note' })]));
  });
});

describe('program identity and metadata', () => {
  it('keeps tuple-based planned IDs collision-free for common ambiguous strings', () => {
    expect(plannedInstanceId('ab', 'c')).not.toBe(plannedInstanceId('a', 'bc'));
    expect(plannedInstanceId('a,b', 'c')).not.toBe(plannedInstanceId('a', 'b,c'));
    expect(plannedInstanceId('a"', 'b')).not.toBe(plannedInstanceId('a', '"b'));
    expect(plannedInstanceId('ab', 'c')).toBe(plannedInstanceId('ab', 'c'));
  });

  it('ignores editable metadata but distinguishes planned content and order', () => {
    const renamed = withProgramMetadata(program, { name: '新名稱', goal: '新目標' });
    expect(renamed.sessions).toBe(program.sessions);
    expect(programContentSignature(renamed)).toBe(programContentSignature(program));
    expect(compareProgramContent(program, renamed)).toBe('duplicate');
    expect(compareProgramContent(undefined, program)).toBe('new');
    expect(compareProgramContent(program, { ...program, programId: 'another-id' })).toBe('new');
    expect(compareProgramContent(program, { ...program, sessions: [{ ...firstSession, exercises: [{ ...squat, plannedGroups: [{ sets: 3, reps: 8, weightKg: 80 }] }] }] })).toBe('conflict');
    expect(compareProgramContent(program, { ...program, sessions: [firstSession, { ...firstSession, sessionId: 'second' }] })).toBe('conflict');
    const secondSession = { ...firstSession, sessionId: 'second' };
    expect(programContentSignature({ ...program, sessions: [firstSession, secondSession] })).not.toBe(
      programContentSignature({ ...program, sessions: [secondSession, firstSession] }),
    );
    expect(programContentSignature({ sessions: program.sessions, goal: program.goal, name: program.name, endDate: program.endDate, startDate: program.startDate, programId: program.programId, schemaVersion: 1 })).toBe(
      programContentSignature(program),
    );
  });

  it('rejects invalid metadata through the only metadata update helper', () => {
    expect(() => withProgramMetadata(program, { name: ' ', goal: '仍有目標' })).toThrow();
  });
});
