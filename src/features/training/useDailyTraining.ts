import { useCallback, useEffect, useState } from 'react';
import type { DailyRecord, DateOnly } from '../../domain/types';
import type { DailyView } from '../../db/repository';
import type { ExerciseEdit } from './service';
import { TrainingService } from './service';

export type PendingEdit = Readonly<{ instanceId: string; input: ExerciseEdit }>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '保存失敗，請重試';
}

/** One shared view and one error channel for daily training UI. */
export function useDailyTraining(
  service: TrainingService,
  programId: string,
  date: DateOnly,
  onSaved?: (record: DailyRecord) => void,
) {
  const key = JSON.stringify([programId, date]);
  const [loadedView, setView] = useState<DailyView | null>(null);
  const [errorState, setError] = useState<{ key: string; message: string } | null>(null);
  const [pendingState, setPendingEdit] = useState<(PendingEdit & { key: string }) | null>(null);
  const [saving, setSaving] = useState(false);
  const view = loadedView?.programId === programId && loadedView.date === date ? loadedView : null;
  const error = errorState?.key === key ? errorState.message : null;
  const pendingEdit = pendingState?.key === key ? pendingState : null;

  useEffect(() => {
    let active = true;
    void service.getDailyView(programId, date).then(
      (result) => { if (active) setView(result); },
      (reason: unknown) => { if (active) setError({ key, message: errorMessage(reason) }); },
    );
    return () => { active = false; };
  }, [service, programId, date, key]);

  const applyRecord = useCallback((record: DailyRecord) => {
    setView({ programId, date, exercises: record.exercises, record });
    onSaved?.(record);
  }, [programId, date, onSaved]);

  const saveEdit = useCallback(async (instanceId: string, input: ExerciseEdit) => {
    const retryInput = structuredClone(input);
    setPendingEdit({ key, instanceId, input: retryInput });
    setError(null);
    setSaving(true);
    try {
      const record = await service.editExercise(programId, date, instanceId, retryInput);
      applyRecord(record);
      setPendingEdit(null);
      return record;
    } catch (reason) {
      setError({ key, message: errorMessage(reason) });
      throw reason;
    } finally {
      setSaving(false);
    }
  }, [service, programId, date, key, applyRecord]);

  const retryEdit = useCallback(() => {
    if (!pendingEdit) throw new Error('沒有待重試的編輯');
    return saveEdit(pendingEdit.instanceId, pendingEdit.input);
  }, [pendingEdit, saveEdit]);

  const commit = useCallback(async (save: () => Promise<DailyRecord>) => {
    setError(null);
    setSaving(true);
    try {
      const record = await save();
      applyRecord(record);
      return record;
    } catch (reason) {
      setError({ key, message: errorMessage(reason) });
      throw reason;
    } finally {
      setSaving(false);
    }
  }, [applyRecord, key]);

  const setCompletion = useCallback((instanceId: string, completed: boolean) => commit(
    () => service.setExerciseCompletion(programId, date, instanceId, completed),
  ), [commit, service, programId, date]);
  const setRemoved = useCallback((instanceId: string, removed: boolean) => commit(
    () => service.setRemovedFromDay(programId, date, instanceId, removed),
  ), [commit, service, programId, date]);
  const addCustom = useCallback((exerciseKey: string, input: ExerciseEdit) => commit(
    () => service.addCustomExercise(programId, date, exerciseKey, input),
  ), [commit, service, programId, date]);
  const removeCustom = useCallback((instanceId: string) => commit(
    () => service.removeCustomExercise(programId, date, instanceId),
  ), [commit, service, programId, date]);

  return { view, error, saving, pendingEdit, saveEdit, retryEdit, setCompletion, setRemoved, addCustom, removeCustom };
}
