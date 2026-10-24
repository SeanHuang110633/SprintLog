import { addCalendarDays, getWeekRange } from '../../domain/dateOnly';
import { getPlannedSetsByMuscle } from '../../domain/progress';
import { parseProgramJson } from '../../domain/schemas';
import type { ProgramValidationResult } from '../../domain/schemas';
import type { Program } from '../../domain/types';
import type { TrainingRepository } from '../../db/repository';

export type ProgramPreview = Readonly<{
  program: Program;
  trainingDays: number;
  exerciseCount: number;
  weeklyTargets: readonly Readonly<{
    startDate: string;
    endDate: string;
    setsByMuscle: ReturnType<typeof getPlannedSetsByMuscle>;
  }>[];
}>;

export function previewProgram(program: Program): ProgramPreview {
  const trainingDays = new Set(program.sessions.map((session) => session.date)).size;
  const exerciseCount = program.sessions.reduce((sum, session) => sum + session.exercises.length, 0);
  const weeklyTargets = [];
  for (let date = getWeekRange(program.startDate).startDate; date <= program.endDate; date = addCalendarDays(date, 7)) {
    const week = getWeekRange(date);
    weeklyTargets.push({ ...week, setsByMuscle: getPlannedSetsByMuscle(program, week) });
  }
  return { program, trainingDays, exerciseCount, weeklyTargets };
}

export function previewProgramJson(text: string): ProgramValidationResult & { preview?: ProgramPreview } {
  const result = parseProgramJson(text);
  return result.success ? { ...result, preview: previewProgram(result.data) } : result;
}

export class ProgramService {
  constructor(private readonly repository: TrainingRepository) {}

  previewJson(text: string) { return previewProgramJson(text); }
  listPrograms() { return this.repository.listPrograms(); }
  getActiveProgramId() { return this.repository.getActiveProgramId(); }
  setActiveProgramId(id: string) { return this.repository.setActiveProgramId(id); }
  updateMetadata(id: string, metadata: Pick<Program, 'name' | 'goal'>) {
    return this.repository.updateProgramMetadata(id, metadata);
  }
  async confirmImport(preview: ProgramPreview) {
    const result = await this.repository.importProgram(preview.program);
    if (result === 'conflict') return result;
    if (!await this.repository.getActiveProgramId()) await this.repository.setActiveProgramId(preview.program.programId);
    return result;
  }
}
