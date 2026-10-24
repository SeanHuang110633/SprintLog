import { useCallback, useEffect, useState } from 'react';
import { openSprintLogDb } from '../db';
import { TrainingRepository } from '../db/repository';
import type { StoredProgram } from '../db/schema';
import { ProgramService } from '../features/programs/service';
import { TrainingService } from '../features/training/service';
import { BackupService } from '../features/backup/service';

type Services = Readonly<{ programs: ProgramService; training: TrainingService; backup: BackupService; repository: TrainingRepository }>;

export function useWorkspace() {
  const [services, setServices] = useState<Services | null>(null);
  const [programs, setPrograms] = useState<readonly StoredProgram[]>([]);
  const [activeProgramId, setActiveProgramId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let close: (() => void) | undefined;
    void openSprintLogDb().then(async (db) => {
      if (!active) { db.close(); return; }
      close = () => db.close();
      const repository = new TrainingRepository(db);
      const programService = new ProgramService(repository);
      const [all, selected] = await Promise.all([programService.listPrograms(), programService.getActiveProgramId()]);
      if (!active) return;
      setServices({ programs: programService, training: new TrainingService(repository), backup: new BackupService(db), repository });
      setPrograms(all);
      setActiveProgramId(selected ?? all[0]?.programId ?? null);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : '無法開啟本機資料庫');
    });
    return () => { active = false; close?.(); };
  }, []);

  const refresh = useCallback(async () => {
    if (!services) return;
    const [all, selected] = await Promise.all([
      services.programs.listPrograms(), services.programs.getActiveProgramId(),
    ]);
    setPrograms(all);
    setActiveProgramId(selected ?? all[0]?.programId ?? null);
  }, [services]);

  return { services, programs, activeProgramId, error, refresh };
}
