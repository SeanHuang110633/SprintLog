import { describe, expect, it } from 'vitest';
import { isValidDateOnly } from './dateOnly';
import { compareProgramContent, plannedInstanceId, programContentSignature, withProgramMetadata } from './programs';
import { parseProgramJson, validateProgram } from './schemas';
import type { ProgramValidationError } from './schemas';
import type { PlannedExercise, PlannedSession, Program } from './types';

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

const program: Program = {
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
    if (result.success) expect(result.data.sessions[0].exercises[0].plannedGroups[0].weightKg).toBe(80);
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
