import { useCallback, useEffect, useMemo, useState } from 'react';
import { BUILTIN_STRENGTH_EXERCISES } from '../data/builtinExercises';
import { openSprintLogDb } from '../db';
import { groupProgramsByCycle, TrainingRepository } from '../db/repository';
import type { CycleSummary } from '../db/repository';
import type { StoredProgram } from '../db/schema';
import { getCycleId, getTrainingType } from '../domain/types';
import type { ExerciseDefinition } from '../domain/types';
import { ProgramService } from '../features/programs/service';
import { TrainingService } from '../features/training/service';
import { BackupService } from '../features/backup/service';

type Services = Readonly<{
  programs: ProgramService;
  training: TrainingService;
  backup: BackupService;
  repository: TrainingRepository;
}>;

export function useWorkspace() {
  const [services, setServices] = useState<Services | null>(null);
  const [programs, setPrograms] = useState<readonly StoredProgram[]>([]);
  const [activeProgramId, setActiveProgramId] = useState<string | null>(null);
  const [activeCycleId, setActiveCycleId] = useState<string | null>(null);
  const [exerciseLibrary, setExerciseLibrary] = useState<readonly ExerciseDefinition[]>(BUILTIN_STRENGTH_EXERCISES);
  const [recentExerciseKeys, setRecentExerciseKeys] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let close: (() => void) | undefined;
    void openSprintLogDb().then(async (db) => {
      if (!active) { db.close(); return; }
      close = () => db.close();
      const repository = new TrainingRepository(db);
      const programService = new ProgramService(repository);
      const [all, selectedProgram, selectedCycle, library, recentKeys] = await Promise.all([
        programService.listPrograms(),
        programService.getActiveProgramId(),
        programService.getActiveCycleId(),
        repository.listEffectiveExerciseLibrary(),
        repository.getRecentExerciseKeys(),
      ]);
      if (!active) return;
      const fallbackProgram = all.find((entry) => entry.programId === selectedProgram) ?? all[0] ?? null;
      const resolvedCycleId = selectedCycle && all.some((entry) => getCycleId(entry.program) === selectedCycle)
        ? selectedCycle
        : (fallbackProgram ? getCycleId(fallbackProgram.program) : null);
      setServices({
        programs: programService,
        training: new TrainingService(repository),
        backup: new BackupService(db),
        repository,
      });
      setPrograms(all);
      setActiveProgramId(fallbackProgram?.programId ?? null);
      setActiveCycleId(resolvedCycleId);
      setExerciseLibrary(library);
      setRecentExerciseKeys(recentKeys);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : '無法開啟本機資料庫');
    });
    return () => { active = false; close?.(); };
  }, []);

  const refresh = useCallback(async () => {
    if (!services) return;
    const [all, selectedProgram, selectedCycle, library, recentKeys] = await Promise.all([
      services.programs.listPrograms(),
      services.programs.getActiveProgramId(),
      services.programs.getActiveCycleId(),
      services.repository.listEffectiveExerciseLibrary(),
      services.repository.getRecentExerciseKeys(),
    ]);
    const fallbackProgram = all.find((entry) => entry.programId === selectedProgram) ?? all[0] ?? null;
    const resolvedCycleId = selectedCycle && all.some((entry) => getCycleId(entry.program) === selectedCycle)
      ? selectedCycle
      : (fallbackProgram ? getCycleId(fallbackProgram.program) : null);
    setPrograms(all);
    setActiveProgramId(fallbackProgram?.programId ?? null);
    setActiveCycleId(resolvedCycleId);
    setExerciseLibrary(library);
    setRecentExerciseKeys(recentKeys);
  }, [services]);

  const cycles: readonly CycleSummary[] = useMemo(() => groupProgramsByCycle(programs), [programs]);

  const activeCycle = useMemo(
    () => cycles.find((cycle) => cycle.cycleId === activeCycleId) ?? cycles[0] ?? null,
    [cycles, activeCycleId],
  );

  const activeCyclePrograms = useMemo(
    () => (activeCycle ? activeCycle.programs.map((entry) => entry.program) : []),
    [activeCycle],
  );

  const activeProgram = useMemo(() => {
    if (!activeCycle) return undefined;
    const strength = activeCycle.programs.find((entry) => getTrainingType(entry.program) === 'strength');
    return (strength ?? activeCycle.programs[0])?.program;
  }, [activeCycle]);

  return {
    services,
    programs,
    cycles,
    activeProgramId,
    activeCycleId: activeCycle?.cycleId ?? null,
    activeCycle,
    activeCyclePrograms,
    activeProgram,
    exerciseLibrary,
    recentExerciseKeys,
    error,
    refresh,
  };
}
