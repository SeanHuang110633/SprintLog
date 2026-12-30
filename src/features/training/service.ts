import { z } from 'zod';
import { setGroupSchema } from '../../domain/schemas';
import {
  ensurePlannedSnapshot,
  expandGroupsToActualSets,
  reindexActualSets,
  resolveRootInstanceId,
  summarizeSetsToGroups,
} from '../../domain/strength';
import { MUSCLE_GROUPS } from '../../domain/types';
import type {
  ActualSetRecord,
  DailyExerciseRecord,
  DateOnly,
  ExerciseDefinition,
  MuscleGroup,
  RunningSessionRecord,
  SetGroup,
} from '../../domain/types';
import type { TrainingRepository } from '../../db/repository';

const actualSetInputSchema = z.object({
  setId: z.string().trim().min(1).optional(),
  weightKg: z.number().finite().nonnegative('重量不可為負數'),
  reps: z.number().int('次數必須為整數').positive('次數必須大於 0'),
  completed: z.boolean(),
  rpe: z.number().finite().min(1).max(10).optional(),
  rir: z.number().finite().min(0).max(10).optional(),
  restSec: z.number().finite().nonnegative().optional(),
  note: z.string().trim().max(200).optional(),
  completedAt: z.string().optional(),
});

const noteOnlySchema = z.strictObject({
  note: z.string().trim().max(500, '備註不可超過 500 字').optional(),
});

/**
 * General daily edit schema:
 * - For modern `actualSets` exercises: strictly note-only (passing `actualGroups` is rejected by service).
 * - For legacy `actualGroups`-only exercises: allows updating `actualGroups` and `note`.
 * Never allows altering `exerciseKey`, `name`, or `primaryMuscle`.
 */
const exerciseEditSchema = z.strictObject({
  actualGroups: z.array(setGroupSchema).optional(),
  note: z.string().trim().max(500, '備註不可超過 500 字').optional(),
});

const customExerciseInputSchema = z.strictObject({
  name: z.string().trim().min(1),
  primaryMuscle: z.enum(MUSCLE_GROUPS),
  actualGroups: z.array(setGroupSchema),
  note: z.string().trim().max(500, '備註不可超過 500 字').optional(),
});

export type ExerciseEdit = Readonly<{
  actualGroups?: readonly SetGroup[];
  note?: string;
}>;

export type CustomExerciseInput = Readonly<{
  name: string;
  primaryMuscle: MuscleGroup;
  actualGroups: readonly SetGroup[];
  note?: string;
}>;

export type ActualSetInput = Readonly<{
  setId?: string;
  weightKg: number;
  reps: number;
  completed: boolean;
  rpe?: number;
  rir?: number;
  restSec?: number;
  note?: string;
  completedAt?: string;
}>;

function materializeSets(exercise: DailyExerciseRecord): ActualSetRecord[] {
  if (exercise.actualSets !== undefined) {
    return reindexActualSets(exercise.actualSets.map((s) => ({ ...s })));
  }
  return expandGroupsToActualSets(exercise.actualGroups, exercise.completed);
}

function applySetsToExercise(
  exercise: DailyExerciseRecord,
  sets: readonly ActualSetRecord[],
): DailyExerciseRecord {
  const reindexed = reindexActualSets(sets);
  const completedCount = reindexed.filter((s) => s.completed).length;
  // P2-2: Preserve legacyGroupsOrderUnknown across weight/rep/completion/add/delete edits;
  // it may ONLY be cleared by explicit user confirmation (confirmLegacySetOrder).
  return {
    ...exercise,
    actualSets: reindexed,
    actualGroups: summarizeSetsToGroups(reindexed),
    completed: reindexed.length > 0 && completedCount === reindexed.length,
  };
}

function editExercise(
  exercises: readonly DailyExerciseRecord[],
  instanceId: string,
  transform: (exercise: DailyExerciseRecord) => DailyExerciseRecord,
): DailyExerciseRecord[] {
  let found = false;
  const result = exercises.map((exercise) => {
    if (exercise.instanceId !== instanceId) return exercise;
    found = true;
    return transform(exercise);
  });
  if (!found) throw new Error('找不到當日動作');
  return result;
}

/** Single UI entry point. A rejected save leaves the caller's edit input intact for retry. */
export class TrainingService {
  constructor(private readonly repository: TrainingRepository) {}

  getDailyView(programId: string, date: DateOnly) {
    return this.repository.getDailyView(programId, date);
  }

  listDailyRecords(programId: string, startDate: DateOnly, endDate: DateOnly) {
    return this.repository.listDailyRecords(programId, startDate, endDate);
  }

  listCycleDailyRecords(programIds: readonly string[], startDate: DateOnly, endDate: DateOnly) {
    return this.repository.listCycleDailyRecords(programIds, startDate, endDate);
  }

  getRunningDailyView(programId: string, date: DateOnly) {
    return this.repository.getRunningDailyView(programId, date);
  }

  saveRunningSession(programId: string, date: DateOnly, updated: RunningSessionRecord) {
    const now = new Date();
    const stamped: RunningSessionRecord = { ...updated, updatedAt: now.toISOString() };
    return this.repository.updateRunningDailyRecord(programId, date, (sessions) => {
      const idx = sessions.findIndex((item) => item.recordId === stamped.recordId);
      if (idx >= 0) {
        return sessions.map((item, i) => (i === idx ? stamped : item));
      }
      return [...sessions, stamped];
    }, now);
  }

  addUnplannedRunningSession(
    programId: string,
    date: DateOnly,
    input: Readonly<{ title: string; category?: string; distanceM: number | null; timeSec: number | null; note?: string }>,
  ) {
    const title = input.title.trim();
    if (!title) throw new Error('補登跑課名稱不可空白');
    if (input.distanceM !== null && (!Number.isFinite(input.distanceM) || input.distanceM < 0)) {
      throw new Error('距離必須為非負數字');
    }
    if (input.timeSec !== null && (!Number.isFinite(input.timeSec) || input.timeSec < 0)) {
      throw new Error('秒數必須為非負數字');
    }
    const now = new Date();
    const recordId = `run-unplanned:${crypto.randomUUID()}`;
    const exerciseId = `custom:${crypto.randomUUID()}`;
    const note = input.note?.trim();
    const session: RunningSessionRecord = {
      recordId,
      source: 'unplanned',
      title,
      ...(input.category?.trim() ? { category: input.category.trim() } : {}),
      status: 'completed',
      plannedMainDistanceM: null,
      exercises: [{
        instanceId: exerciseId,
        source: 'custom',
        exerciseKey: 'unplanned_run',
        name: title,
        phase: 'main',
        completed: true,
        reps: [{
          repId: 'unplanned-r1',
          setIndex: 1,
          repIndex: 1,
          distanceM: input.distanceM,
          timeSec: input.timeSec,
          completed: true,
        }],
        ...(note ? { note } : {}),
      }],
      ...(note ? { note } : {}),
      updatedAt: now.toISOString(),
    };
    return this.repository.updateRunningDailyRecord(
      programId,
      date,
      (sessions) => [...sessions, session],
      now,
    );
  }

  deleteUnplannedRunningSession(programId: string, date: DateOnly, recordId: string) {
    return this.repository.updateRunningDailyRecord(programId, date, (sessions) => {
      const target = sessions.find((item) => item.recordId === recordId);
      if (!target || target.source !== 'unplanned') throw new Error('找不到未排課補登紀錄');
      return sessions.filter((item) => item.recordId !== recordId);
    });
  }

  getWeeklyProgressExpanded() { return this.repository.getWeeklyProgressExpanded(); }
  setWeeklyProgressExpanded(expanded: boolean) { return this.repository.setWeeklyProgressExpanded(expanded); }

  setExerciseCompletion(programId: string, date: DateOnly, instanceId: string, completed: boolean) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        const totalSets = exercise.actualSets !== undefined
          ? exercise.actualSets.length
          : exercise.actualGroups.reduce((sum, group) => sum + group.sets, 0);
        if (completed && (exercise.removedFromDay || totalSets === 0)) {
          throw new Error('零實際組數或已移除的動作不能標記完成');
        }
        if (exercise.actualSets !== undefined) {
          const nowIso = new Date().toISOString();
          const nextSets = exercise.actualSets.map((s) => ({
            ...s,
            completed,
            ...(completed && !s.completedAt ? { completedAt: nowIso } : {}),
          }));
          return { ...exercise, actualSets: nextSets, completed };
        }
        return { ...exercise, completed };
      },
    ));
  }

  /**
   * Update ONLY the exercise's note without touching actualSets, setIds, completion states,
   * completedAt, or any per-set metadata (P1).
   */
  updateExerciseNote(programId: string, date: DateOnly, instanceId: string, note?: string) {
    const parsed = noteOnlySchema.parse({ note });
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        const next: DailyExerciseRecord = { ...exercise };
        delete (next as { note?: string }).note;
        if (parsed.note) {
          return { ...next, note: parsed.note };
        }
        return next;
      },
    ));
  }

  /**
   * General daily exercise edit:
   * - For modern `actualSets` exercises: strictly note-only; refuses `actualGroups` replacement so
   *   completed sets, setIds, completedAt, and per-set fields can NEVER be wiped out (P1).
   * - For legacy `actualGroups`-only exercises: preserves backward-compatible group + note editing.
   */
  editExercise(programId: string, date: DateOnly, instanceId: string, input: ExerciseEdit) {
    const { note, actualGroups } = exerciseEditSchema.parse(input);
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        if (exercise.actualSets !== undefined) {
          if (actualGroups !== undefined) {
            throw new Error('逐組紀錄動作請直接於逐組介面調整重量、次數與組數，一般編輯僅允許修改備註');
          }
          const next: DailyExerciseRecord = { ...exercise };
          delete (next as { note?: string }).note;
          return note ? { ...next, note } : next;
        }
        const nextGroups = actualGroups ?? exercise.actualGroups;
        const rest: DailyExerciseRecord = { ...exercise };
        delete (rest as { note?: string }).note;
        const nextCompleted = nextGroups.length === 0 ? false : exercise.completed;
        return {
          ...rest,
          actualGroups: nextGroups,
          completed: nextCompleted,
          ...(note ? { note } : {}),
        };
      },
    ));
  }

  /** Save exact ordered per-set actual records (preserves e.g. 60, 65, 67, 65 kg without merging). */
  updateExerciseSets(programId: string, date: DateOnly, instanceId: string, sets: readonly ActualSetInput[]) {
    const validated = sets.map((s, idx) => {
      const parsed = actualSetInputSchema.parse(s);
      return {
        setId: parsed.setId || `set-${crypto.randomUUID()}`,
        setIndex: idx + 1,
        weightKg: parsed.weightKg,
        reps: parsed.reps,
        completed: parsed.completed,
        ...(parsed.rpe !== undefined ? { rpe: parsed.rpe } : {}),
        ...(parsed.rir !== undefined ? { rir: parsed.rir } : {}),
        ...(parsed.restSec !== undefined ? { restSec: parsed.restSec } : {}),
        ...(parsed.note ? { note: parsed.note } : {}),
        ...(parsed.completedAt ? { completedAt: parsed.completedAt } : {}),
      } satisfies ActualSetRecord;
    });
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        if (exercise.removedFromDay && validated.some((s) => s.completed)) {
          throw new Error('已移除的動作不能標記組次完成');
        }
        return applySetsToExercise(exercise, validated);
      },
    ));
  }

  toggleSingleSet(programId: string, date: DateOnly, instanceId: string, setId: string, completed: boolean) {
    const nowIso = new Date().toISOString();
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        if (completed && exercise.removedFromDay) throw new Error('已移除的動作不能標記完成');
        const sets = materializeSets(exercise);
        let found = false;
        const nextSets = sets.map((s) => {
          if (s.setId !== setId) return s;
          found = true;
          return { ...s, completed, ...(completed ? { completedAt: nowIso } : {}) };
        });
        if (!found) throw new Error('找不到指定組次');
        return applySetsToExercise(exercise, nextSets);
      },
    ));
  }

  addSingleSet(
    programId: string,
    date: DateOnly,
    instanceId: string,
    input?: Readonly<{ weightKg: number; reps: number; completed?: boolean }>,
  ) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        const sets = materializeSets(exercise);
        const last = sets.at(-1);
        const weightKg = input?.weightKg ?? last?.weightKg ?? 0;
        const reps = input?.reps ?? last?.reps ?? 8;
        if (!Number.isFinite(weightKg) || weightKg < 0) throw new Error('重量不可為負數');
        if (!Number.isInteger(reps) || reps <= 0) throw new Error('次數必須為正整數');
        const nextSet: ActualSetRecord = {
          setId: `set-${crypto.randomUUID()}`,
          setIndex: sets.length + 1,
          weightKg,
          reps,
          completed: input?.completed ?? false,
        };
        return applySetsToExercise(exercise, [...sets, nextSet]);
      },
    ));
  }

  duplicateLastSet(programId: string, date: DateOnly, instanceId: string) {
    return this.addSingleSet(programId, date, instanceId);
  }

  /** Quick-add N identical sets (e.g. 65kg × 8 × 3 sets -> 3 independent ordered set entries). */
  quickAddSets(
    programId: string,
    date: DateOnly,
    instanceId: string,
    input: Readonly<{ count: number; weightKg: number; reps: number; completed?: boolean }>,
  ) {
    if (!Number.isInteger(input.count) || input.count <= 0 || input.count > 20) {
      throw new Error('快速新增組數須為 1 至 20 的整數');
    }
    if (!Number.isFinite(input.weightKg) || input.weightKg < 0) throw new Error('重量不可為負數');
    if (!Number.isInteger(input.reps) || input.reps <= 0) throw new Error('次數必須為正整數');
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        const sets = materializeSets(exercise);
        const added: ActualSetRecord[] = [];
        for (let i = 0; i < input.count; i += 1) {
          added.push({
            setId: `set-${crypto.randomUUID()}`,
            setIndex: sets.length + i + 1,
            weightKg: input.weightKg,
            reps: input.reps,
            completed: input.completed ?? false,
          });
        }
        return applySetsToExercise(exercise, [...sets, ...added]);
      },
    ));
  }

  deleteSingleSet(programId: string, date: DateOnly, instanceId: string, setId: string) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        const sets = materializeSets(exercise);
        const nextSets = sets.filter((s) => s.setId !== setId);
        if (nextSets.length === sets.length) throw new Error('找不到指定組次');
        return applySetsToExercise(exercise, nextSets);
      },
    ));
  }

  /**
   * Reorder a single set up or down while keeping setIds immutable and preserving legacyGroupsOrderUnknown.
   * Creates a pre-edit checkpoint snapshot before modifying legacy unconfirmed historical records.
   */
  async moveSingleSet(
    programId: string,
    date: DateOnly,
    instanceId: string,
    setId: string,
    direction: 'up' | 'down',
  ) {
    const existingRecord = await this.repository.getDailyRecord(programId, date);
    const existingExercise = existingRecord?.exercises.find((item) => item.instanceId === instanceId);
    let checkpointId: string | undefined;
    if (existingExercise?.legacyGroupsOrderUnknown) {
      checkpointId = await this.repository.createBackupCheckpoint();
    }
    const record = await this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        const sets = materializeSets(exercise);
        const idx = sets.findIndex((s) => s.setId === setId);
        if (idx < 0) throw new Error('找不到指定組次');
        const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= sets.length) return exercise;
        const swapped = [...sets];
        const temp = swapped[idx];
        swapped[idx] = swapped[targetIdx];
        swapped[targetIdx] = temp;
        return applySetsToExercise(exercise, swapped);
      },
    ));
    return { record, checkpointId };
  }

  /**
   * Explicitly confirm historical set order after user review/reordering (P2-2).
   * Always creates a recoverable checkpoint snapshot before clearing legacyGroupsOrderUnknown.
   */
  async confirmLegacySetOrder(programId: string, date: DateOnly, instanceId: string) {
    const checkpointId = await this.repository.createBackupCheckpoint();
    const record = await this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        if (exercise.actualSets === undefined) {
          throw new Error('請先將舊版分組資料轉為逐組紀錄後再確認組序');
        }
        const next: DailyExerciseRecord = { ...exercise };
        delete (next as { legacyGroupsOrderUnknown?: boolean }).legacyGroupsOrderUnknown;
        return next;
      },
    ));
    return { record, checkpointId };
  }

  completeAllSets(programId: string, date: DateOnly, instanceId: string) {
    return this.setExerciseCompletion(programId, date, instanceId, true);
  }

  /**
   * Same-day exercise replacement (Phase 2.2):
   * - Preserves original plannedSnapshot without modifying the underlying program or other dates.
   * - If 0 sets are completed: replaces in-place while retaining plannedSnapshot.
   * - If >= 1 set is already completed (mid-session replacement): keeps completed sets on the
   *   original exerciseKey untouched (never reclassifies or deletes completed work!) and creates
   *   a linked replacement entry carrying the remaining uncompleted sets (or 1 fresh set if all were done).
   */
  replaceExerciseForDay(
    programId: string,
    date: DateOnly,
    instanceId: string,
    replacement: Pick<ExerciseDefinition, 'exerciseKey' | 'name' | 'primaryMuscle'>,
  ) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => {
      const idx = exercises.findIndex((ex) => ex.instanceId === instanceId);
      if (idx < 0) throw new Error('找不到當日動作');
      const target = exercises[idx];
      const snapshot = ensurePlannedSnapshot(target);
      const sets = materializeSets(target);
      const completedSets = sets.filter((s) => s.completed);
      const remainingSets = sets.filter((s) => !s.completed);

      // Case A: No completed sets yet -> safe to replace in-place, preserving plannedSnapshot
      if (completedSets.length === 0) {
        const updated: DailyExerciseRecord = {
          ...target,
          ...(snapshot ? { plannedSnapshot: snapshot } : {}),
          exerciseKey: replacement.exerciseKey,
          name: replacement.name,
          primaryMuscle: replacement.primaryMuscle,
          actualSets: sets,
          actualGroups: summarizeSetsToGroups(sets),
        };
        return exercises.map((ex, i) => (i === idx ? updated : ex));
      }

      // Case B: Mid-session replacement (supports unlimited chained replacements — P2-1!)
      // Always link to the root original instanceId and preserve the root's plannedSnapshot.
      const rootId = resolveRootInstanceId(target, exercises);
      const rootExercise = exercises.find((ex) => ex.instanceId === rootId) ?? target;
      const rootSnapshot = rootExercise.plannedSnapshot ?? ensurePlannedSnapshot(rootExercise) ?? snapshot;

      const keptOriginal = applySetsToExercise(
        {
          ...target,
          ...(snapshot ? { plannedSnapshot: snapshot } : {}),
        },
        completedSets,
      );
      const carriedSets: ActualSetRecord[] = remainingSets.length > 0
        ? reindexActualSets(remainingSets)
        : [{
          setId: `set-${crypto.randomUUID()}`,
          setIndex: 1,
          weightKg: completedSets.at(-1)?.weightKg ?? 0,
          reps: completedSets.at(-1)?.reps ?? 8,
          completed: false,
        }];
      const splitReplacement: DailyExerciseRecord = {
        instanceId: `custom:${crypto.randomUUID()}`,
        source: 'custom',
        replacedFromInstanceId: rootId,
        ...(rootSnapshot ? { plannedSnapshot: rootSnapshot } : {}),
        exerciseKey: replacement.exerciseKey,
        name: replacement.name,
        primaryMuscle: replacement.primaryMuscle,
        actualSets: carriedSets,
        actualGroups: summarizeSetsToGroups(carriedSets),
        completed: false,
      };
      const next = [...exercises];
      next.splice(idx, 1, keptOriginal, splitReplacement);
      return next;
    });
  }

  /** Restore a replaced exercise back to its original plannedSnapshot (only when no completed sets would be reclassified). */
  restoreOriginalExercise(programId: string, date: DateOnly, instanceId: string) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        if (!exercise.plannedSnapshot) throw new Error('此動作沒有可恢復的原訂計畫快照');
        const sets = materializeSets(exercise);
        if (sets.some((s) => s.completed)) {
          throw new Error('此替換動作已有已完成組次，請先取消勾選或使用歷史動作重新指定，避免誤改實績歸屬');
        }
        const snap = exercise.plannedSnapshot;
        const restoredSets = expandGroupsToActualSets(snap.plannedGroups, false, exercise.instanceId);
        return {
          ...exercise,
          exerciseKey: snap.exerciseKey,
          name: snap.name,
          primaryMuscle: snap.primaryMuscle,
          actualSets: restoredSets,
          actualGroups: snap.plannedGroups.map((g) => ({ ...g })),
          completed: false,
        };
      },
    ));
  }

  /**
   * Explicitly reassign a historical exercise's exerciseKey/name/muscle (Phase 3.3).
   * Always writes a durable pre-edit backup checkpoint before mutating history!
   */
  async reassignHistoricalExercise(
    programId: string,
    date: DateOnly,
    instanceId: string,
    targetExercise: Pick<ExerciseDefinition, 'exerciseKey' | 'name' | 'primaryMuscle'>,
  ) {
    const checkpointId = await this.repository.createBackupCheckpoint();
    const record = await this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        const snapshot = ensurePlannedSnapshot(exercise);
        return {
          ...exercise,
          ...(snapshot ? { plannedSnapshot: snapshot } : {}),
          exerciseKey: targetExercise.exerciseKey,
          name: targetExercise.name,
          primaryMuscle: targetExercise.primaryMuscle,
        };
      },
    ));
    return { record, checkpointId };
  }

  /**
   * Convert a legacy actualGroups record into editable per-set actualSets after saving a recoverable snapshot.
   */
  async convertLegacyGroupsToSets(programId: string, date: DateOnly, instanceId: string) {
    const checkpointId = await this.repository.createBackupCheckpoint();
    const record = await this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        if (exercise.actualSets !== undefined) return exercise;
        const expanded = expandGroupsToActualSets(exercise.actualGroups, exercise.completed);
        return {
          ...exercise,
          actualSets: expanded,
          legacyGroupsOrderUnknown: true,
        };
      },
    ));
    return { record, checkpointId };
  }

  setRemovedFromDay(programId: string, date: DateOnly, instanceId: string, removed: boolean) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => editExercise(
      exercises,
      instanceId,
      (exercise) => {
        const nextSets = removed && exercise.actualSets !== undefined
          ? exercise.actualSets.map((s) => ({ ...s, completed: false }))
          : exercise.actualSets;
        return {
          ...exercise,
          ...(nextSets !== undefined ? { actualSets: nextSets } : {}),
          removedFromDay: removed,
          completed: removed ? false : exercise.completed,
        };
      },
    ));
  }

  addCustomExercise(programId: string, date: DateOnly, exerciseKey: string, input: CustomExerciseInput) {
    if (!exerciseKey.trim()) throw new Error('動作種類 ID 不可空白');
    const { note, ...edit } = customExerciseInputSchema.parse(input);
    const instanceId = `custom:${crypto.randomUUID()}`;
    const actualSets = expandGroupsToActualSets(edit.actualGroups, false);
    return this.repository.updateDailyRecord(programId, date, (exercises) => [
      ...exercises,
      {
        instanceId,
        source: 'custom',
        exerciseKey,
        ...edit,
        actualSets,
        completed: false,
        ...(note ? { note } : {}),
      },
    ]);
  }

  removeCustomExercise(programId: string, date: DateOnly, instanceId: string) {
    return this.repository.updateDailyRecord(programId, date, (exercises) => {
      const target = exercises.find((exercise) => exercise.instanceId === instanceId);
      if (!target || target.source !== 'custom') throw new Error('找不到當日自訂動作');
      const targetParent = target.replacedFromInstanceId;
      // Re-link any legacy multi-hop child that pointed to the removed item so it never becomes orphaned
      return exercises
        .filter((exercise) => exercise.instanceId !== instanceId)
        .map((exercise) => {
          if (exercise.replacedFromInstanceId !== instanceId) return exercise;
          if (targetParent) return { ...exercise, replacedFromInstanceId: targetParent };
          const copy: DailyExerciseRecord = { ...exercise };
          delete (copy as { replacedFromInstanceId?: string }).replacedFromInstanceId;
          return copy;
        });
    });
  }
}
