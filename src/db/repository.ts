import type { IDBPDatabase } from 'idb';
import { BUILTIN_EXERCISE_MAP } from '../data/builtinExercises';
import { isDateWithinRange, isValidDateOnly } from '../domain/dateOnly';
import { projectPlannedExercises } from '../domain/dailyRecords';
import {
  generateCustomExerciseKey,
  isBuiltinExerciseKey,
  isValidExerciseKeyFormat,
  mergeExerciseLibrary,
} from '../domain/exercises';
import { compareProgramContent, programContentSignature, withProgramMetadata } from '../domain/programs';
import {
  doesSessionSnapshotMatchCurrentPrescription,
  hasRunningSessionActualContent,
  isSameRunningSessionActual,
  mergeAndValidateRunningProgram,
  projectRunningSession,
  resolveSessionPlannedMainDistance,
  stableSourceActualId,
} from '../domain/running';
import { validateProgram } from '../domain/schemas';
import { getCycleId, getTrainingType, isRunningProgram, isStrengthProgram } from '../domain/types';
import type {
  DailyExerciseRecord,
  DailyRecord,
  DateOnly,
  ExerciseDefinition,
  ExerciseKeyMapping,
  MuscleGroup,
  Program,
  RunningPlannedSession,
  RunningProgram,
  RunningSessionRecord,
  SyncStatus,
} from '../domain/types';
import {
  DEFAULT_LOCAL_USER_ID,
  type CloudVersion,
  type SprintLogDb,
  type StoredExerciseDefinition,
  type StoredExerciseMapping,
  type StoredProgram,
  type SyncBaseline,
} from './schema';

export type DailyView = Readonly<{
  programId: string;
  date: DateOnly;
  exercises: readonly DailyExerciseRecord[];
  record: DailyRecord | null;
}>;

export type RunningDailyView = Readonly<{
  programId: string;
  date: DateOnly;
  plannedSessions: readonly RunningPlannedSession[];
  isMissingPlanDate: boolean;
  sessions: readonly RunningSessionRecord[];
  record: DailyRecord | null;
}>;

export type CycleSummary = Readonly<{
  cycleId: string;
  name: string;
  startDate: DateOnly;
  endDate: DateOnly;
  programs: readonly StoredProgram[];
}>;

export type ImportResult = 'new' | 'duplicate' | 'conflict';

export type ExerciseImportBatch = Readonly<{
  userId?: string;
  newExercises: readonly ExerciseDefinition[];
  reactivatedKeys: readonly string[];
  newMappings: readonly ExerciseKeyMapping[];
}>;

export type CreateExerciseInput = Readonly<{
  exerciseKey?: string;
  name: string;
  englishName?: string;
  primaryMuscle: MuscleGroup;
  secondaryMuscles?: readonly MuscleGroup[];
  equipment?: string;
  aliases?: readonly string[];
}>;

export type UpdateExercisePatch = Readonly<{
  name?: string;
  englishName?: string;
  primaryMuscle?: MuscleGroup;
  secondaryMuscles?: readonly MuscleGroup[];
  equipment?: string;
  aliases?: readonly string[];
}>;

export type ProgramApplyOptions = Readonly<{
  cycleId?: string;
  importSourceActuals?: boolean;
  allowPlanUpdate?: boolean;
  resolveActualConflict?: 'keep_existing' | 'overwrite';
  overwriteActualSessionIds?: readonly string[];
  exerciseResolution?: ExerciseImportBatch;
  now?: Date;
}>;

export type ProgramApplyResult = Readonly<{
  status: 'new' | 'updated' | 'duplicate' | 'conflict';
  program: Program;
  checkpointId?: string;
  importedActuals: number;
  overwrittenActuals: number;
  skippedActualConflicts: readonly DateOnly[];
  retainedSessionIds: readonly string[];
}>;

export function groupProgramsByCycle(programs: readonly StoredProgram[]): readonly CycleSummary[] {
  const map = new Map<string, StoredProgram[]>();
  for (const entry of programs) {
    const cycleId = getCycleId(entry.program);
    const list = map.get(cycleId) ?? [];
    list.push(entry);
    map.set(cycleId, list);
  }
  return Array.from(map.entries()).map(([cycleId, members]) => {
    const sorted = [...members].sort((a, b) => {
      const aStrength = getTrainingType(a.program) === 'strength' ? 0 : 1;
      const bStrength = getTrainingType(b.program) === 'strength' ? 0 : 1;
      if (aStrength !== bStrength) return aStrength - bStrength;
      return a.importedAt.localeCompare(b.importedAt);
    });
    const primary = sorted[0].program;
    let startDate = primary.startDate;
    let endDate = primary.endDate;
    for (const item of sorted) {
      if (item.program.startDate < startDate) startDate = item.program.startDate;
      if (item.program.endDate > endDate) endDate = item.program.endDate;
    }
    const baseName = primary.name.includes('｜') && sorted.length > 1
      ? primary.name.split('｜')[0].trim() || primary.name
      : primary.name;
    return {
      cycleId,
      name: baseName,
      startDate,
      endDate,
      programs: sorted,
    };
  });
}

function mergeRunningRecordSessions(
  program: RunningProgram,
  date: DateOnly,
  existing: DailyRecord | null,
): RunningSessionRecord[] {
  const planned = program.sessions.filter((session) => session.date === date);
  const plannedById = new Map(planned.map((session) => [session.sessionId, session]));
  const existingSessions = existing?.runningSessions ? structuredClone([...existing.runningSessions]) : [];
  const existingSessionIds = new Set(existingSessions.map((item) => item.sessionId).filter(Boolean));

  // Refresh empty drafts (no actual content) to latest planRevision; keep historical records with actuals frozen!
  const merged = existingSessions.map((item) => {
    if (item.source === 'planned' && item.sessionId && !hasRunningSessionActualContent(item)) {
      const latestPlanned = plannedById.get(item.sessionId);
      if (latestPlanned && (item.planRevision ?? 1) !== (program.planRevision ?? 1)) {
        return projectRunningSession(program, latestPlanned, { applySourceActual: false });
      }
    }
    return item;
  });

  for (const session of planned) {
    if (!existingSessionIds.has(session.sessionId)) {
      merged.push(projectRunningSession(program, session, { applySourceActual: false }));
    }
  }
  return merged;
}

export class TrainingRepository {
  constructor(private readonly db: IDBPDatabase<SprintLogDb>) {}

  async importProgram(input: unknown, now = new Date()): Promise<ImportResult> {
    await this.assertWorkspaceAccess();
    const parsed = validateProgram(input);
    if (!parsed.success) throw new Error(`課表驗證失敗：${parsed.errors[0]?.path ?? '$'}`);
    const program = parsed.data;
    const transaction = this.db.transaction('programs', 'readwrite');
    try {
      const store = transaction.objectStore('programs');
      const previous = await store.get(program.programId);
      const comparison = compareProgramContent(previous?.program, program);
      if (comparison === 'new') {
        const stored: StoredProgram = {
          programId: program.programId,
          program,
          programHash: programContentSignature(program),
          importedAt: now.toISOString(),
        };
        await store.put(stored);
      }
      await transaction.done;
      return comparison;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Atomically apply a validated program (strength or running), creating a pre-import snapshot,
   * preserving cycle association, retaining omitted existing running sessions (P1-1),
   * separating plan idempotency from explicit actual overwrite (P2-2), and persisting
   * mainDistanceSource choices (P2-1).
   */
  async applyProgramImport(input: Program, options: ProgramApplyOptions = {}): Promise<ProgramApplyResult> {
    await this.assertWorkspaceAccess();
    const now = options.now ?? new Date();
    const existingAll = await this.listPrograms();
    const previousEntry = existingAll.find((entry) => entry.programId === input.programId);
    const knownType = previousEntry ? getTrainingType(previousEntry.program) : undefined;
    const revalidated = validateProgram(input, { knownTrainingType: knownType });
    if (!revalidated.success) {
      throw new Error(`課表驗證失敗：${revalidated.errors[0]?.path ?? '$'}：${revalidated.errors[0]?.reason ?? ''}`);
    }

    const baseProgram = revalidated.data;
    const targetCycleId = options.cycleId?.trim()
      || (previousEntry ? getCycleId(previousEntry.program) : undefined)
      || baseProgram.cycleId?.trim()
      || undefined;

    let incomingProgram: Program = targetCycleId && targetCycleId !== baseProgram.programId
      ? { ...baseProgram, cycleId: targetCycleId }
      : baseProgram;

    // Phase 0 + P1: Shared merge + full re-validation (blocks out-of-range shortened cycles AND cross-date moves of sessions with actuals)
    const retainedSessionIds: string[] = [];
    let movedEmptyDrafts: readonly Readonly<{ sessionId: string; oldDate: DateOnly }>[] = [];
    let mergedProgram: Program = incomingProgram;

    if (isRunningProgram(incomingProgram) && previousEntry && isRunningProgram(previousEntry.program)) {
      const existingProgramRecords = await this.db.getAllFromIndex('dailyRecords', 'by-program', incomingProgram.programId);
      const mergeResult = mergeAndValidateRunningProgram(previousEntry.program, incomingProgram, existingProgramRecords);
      if (!mergeResult.success) {
        const detail = mergeResult.errors.map((e) => `${e.path}：${e.reason}`).join('；');
        throw new Error(`合併課表驗證失敗：${detail || '週期日期與既有課次或紀錄不相容'}`);
      }
      mergedProgram = mergeResult.merged;
      incomingProgram = mergeResult.normalizedIncoming;
      retainedSessionIds.push(...mergeResult.retainedSessions.map((session) => session.sessionId));
      movedEmptyDrafts = mergeResult.movedEmptyDrafts;
    }

    const comparison = compareProgramContent(previousEntry?.program, mergedProgram);
    const sameCycle = !previousEntry || getCycleId(previousEntry.program) === getCycleId(mergedProgram);
    const sameMeta = !previousEntry
      || (previousEntry.program.name === mergedProgram.name && previousEntry.program.goal === mergedProgram.goal);

    if (comparison === 'conflict' && !options.allowPlanUpdate) {
      return {
        status: 'conflict',
        program: mergedProgram,
        importedActuals: 0,
        overwrittenActuals: 0,
        skippedActualConflicts: [],
        retainedSessionIds: [],
      };
    }

    const planNeedsWrite = !previousEntry || comparison !== 'duplicate' || !sameCycle || !sameMeta;

    // P2-2: Evaluate source actual actions independently of whether the plan content changed!
    type ActualAction =
      | { kind: 'insert'; session: RunningPlannedSession; projected: RunningSessionRecord }
      | { kind: 'overwrite'; session: RunningPlannedSession; projected: RunningSessionRecord; existingIdx: number }
      | { kind: 'identical'; session: RunningPlannedSession }
      | { kind: 'skip_conflict'; session: RunningPlannedSession };

    const actualActions: ActualAction[] = [];
    const skippedActualConflicts: DateOnly[] = [];

    if (isRunningProgram(incomingProgram) && isRunningProgram(mergedProgram) && options.importSourceActuals !== false) {
      const overwriteSet = options.overwriteActualSessionIds !== undefined
        ? new Set(options.overwriteActualSessionIds)
        : null;

      for (const session of incomingProgram.sessions) {
        if (!session.actual) continue;
        const expectedActualId = stableSourceActualId(mergedProgram.programId, session.sessionId);
        const existingRec = await this.db.get('dailyRecords', [mergedProgram.programId, session.date]);
        const existingSessions = existingRec?.runningSessions ?? [];
        const sameSessionIdx = existingSessions.findIndex(
          (item) => item.importActualId === expectedActualId || item.sessionId === session.sessionId,
        );
        const projected = projectRunningSession(mergedProgram, session, { applySourceActual: true, now });

        if (sameSessionIdx < 0) {
          actualActions.push({ kind: 'insert', session, projected });
          continue;
        }

        const existingSession = existingSessions[sameSessionIdx];
        if (isSameRunningSessionActual(existingSession, projected)) {
          actualActions.push({ kind: 'identical', session });
          continue;
        }

        const confirmedOverwrite = overwriteSet !== null
          ? overwriteSet.has(session.sessionId)
          : options.resolveActualConflict === 'overwrite';

        if (confirmedOverwrite) {
          actualActions.push({ kind: 'overwrite', session, projected, existingIdx: sameSessionIdx });
        } else {
          actualActions.push({ kind: 'skip_conflict', session });
          skippedActualConflicts.push(session.date);
        }
      }
    }

    const actualsNeedWrite = actualActions.some((a) => a.kind === 'insert' || a.kind === 'overwrite');
    const exerciseBatch = options.exerciseResolution;
    const exerciseChangesNeedWrite = Boolean(
      exerciseBatch && (
        exerciseBatch.newExercises.length > 0
        || exerciseBatch.reactivatedKeys.length > 0
        || exerciseBatch.newMappings.length > 0
      ),
    );

    // Pure idempotent re-import: neither plan, actuals, nor exercise library needs writing -> zero writes!
    if (!planNeedsWrite && !actualsNeedWrite && !exerciseChangesNeedWrite && previousEntry) {
      return {
        status: 'duplicate',
        program: previousEntry.program,
        importedActuals: 0,
        overwrittenActuals: 0,
        skippedActualConflicts,
        retainedSessionIds,
      };
    }

    // Create durable pre-import checkpoint snapshot BEFORE any plan, exercise, or actual writes
    const checkpointId = await this.createBackupCheckpoint(now);

    const nextPlanRevision = comparison === 'conflict'
      ? ((previousEntry?.program.planRevision ?? 1) + 1)
      : (previousEntry?.program.planRevision ?? mergedProgram.planRevision ?? 1);

    let finalProgram: Program = mergedProgram;
    if (isRunningProgram(mergedProgram)) {
      finalProgram = {
        ...mergedProgram,
        planRevision: nextPlanRevision,
      };
    } else if (comparison === 'conflict') {
      finalProgram = { ...mergedProgram, planRevision: nextPlanRevision };
    }

    const transaction = this.db.transaction(
      ['programs', 'dailyRecords', 'settings', 'exerciseLibrary', 'exerciseMappings'],
      'readwrite',
    );
    let importedActuals = 0;
    let overwrittenActuals = 0;
    try {
      const programStore = transaction.objectStore('programs');
      const recordStore = transaction.objectStore('dailyRecords');
      const settingsStore = transaction.objectStore('settings');
      const exerciseStore = transaction.objectStore('exerciseLibrary');
      const mappingStore = transaction.objectStore('exerciseMappings');

      if (exerciseBatch && exerciseChangesNeedWrite) {
        const activeUserSetting = await settingsStore.get('activeUserId');
        const userId = exerciseBatch.userId
          ?? (activeUserSetting?.key === 'activeUserId' ? activeUserSetting.value : DEFAULT_LOCAL_USER_ID);
        const nowIso = now.toISOString();

        for (const def of exerciseBatch.newExercises) {
          if (BUILTIN_EXERCISE_MAP.has(def.exerciseKey)) continue;
          const existingEx = await exerciseStore.get([userId, def.exerciseKey]);
          if (existingEx) continue;
          const definition: ExerciseDefinition = {
            ...def,
            isCustom: true,
            isActive: true,
            createdAt: def.createdAt || nowIso,
            updatedAt: nowIso,
            revision: def.revision ?? 1,
          };
          const storedDef: StoredExerciseDefinition = {
            userId,
            exerciseKey: definition.exerciseKey,
            definition,
            syncStatus: 'dirty',
          };
          await exerciseStore.put(storedDef);
        }

        for (const key of exerciseBatch.reactivatedKeys) {
          const existingEx = await exerciseStore.get([userId, key]);
          const builtinBase = BUILTIN_EXERCISE_MAP.get(key);
          const base = existingEx?.definition ?? builtinBase;
          if (!base) continue;
          const definition: ExerciseDefinition = {
            ...base,
            isActive: true,
            updatedAt: nowIso,
            revision: (existingEx?.definition.revision ?? base.revision ?? 0) + 1,
          };
          const reactivated: StoredExerciseDefinition = {
            userId,
            exerciseKey: definition.exerciseKey,
            definition,
            syncStatus: 'dirty',
          };
          await exerciseStore.put(reactivated);
        }

        for (const mapping of exerciseBatch.newMappings) {
          if (!mapping.sourceKey.trim() || mapping.sourceKey === mapping.targetExerciseKey) continue;
          // Guard: never redirect an already-used canonical key in builtin or user library
          if (BUILTIN_EXERCISE_MAP.has(mapping.sourceKey)) {
            throw new Error(`不可將內建正式動作識別碼「${mapping.sourceKey}」重新導向`);
          }
          const existingCanonical = await exerciseStore.get([userId, mapping.sourceKey]);
          if (existingCanonical) {
            throw new Error(`不可將既有正式動作識別碼「${mapping.sourceKey}」重新導向`);
          }
          const existingMap = await mappingStore.get([userId, mapping.sourceKey]);
          const nextMapping: ExerciseKeyMapping = {
            ...mapping,
            createdAt: existingMap?.mapping.createdAt ?? mapping.createdAt ?? nowIso,
            updatedAt: nowIso,
            revision: (existingMap?.mapping.revision ?? 0) + 1,
          };
          const storedMap: StoredExerciseMapping = {
            userId,
            sourceKey: nextMapping.sourceKey,
            mapping: nextMapping,
            syncStatus: 'dirty',
          };
          await mappingStore.put(storedMap);
        }
      }

      if (planNeedsWrite) {
        const stored: StoredProgram = {
          programId: finalProgram.programId,
          program: finalProgram,
          programHash: programContentSignature(finalProgram),
          importedAt: previousEntry?.importedAt ?? now.toISOString(),
          metadataSyncStatus: 'dirty',
        };
        await programStore.put(stored);

        // Clean up any moved empty drafts from their old dates (sessions with no actual content)
        for (const moved of movedEmptyDrafts) {
          const oldRec = await recordStore.get([finalProgram.programId, moved.oldDate]);
          if (!oldRec?.runningSessions?.length) continue;
          const remaining = oldRec.runningSessions.filter(
            (item) => !(item.sessionId === moved.sessionId && !hasRunningSessionActualContent(item)),
          );
          if (remaining.length !== oldRec.runningSessions.length) {
            if (remaining.length === 0) {
              await recordStore.delete([finalProgram.programId, moved.oldDate]);
            } else {
              await recordStore.put({
                ...oldRec,
                runningSessions: remaining,
                updatedAt: now.toISOString(),
                localRevision: oldRec.localRevision + 1,
                syncStatus: 'dirty',
              });
            }
          }
        }

        // P2: Historical Plan Snapshot freeze & lifecycle update rules:
        // - Empty draft (no actual content): safely refresh full snapshot atomically to latest Current Plan.
        // - Record with actual content (in-progress with logs OR completed):
        //   * If prescription changed -> FREEZE historical snapshot untouched (planRevision, plannedGroupsSnapshot, plannedMainDistanceM, plannedMainDistanceSource stay consistent).
        //   * If prescription is identical and ONLY declared/computed preference changed (P2-1) -> update plannedMainDistanceM/Source consistently.
        if (isRunningProgram(finalProgram)) {
          for (const session of finalProgram.sessions) {
            const existingRec = await recordStore.get([finalProgram.programId, session.date]);
            if (!existingRec?.runningSessions?.length) continue;
            const resolved = resolveSessionPlannedMainDistance(session);
            let changed = false;
            const nextSessions = existingRec.runningSessions.map((item) => {
              if (item.source !== 'planned' || item.sessionId !== session.sessionId) return item;
              if (!hasRunningSessionActualContent(item)) {
                const refreshed = projectRunningSession(finalProgram, session, { applySourceActual: false, now });
                if (
                  item.planRevision !== refreshed.planRevision
                  || item.plannedMainDistanceM !== refreshed.plannedMainDistanceM
                  || item.plannedMainDistanceSource !== refreshed.plannedMainDistanceSource
                  || JSON.stringify(item.exercises) !== JSON.stringify(refreshed.exercises)
                ) {
                  changed = true;
                  return { ...refreshed, recordId: item.recordId };
                }
                return item;
              }
              // Has actual content: only update distance choice if underlying prescription is IDENTICAL (P2-1)
              const samePrescription = doesSessionSnapshotMatchCurrentPrescription(item, session);
              const sameDeclared = item.plannedDeclaredMainDistanceM === undefined
                || item.plannedDeclaredMainDistanceM === session.mainDistanceM;
              if (
                samePrescription
                && sameDeclared
                && (item.plannedMainDistanceM !== resolved.effectiveMeters || item.plannedMainDistanceSource !== resolved.source)
              ) {
                changed = true;
                return {
                  ...item,
                  plannedMainDistanceM: resolved.effectiveMeters,
                  plannedMainDistanceSource: resolved.source,
                };
              }
              return item;
            });
            if (changed) {
              await recordStore.put({
                ...existingRec,
                runningSessions: nextSessions,
                updatedAt: now.toISOString(),
                localRevision: existingRec.localRevision + 1,
                syncStatus: 'dirty',
              });
            }
          }
        }
      }

      // Apply only confirmed 'insert' and 'overwrite' actuals; untouched records remain intact!
      if (isRunningProgram(finalProgram)) {
        for (const action of actualActions) {
          if (action.kind !== 'insert' && action.kind !== 'overwrite') continue;
          const existingRec = await recordStore.get([finalProgram.programId, action.session.date]);
          const existingSessions = existingRec?.runningSessions ?? [];
          const projected = projectRunningSession(finalProgram, action.session, { applySourceActual: true, now });

          if (action.kind === 'overwrite') {
            const expectedActualId = stableSourceActualId(finalProgram.programId, action.session.sessionId);
            const idx = existingSessions.findIndex(
              (item) => item.importActualId === expectedActualId || item.sessionId === action.session.sessionId,
            );
            const nextSessions = idx >= 0
              ? existingSessions.map((item, i) => (i === idx ? projected : item))
              : [...existingSessions, projected];
            await recordStore.put({
              programId: finalProgram.programId,
              date: action.session.date,
              recordType: 'running',
              formatVersion: 2,
              exercises: [],
              runningSessions: nextSessions,
              updatedAt: now.toISOString(),
              localRevision: (existingRec?.localRevision ?? 0) + 1,
              syncStatus: 'dirty',
            });
            importedActuals += 1;
            overwrittenActuals += 1;
          } else {
            await recordStore.put({
              programId: finalProgram.programId,
              date: action.session.date,
              recordType: 'running',
              formatVersion: 2,
              exercises: [],
              runningSessions: [...existingSessions, projected],
              updatedAt: now.toISOString(),
              localRevision: (existingRec?.localRevision ?? 0) + 1,
              syncStatus: 'dirty',
            });
            importedActuals += 1;
          }
        }
      }

      const active = await settingsStore.get('activeProgramId');
      if (!active) {
        await settingsStore.put({ key: 'activeProgramId', value: finalProgram.programId });
      }
      const activeCycle = await settingsStore.get('activeCycleId');
      if (!activeCycle) {
        await settingsStore.put({ key: 'activeCycleId', value: getCycleId(finalProgram) });
      }

      await transaction.done;
      return {
        status: previousEntry ? 'updated' : 'new',
        program: planNeedsWrite ? finalProgram : previousEntry!.program,
        checkpointId,
        importedActuals,
        overwrittenActuals,
        skippedActualConflicts,
        retainedSessionIds,
      };
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async getProgram(programId: string): Promise<Program | null> {
    await this.assertWorkspaceAccess();
    return (await this.db.get('programs', programId))?.program ?? null;
  }

  async listPrograms(): Promise<readonly StoredProgram[]> {
    await this.assertWorkspaceAccess();
    return this.db.getAll('programs');
  }

  async listCycles(): Promise<readonly CycleSummary[]> {
    return groupProgramsByCycle(await this.listPrograms());
  }

  async listAllDailyRecords(): Promise<readonly DailyRecord[]> {
    await this.assertWorkspaceAccess();
    return this.db.getAll('dailyRecords');
  }

  async getCloudVersion(userId: string, kind: CloudVersion['kind'], programId: string, date = ''): Promise<CloudVersion | undefined> {
    return this.db.get('cloudVersions', [userId, kind, programId, date]);
  }

  async confirmCloudProgram(userId: string, snapshot: Program, revision: number, fingerprint: string): Promise<boolean> {
    const normalized = userId.trim().toLowerCase();
    const transaction = this.db.transaction(['programs', 'cloudVersions', 'settings'], 'readwrite');
    const owner = await transaction.objectStore('settings').get('localOwnerUserId');
    if (owner?.key === 'localOwnerUserId' && owner.value !== normalized) {
      await transaction.done;
      return false;
    }
    const store = transaction.objectStore('programs');
    const current = await store.get(snapshot.programId);
    const unchanged = current && JSON.stringify(current.program) === JSON.stringify(snapshot);
    if (current && unchanged) await store.put({ ...current, metadataSyncStatus: 'synced' });
    await transaction.objectStore('cloudVersions').put({ userId: normalized, kind: 'program', programId: snapshot.programId, date: '', revision, fingerprint });
    await transaction.done;
    return Boolean(unchanged);
  }

  async confirmCloudRecord(userId: string, snapshot: DailyRecord, revision: number, fingerprint: string): Promise<boolean> {
    const normalized = userId.trim().toLowerCase();
    const transaction = this.db.transaction(['dailyRecords', 'cloudVersions', 'settings'], 'readwrite');
    const owner = await transaction.objectStore('settings').get('localOwnerUserId');
    if (owner?.key === 'localOwnerUserId' && owner.value !== normalized) {
      await transaction.done;
      return false;
    }
    const store = transaction.objectStore('dailyRecords');
    const current = await store.get([snapshot.programId, snapshot.date]);
    const unchanged = current?.localRevision === snapshot.localRevision && current.updatedAt === snapshot.updatedAt;
    if (current && unchanged) await store.put({ ...current, syncStatus: 'synced' });
    await transaction.objectStore('cloudVersions').put({ userId: normalized, kind: 'record', programId: snapshot.programId, date: snapshot.date, revision, fingerprint });
    await transaction.done;
    return Boolean(unchanged);
  }

  async setCloudVersion(userId: string, kind: CloudVersion['kind'], programId: string, date: string, revision: number, fingerprint: string): Promise<void> {
    await this.db.put('cloudVersions', { userId, kind, programId, date, revision, fingerprint });
  }

  async getSyncBaseline(spreadsheetId: string, programId: string, date: string): Promise<SyncBaseline | undefined> {
    return this.db.get('syncBaselines', [spreadsheetId, programId, date]);
  }

  async putSyncBaseline(spreadsheetId: string, programId: string, date: string, raw: string): Promise<void> {
    await this.db.put('syncBaselines', { spreadsheetId, programId, date, raw, syncedAt: new Date().toISOString() });
  }

  async confirmRecordUpload(spreadsheetId: string, snapshot: DailyRecord, raw: string): Promise<boolean> {
    const transaction = this.db.transaction(['dailyRecords', 'syncBaselines'], 'readwrite');
    const store = transaction.objectStore('dailyRecords');
    const current = await store.get([snapshot.programId, snapshot.date]);
    const unchanged = current?.localRevision === snapshot.localRevision && current.updatedAt === snapshot.updatedAt;
    if (current && unchanged) await store.put({ ...current, syncStatus: 'synced' });
    await transaction.objectStore('syncBaselines').put({
      spreadsheetId, programId: snapshot.programId, date: snapshot.date, raw, syncedAt: new Date().toISOString(),
    });
    await transaction.done;
    return Boolean(unchanged);
  }

  async confirmProgramUpload(spreadsheetId: string, snapshot: Program, raw: string): Promise<void> {
    const transaction = this.db.transaction(['programs', 'syncBaselines'], 'readwrite');
    const store = transaction.objectStore('programs');
    const current = await store.get(snapshot.programId);
    if (current && JSON.stringify(current.program) === raw) await store.put({ ...current, metadataSyncStatus: 'synced' });
    await transaction.objectStore('syncBaselines').put({
      spreadsheetId, programId: snapshot.programId, date: '__program__', raw, syncedAt: new Date().toISOString(),
    });
    await transaction.done;
  }

  async markProgramDirty(programId: string): Promise<void> {
    const transaction = this.db.transaction('programs', 'readwrite');
    const current = await transaction.store.get(programId);
    if (current) await transaction.store.put({ ...current, metadataSyncStatus: 'dirty' });
    await transaction.done;
  }

  async markRecordDirty(programId: string, date: DateOnly): Promise<void> {
    const transaction = this.db.transaction('dailyRecords', 'readwrite');
    const current = await transaction.store.get([programId, date]);
    if (current) await transaction.store.put({ ...current, syncStatus: 'dirty' });
    await transaction.done;
  }

  async getActiveProgramId(): Promise<string | null> {
    await this.assertWorkspaceAccess();
    const setting = await this.db.get('settings', 'activeProgramId');
    return setting?.key === 'activeProgramId' ? setting.value : null;
  }

  async setActiveProgramId(programId: string): Promise<void> {
    await this.assertWorkspaceAccess();
    const transaction = this.db.transaction(['programs', 'settings'], 'readwrite');
    try {
      const entry = await transaction.objectStore('programs').get(programId);
      if (!entry) throw new Error('找不到週期');
      await transaction.objectStore('settings').put({ key: 'activeProgramId', value: programId });
      await transaction.objectStore('settings').put({ key: 'activeCycleId', value: getCycleId(entry.program) });
      await transaction.done;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async getActiveCycleId(): Promise<string | null> {
    await this.assertWorkspaceAccess();
    const setting = await this.db.get('settings', 'activeCycleId');
    if (setting?.key === 'activeCycleId') return setting.value;
    const activeProgramId = await this.getActiveProgramId();
    if (!activeProgramId) return null;
    const program = await this.getProgram(activeProgramId);
    return program ? getCycleId(program) : null;
  }

  async setActiveCycleId(cycleId: string): Promise<void> {
    const all = await this.listPrograms();
    const members = all.filter((entry) => getCycleId(entry.program) === cycleId);
    if (members.length === 0) throw new Error('找不到週期');
    const primary = members.find((entry) => getTrainingType(entry.program) === 'strength') ?? members[0];
    const transaction = this.db.transaction('settings', 'readwrite');
    await transaction.store.put({ key: 'activeCycleId', value: cycleId });
    await transaction.store.put({ key: 'activeProgramId', value: primary.programId });
    await transaction.done;
  }

  async getSpreadsheetId(): Promise<string | null> {
    const setting = await this.db.get('settings', 'spreadsheetId');
    return setting?.key === 'spreadsheetId' ? setting.value : null;
  }

  async setSpreadsheetId(id: string): Promise<void> {
    if (!id.trim()) throw new Error('試算表 ID 不可空白');
    const transaction = this.db.transaction(['settings', 'programs', 'dailyRecords'], 'readwrite');
    const previous = await transaction.objectStore('settings').get('spreadsheetId');
    if (previous?.key === 'spreadsheetId' && previous.value !== id) {
      const programs = transaction.objectStore('programs');
      for (const entry of await programs.getAll()) await programs.put({ ...entry, metadataSyncStatus: 'dirty' });
      const records = transaction.objectStore('dailyRecords');
      for (const entry of await records.getAll()) await records.put({ ...entry, syncStatus: 'dirty' });
    }
    await transaction.objectStore('settings').put({ key: 'spreadsheetId', value: id });
    await transaction.done;
  }

  async updateProgramMetadata(programId: string, metadata: Pick<Program, 'name' | 'goal'>): Promise<StoredProgram> {
    await this.assertWorkspaceAccess();
    const transaction = this.db.transaction('programs', 'readwrite');
    try {
      const store = transaction.objectStore('programs');
      const previous = await store.get(programId);
      if (!previous) throw new Error('找不到週期');
      const program = withProgramMetadata(previous.program, metadata);
      const changed = program.name !== previous.program.name || program.goal !== previous.program.goal;
      const updated: StoredProgram = {
        ...previous,
        program,
        metadataSyncStatus: changed ? 'dirty' : previous.metadataSyncStatus,
      };
      if (changed) await store.put(updated);
      await transaction.done;
      return updated;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async updateRunningCategoryOverride(programId: string, sessionId: string, category: string): Promise<StoredProgram> {
    await this.assertWorkspaceAccess();
    const trimmed = category.trim();
    if (!trimmed) throw new Error('分類名稱不可為空白');
    const transaction = this.db.transaction('programs', 'readwrite');
    try {
      const store = transaction.objectStore('programs');
      const previous = await store.get(programId);
      if (!previous || !isRunningProgram(previous.program)) throw new Error('找不到跑動課表');
      const updatedProgram: RunningProgram = {
        ...previous.program,
        categoryOverrides: {
          ...previous.program.categoryOverrides,
          [sessionId]: trimmed,
        },
      };
      const updated: StoredProgram = {
        ...previous,
        program: updatedProgram,
        metadataSyncStatus: 'dirty',
      };
      await store.put(updated);
      await transaction.done;
      return updated;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async getDailyRecord(programId: string, date: DateOnly): Promise<DailyRecord | null> {
    await this.assertWorkspaceAccess();
    this.assertDate(date);
    return (await this.db.get('dailyRecords', [programId, date])) ?? null;
  }

  async listDailyRecords(programId: string, startDate: DateOnly, endDate: DateOnly): Promise<readonly DailyRecord[]> {
    await this.assertWorkspaceAccess();
    this.assertDate(startDate);
    this.assertDate(endDate);
    if (startDate > endDate) throw new RangeError('結束日期不可早於開始日期');
    return this.db.getAll('dailyRecords', IDBKeyRange.bound([programId, startDate], [programId, endDate]));
  }

  async listCycleDailyRecords(
    programIds: readonly string[],
    startDate: DateOnly,
    endDate: DateOnly,
  ): Promise<readonly DailyRecord[]> {
    const lists = await Promise.all(programIds.map((id) => this.listDailyRecords(id, startDate, endDate)));
    return lists.flat();
  }

  async getWeeklyProgressExpanded(): Promise<boolean> {
    const setting = await this.db.get('settings', 'uiPreferences');
    return setting?.key === 'uiPreferences' ? setting.value.weeklyProgressExpanded !== false : true;
  }

  async setWeeklyProgressExpanded(expanded: boolean): Promise<void> {
    const transaction = this.db.transaction('settings', 'readwrite');
    try {
      const store = transaction.objectStore('settings');
      const previous = await store.get('uiPreferences');
      const value = previous?.key === 'uiPreferences' ? previous.value : {};
      await store.put({ key: 'uiPreferences', value: { ...value, weeklyProgressExpanded: expanded } });
      await transaction.done;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async getDailyView(programId: string, date: DateOnly): Promise<DailyView> {
    await this.assertWorkspaceAccess();
    this.assertDate(date);
    const transaction = this.db.transaction(['programs', 'dailyRecords'], 'readonly');
    const program = (await transaction.objectStore('programs').get(programId))?.program;
    if (!program) throw new Error('找不到週期');
    this.assertInProgram(date, program);
    const record = (await transaction.objectStore('dailyRecords').get([programId, date])) ?? null;
    await transaction.done;
    return {
      programId,
      date,
      exercises: record?.exercises ?? projectPlannedExercises(program, date),
      record,
    };
  }

  async getRunningDailyView(programId: string, date: DateOnly): Promise<RunningDailyView> {
    await this.assertWorkspaceAccess();
    this.assertDate(date);
    const transaction = this.db.transaction(['programs', 'dailyRecords'], 'readonly');
    const program = (await transaction.objectStore('programs').get(programId))?.program;
    if (!program || !isRunningProgram(program)) throw new Error('找不到跑動課表');
    this.assertInProgram(date, program);
    const record = (await transaction.objectStore('dailyRecords').get([programId, date])) ?? null;
    await transaction.done;
    const plannedSessions = program.sessions.filter((session) => session.date === date);
    const isMissingPlanDate = Boolean(program.missingPlanDates?.includes(date));
    return {
      programId,
      date,
      plannedSessions,
      isMissingPlanDate,
      sessions: mergeRunningRecordSessions(program, date, record),
      record,
    };
  }

  /** Mutation is synchronous so the transaction stays active until put commits. */
  async updateDailyRecord(
    programId: string,
    date: DateOnly,
    mutate: (exercises: readonly DailyExerciseRecord[]) => readonly DailyExerciseRecord[],
    now = new Date(),
  ): Promise<DailyRecord> {
    await this.assertWorkspaceAccess();
    this.assertDate(date);
    const transaction = this.db.transaction(['programs', 'dailyRecords'], 'readwrite');
    try {
      const program = (await transaction.objectStore('programs').get(programId))?.program;
      if (!program) throw new Error('找不到週期');
      this.assertInProgram(date, program);
      const store = transaction.objectStore('dailyRecords');
      const previous = await store.get([programId, date]);
      const source = previous?.exercises ?? projectPlannedExercises(program, date);
      const exercises = structuredClone(mutate(structuredClone(source)));
      const hasV2Features = exercises.some(
        (ex) => ex.actualSets !== undefined || ex.plannedSnapshot !== undefined || ex.replacedFromInstanceId !== undefined,
      );
      const formatVersion = Math.max(previous?.formatVersion ?? 1, hasV2Features ? 2 : 1);
      const record: DailyRecord = {
        programId,
        date,
        ...(formatVersion >= 2 ? { formatVersion } : {}),
        exercises,
        updatedAt: now.toISOString(),
        localRevision: (previous?.localRevision ?? 0) + 1,
        syncStatus: 'dirty',
      };
      await store.put(record);
      await transaction.done;
      return record;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  /** Synchronous mutation for running daily records (supports multiple sessions per day and unplanned logging). */
  async updateRunningDailyRecord(
    programId: string,
    date: DateOnly,
    mutate: (sessions: readonly RunningSessionRecord[]) => readonly RunningSessionRecord[],
    now = new Date(),
  ): Promise<DailyRecord> {
    await this.assertWorkspaceAccess();
    this.assertDate(date);
    const transaction = this.db.transaction(['programs', 'dailyRecords'], 'readwrite');
    try {
      const program = (await transaction.objectStore('programs').get(programId))?.program;
      if (!program || !isRunningProgram(program)) throw new Error('找不到跑動課表');
      this.assertInProgram(date, program);
      const store = transaction.objectStore('dailyRecords');
      const previous = await store.get([programId, date]);
      const source = mergeRunningRecordSessions(program, date, previous ?? null);
      const runningSessions = structuredClone(mutate(structuredClone(source)));
      const record: DailyRecord = {
        programId,
        date,
        recordType: 'running',
        formatVersion: 2,
        exercises: [],
        runningSessions,
        updatedAt: now.toISOString(),
        localRevision: (previous?.localRevision ?? 0) + 1,
        syncStatus: 'dirty',
      };
      await store.put(record);
      await transaction.done;
      return record;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  /** A stale upload cannot overwrite the status of a newer local edit. */
  async setSyncStatusIfRevision(
    programId: string,
    date: DateOnly,
    expectedRevision: number,
    status: SyncStatus,
  ): Promise<boolean> {
    this.assertDate(date);
    const transaction = this.db.transaction('dailyRecords', 'readwrite');
    try {
      const store = transaction.objectStore('dailyRecords');
      const previous = await store.get([programId, date]);
      if (!previous || previous.localRevision !== expectedRevision) {
        await transaction.done;
        return false;
      }
      await store.put({ ...previous, syncStatus: status });
      await transaction.done;
      return true;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already completed or aborted. */ }
      await transaction.done.catch(() => undefined);
      throw error;
    }
  }

  async getActiveUserId(): Promise<string> {
    const setting = await this.db.get('settings', 'activeUserId');
    return setting?.key === 'activeUserId' && setting.value.trim()
      ? setting.value.trim().toLowerCase()
      : DEFAULT_LOCAL_USER_ID;
  }

  async setActiveUserId(userId: string): Promise<void> {
    const trimmed = userId.trim().toLowerCase();
    if (!trimmed) throw new Error('使用者識別碼不可空白');
    await this.db.put('settings', { key: 'activeUserId', value: trimmed });
  }

  async getLocalOwnerUserId(): Promise<string | null> {
    const setting = await this.db.get('settings', 'localOwnerUserId');
    return setting?.key === 'localOwnerUserId' && setting.value.trim()
      ? setting.value.trim().toLowerCase()
      : null;
  }

  async getUnboundLocalDataSummary(): Promise<Readonly<{
    exercises: number;
    mappings: number;
    programs: number;
    records: number;
    hasAny: boolean;
  }>> {
    const [owner, defaultExercises, defaultMappings, programs, records] = await Promise.all([
      this.getLocalOwnerUserId(),
      this.db.getAllFromIndex('exerciseLibrary', 'by-user', DEFAULT_LOCAL_USER_ID),
      this.db.getAllFromIndex('exerciseMappings', 'by-user', DEFAULT_LOCAL_USER_ID),
      this.db.getAll('programs'),
      this.db.getAll('dailyRecords'),
    ]);
    const unboundPrograms = owner === null ? programs.length : 0;
    const unboundRecords = owner === null ? records.length : 0;
    const exercises = defaultExercises.length;
    const mappings = defaultMappings.length;
    return {
      exercises,
      mappings,
      programs: unboundPrograms,
      records: unboundRecords,
      hasAny: exercises > 0 || mappings > 0 || unboundPrograms > 0 || unboundRecords > 0,
    };
  }

  /**
   * Bind the local device workspace to a verified Cloudflare Access userId atomically.
   * Only migrates DEFAULT_LOCAL_USER_ID ('local') exercises/mappings when explicitly confirmed.
   */
  async bindLocalWorkspaceToUser(
    targetUserId: string,
    options: Readonly<{ migrateDefaultLocalData?: boolean }> = {},
  ): Promise<void> {
    const uid = targetUserId.trim().toLowerCase();
    if (!uid || uid === DEFAULT_LOCAL_USER_ID) {
      throw new Error('必須提供有效的雲端使用者識別碼');
    }
    const tx = this.db.transaction(['settings', 'exerciseLibrary', 'exerciseMappings'], 'readwrite');
    try {
      const settings = tx.objectStore('settings');
      const existingOwner = await settings.get('localOwnerUserId');
      if (existingOwner?.key === 'localOwnerUserId' && existingOwner.value !== uid) {
        throw new Error(`本機訓練資料已綁定至 ${existingOwner.value}，不可直接改綁為 ${uid}`);
      }
      await settings.put({ key: 'localOwnerUserId', value: uid });
      await settings.put({ key: 'activeUserId', value: uid });

      if (options.migrateDefaultLocalData) {
        const exStore = tx.objectStore('exerciseLibrary');
        const mapStore = tx.objectStore('exerciseMappings');
        const localExercises = await exStore.index('by-user').getAll(DEFAULT_LOCAL_USER_ID);
        for (const item of localExercises) {
          const already = await exStore.get([uid, item.exerciseKey]);
          if (!already) {
            await exStore.put({ ...item, userId: uid, syncStatus: 'dirty' });
          }
          await exStore.delete([DEFAULT_LOCAL_USER_ID, item.exerciseKey]);
        }
        const localMappings = await mapStore.index('by-user').getAll(DEFAULT_LOCAL_USER_ID);
        for (const item of localMappings) {
          const already = await mapStore.get([uid, item.sourceKey]);
          if (!already) {
            await mapStore.put({ ...item, userId: uid, syncStatus: 'dirty' });
          }
          await mapStore.delete([DEFAULT_LOCAL_USER_ID, item.sourceKey]);
        }
      }
      await tx.done;
    } catch (error) {
      try { tx.abort(); } catch { /* Already completed or aborted. */ }
      await tx.done.catch(() => undefined);
      throw error;
    }
  }

  /** Switch active Exercise Library context without altering localOwnerUserId. */
  async switchActiveUserContext(targetUserId: string): Promise<void> {
    await this.setActiveUserId(targetUserId);
  }

  async isWorkspaceLocked(): Promise<boolean> {
    const [owner, active] = await Promise.all([
      this.getLocalOwnerUserId(),
      this.getActiveUserId(),
    ]);
    return owner !== null && active !== owner;
  }

  async assertWorkspaceAccess(): Promise<void> {
    const [owner, active] = await Promise.all([
      this.getLocalOwnerUserId(),
      this.getActiveUserId(),
    ]);
    if (owner !== null && active !== owner) {
      throw new Error(
        `目前帳戶（${active}）與本機訓練資料擁有者（${owner}）不一致，已鎖定原帳戶的私人課表、紀錄與備份快照存取。`,
      );
    }
  }

  async createBackupCheckpoint(now = new Date()): Promise<string> {
    await this.assertWorkspaceAccess();
    const checkpointId = crypto.randomUUID();
    const userId = await this.getActiveUserId();
    const [allPrograms, allRecords, activeSetting, activeCycleSetting, userExercises, userMappings] = await Promise.all([
      this.db.getAll('programs'),
      this.db.getAll('dailyRecords'),
      this.db.get('settings', 'activeProgramId'),
      this.db.get('settings', 'activeCycleId'),
      this.db.getAllFromIndex('exerciseLibrary', 'by-user', userId),
      this.db.getAllFromIndex('exerciseMappings', 'by-user', userId),
    ]);
    const cleanExercises = userExercises.map((entry) => entry.definition);
    const cleanMappings = userMappings.map((entry) => entry.mapping);
    const checkpointPayload = {
      schemaVersion: 1,
      formatVersions: { program: 1, backup: 2, dailyRecord: 2, exerciseLibrary: 1 },
      exportedAt: now.toISOString(),
      activeProgramId: activeSetting?.key === 'activeProgramId' ? activeSetting.value : null,
      ...(activeCycleSetting?.key === 'activeCycleId' ? { activeCycleId: activeCycleSetting.value } : {}),
      programs: allPrograms.map((entry) => entry.program),
      dailyRecords: allRecords,
      ...(cleanExercises.length > 0 ? { exercises: cleanExercises } : {}),
      ...(cleanMappings.length > 0 ? { exerciseMappings: cleanMappings } : {}),
    };
    const cpTx = this.db.transaction('backupSnapshots', 'readwrite');
    await cpTx.store.put({
      backupId: checkpointId,
      createdAt: now.toISOString(),
      json: JSON.stringify(checkpointPayload, null, 2),
    });
    await cpTx.done;
    return checkpointId;
  }

  async listUserExercises(userId?: string): Promise<readonly StoredExerciseDefinition[]> {
    const uid = userId ?? await this.getActiveUserId();
    return this.db.getAllFromIndex('exerciseLibrary', 'by-user', uid);
  }

  async listEffectiveExerciseLibrary(userId?: string): Promise<readonly ExerciseDefinition[]> {
    const stored = await this.listUserExercises(userId);
    return mergeExerciseLibrary(stored.map((entry) => entry.definition));
  }

  async createCustomExercise(
    input: CreateExerciseInput,
    userId?: string,
    now = new Date(),
  ): Promise<ExerciseDefinition> {
    const uid = userId ?? await this.getActiveUserId();
    const name = input.name.trim();
    if (!name) throw new Error('動作名稱不可空白');
    const nowIso = now.toISOString();
    let exerciseKey = input.exerciseKey?.trim() || generateCustomExerciseKey();
    if (!isValidExerciseKeyFormat(exerciseKey)) {
      exerciseKey = generateCustomExerciseKey();
    }
    if (isBuiltinExerciseKey(exerciseKey)) {
      throw new Error(`動作識別碼「${exerciseKey}」為內建動作保留`);
    }
    const existing = await this.db.get('exerciseLibrary', [uid, exerciseKey]);
    if (existing) {
      throw new Error(`動作識別碼「${exerciseKey}」已存在`);
    }
    const aliases = Array.from(new Set((input.aliases ?? []).map((a) => a.trim()).filter(Boolean)));
    const secondaryMuscles = input.secondaryMuscles?.length
      ? Array.from(new Set(input.secondaryMuscles.filter((m) => m !== input.primaryMuscle)))
      : undefined;
    const definition: ExerciseDefinition = {
      exerciseKey,
      name,
      ...(input.englishName?.trim() ? { englishName: input.englishName.trim() } : {}),
      primaryMuscle: input.primaryMuscle,
      ...(secondaryMuscles?.length ? { secondaryMuscles } : {}),
      ...(input.equipment?.trim() ? { equipment: input.equipment.trim() } : {}),
      aliases,
      isCustom: true,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
      revision: 1,
    };
    const stored: StoredExerciseDefinition = {
      userId: uid,
      exerciseKey,
      definition,
      syncStatus: 'dirty',
    };
    await this.db.put('exerciseLibrary', stored);
    return definition;
  }

  async updateExerciseDefinition(
    exerciseKey: string,
    patch: UpdateExercisePatch,
    userId?: string,
    now = new Date(),
  ): Promise<ExerciseDefinition> {
    const uid = userId ?? await this.getActiveUserId();
    const existing = await this.db.get('exerciseLibrary', [uid, exerciseKey]);
    const builtin = BUILTIN_EXERCISE_MAP.get(exerciseKey);
    const base = existing?.definition ?? builtin;
    if (!base) throw new Error(`找不到動作：${exerciseKey}`);

    const nextName = patch.name !== undefined ? patch.name.trim() : base.name;
    if (!nextName) throw new Error('動作名稱不可空白');
    const nextPrimary = patch.primaryMuscle ?? base.primaryMuscle;
    const nextEnglish = patch.englishName !== undefined
      ? (patch.englishName.trim() || undefined)
      : base.englishName;
    const nextEquipment = patch.equipment !== undefined
      ? (patch.equipment.trim() || undefined)
      : base.equipment;
    const nextSecondary = patch.secondaryMuscles !== undefined
      ? Array.from(new Set(patch.secondaryMuscles.filter((m) => m !== nextPrimary)))
      : base.secondaryMuscles;
    const nextAliases = patch.aliases !== undefined
      ? Array.from(new Set(patch.aliases.map((a) => a.trim()).filter(Boolean)))
      : [...base.aliases];

    const nowIso = now.toISOString();
    const definition: ExerciseDefinition = {
      exerciseKey: base.exerciseKey, // Immutable exerciseKey!
      name: nextName,
      ...(nextEnglish ? { englishName: nextEnglish } : {}),
      primaryMuscle: nextPrimary,
      ...(nextSecondary?.length ? { secondaryMuscles: nextSecondary } : {}),
      ...(nextEquipment ? { equipment: nextEquipment } : {}),
      aliases: nextAliases,
      isCustom: base.isCustom,
      isActive: base.isActive,
      createdAt: existing?.definition.createdAt ?? base.createdAt ?? nowIso,
      updatedAt: nowIso,
      revision: (existing?.definition.revision ?? base.revision ?? 0) + 1,
    };
    const stored: StoredExerciseDefinition = {
      userId: uid,
      exerciseKey: definition.exerciseKey,
      definition,
      syncStatus: 'dirty',
    };
    await this.db.put('exerciseLibrary', stored);
    return definition;
  }

  async setExerciseActive(
    exerciseKey: string,
    isActive: boolean,
    userId?: string,
    now = new Date(),
  ): Promise<ExerciseDefinition> {
    const uid = userId ?? await this.getActiveUserId();
    const existing = await this.db.get('exerciseLibrary', [uid, exerciseKey]);
    const builtin = BUILTIN_EXERCISE_MAP.get(exerciseKey);
    const base = existing?.definition ?? builtin;
    if (!base) throw new Error(`找不到動作：${exerciseKey}`);

    const nowIso = now.toISOString();
    const definition: ExerciseDefinition = {
      ...base,
      isActive,
      createdAt: existing?.definition.createdAt ?? base.createdAt ?? nowIso,
      updatedAt: nowIso,
      revision: (existing?.definition.revision ?? base.revision ?? 0) + 1,
    };
    const stored: StoredExerciseDefinition = {
      userId: uid,
      exerciseKey: definition.exerciseKey,
      definition,
      syncStatus: 'dirty',
    };
    await this.db.put('exerciseLibrary', stored);
    return definition;
  }

  async isExerciseUsedInHistory(exerciseKey: string): Promise<boolean> {
    if (await this.isWorkspaceLocked()) return false;
    const [programs, records] = await Promise.all([
      this.db.getAll('programs'),
      this.db.getAll('dailyRecords'),
    ]);
    for (const stored of programs) {
      if (!isStrengthProgram(stored.program)) continue;
      for (const session of stored.program.sessions) {
        if (session.exercises.some((ex) => ex.exerciseKey === exerciseKey)) return true;
      }
    }
    for (const rec of records) {
      if (rec.recordType === 'running') continue;
      if (rec.exercises.some((ex) => ex.exerciseKey === exerciseKey || ex.plannedSnapshot?.exerciseKey === exerciseKey)) {
        return true;
      }
    }
    return false;
  }

  async deleteCustomExerciseIfUnused(exerciseKey: string, userId?: string): Promise<void> {
    const uid = userId ?? await this.getActiveUserId();
    if (isBuiltinExerciseKey(exerciseKey)) {
      throw new Error('內建動作不可刪除，請改用停用功能');
    }
    if (await this.isExerciseUsedInHistory(exerciseKey)) {
      throw new Error('已有課表或歷史訓練紀錄引用此動作，只能停用，不可直接刪除');
    }
    await this.db.delete('exerciseLibrary', [uid, exerciseKey]);
  }

  async listExerciseMappings(userId?: string): Promise<readonly StoredExerciseMapping[]> {
    const uid = userId ?? await this.getActiveUserId();
    return this.db.getAllFromIndex('exerciseMappings', 'by-user', uid);
  }

  async upsertExerciseMapping(
    input: Readonly<{ sourceKey: string; targetExerciseKey: string; sourceName?: string }>,
    userId?: string,
    now = new Date(),
  ): Promise<ExerciseKeyMapping> {
    const uid = userId ?? await this.getActiveUserId();
    const sourceKey = input.sourceKey.trim();
    const targetExerciseKey = input.targetExerciseKey.trim();
    if (!sourceKey) throw new Error('來源動作識別碼不可空白');
    if (sourceKey === targetExerciseKey) throw new Error('來源與目標動作識別碼不可相同');
    if (isBuiltinExerciseKey(sourceKey) || await this.db.get('exerciseLibrary', [uid, sourceKey])) {
      throw new Error(`不可將已使用的正式動作識別碼「${sourceKey}」重新導向至其他動作`);
    }
    const library = await this.listEffectiveExerciseLibrary(uid);
    if (!library.some((item) => item.exerciseKey === targetExerciseKey)) {
      throw new Error(`找不到目標動作：${targetExerciseKey}`);
    }
    const existing = await this.db.get('exerciseMappings', [uid, sourceKey]);
    const nowIso = now.toISOString();
    const mapping: ExerciseKeyMapping = {
      sourceKey,
      targetExerciseKey,
      ...(input.sourceName?.trim() ? { sourceName: input.sourceName.trim() } : {}),
      createdAt: existing?.mapping.createdAt ?? nowIso,
      updatedAt: nowIso,
      revision: (existing?.mapping.revision ?? 0) + 1,
    };
    const stored: StoredExerciseMapping = {
      userId: uid,
      sourceKey,
      mapping,
      syncStatus: 'dirty',
    };
    await this.db.put('exerciseMappings', stored);
    return mapping;
  }

  async getRecentExerciseKeys(limit = 12): Promise<readonly string[]> {
    if (await this.isWorkspaceLocked()) return [];
    const records = await this.db.getAll('dailyRecords');
    const sorted = [...records]
      .filter((rec) => rec.recordType !== 'running')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const seen = new Set<string>();
    const recent: string[] = [];
    for (const rec of sorted) {
      for (const ex of rec.exercises) {
        if (ex.removedFromDay) continue;
        if (!seen.has(ex.exerciseKey)) {
          seen.add(ex.exerciseKey);
          recent.push(ex.exerciseKey);
          if (recent.length >= limit) return recent;
        }
      }
    }
    return recent;
  }

  async confirmCloudExercise(
    userId: string,
    snapshot: ExerciseDefinition,
    revision: number,
    fingerprint: string,
    localUserId?: string,
  ): Promise<boolean> {
    const normalized = userId.trim().toLowerCase();
    const uid = (localUserId ?? await this.getActiveUserId()).trim().toLowerCase();
    if (uid !== normalized) return false;
    const transaction = this.db.transaction(['exerciseLibrary', 'cloudVersions', 'settings'], 'readwrite');
    const activeSetting = await transaction.objectStore('settings').get('activeUserId');
    const currentActive = activeSetting?.key === 'activeUserId' ? activeSetting.value.trim().toLowerCase() : DEFAULT_LOCAL_USER_ID;
    if (currentActive !== normalized) {
      await transaction.done;
      return false;
    }
    const store = transaction.objectStore('exerciseLibrary');
    const current = await store.get([uid, snapshot.exerciseKey]);
    const unchanged = current && current.definition.updatedAt === snapshot.updatedAt && current.definition.name === snapshot.name;
    if (current && unchanged) {
      await store.put({ ...current, syncStatus: 'synced' });
    }
    await transaction.objectStore('cloudVersions').put({
      userId: normalized, kind: 'exercise', programId: snapshot.exerciseKey, date: '', revision, fingerprint,
    });
    await transaction.done;
    return Boolean(unchanged);
  }

  async confirmCloudMapping(
    userId: string,
    snapshot: ExerciseKeyMapping,
    revision: number,
    fingerprint: string,
    localUserId?: string,
  ): Promise<boolean> {
    const normalized = userId.trim().toLowerCase();
    const uid = (localUserId ?? await this.getActiveUserId()).trim().toLowerCase();
    if (uid !== normalized) return false;
    const transaction = this.db.transaction(['exerciseMappings', 'cloudVersions', 'settings'], 'readwrite');
    const activeSetting = await transaction.objectStore('settings').get('activeUserId');
    const currentActive = activeSetting?.key === 'activeUserId' ? activeSetting.value.trim().toLowerCase() : DEFAULT_LOCAL_USER_ID;
    if (currentActive !== normalized) {
      await transaction.done;
      return false;
    }
    const store = transaction.objectStore('exerciseMappings');
    const current = await store.get([uid, snapshot.sourceKey]);
    const unchanged = current && current.mapping.updatedAt === snapshot.updatedAt && current.mapping.targetExerciseKey === snapshot.targetExerciseKey;
    if (current && unchanged) {
      await store.put({ ...current, syncStatus: 'synced' });
    }
    await transaction.objectStore('cloudVersions').put({
      userId: normalized, kind: 'mapping', programId: snapshot.sourceKey, date: '', revision, fingerprint,
    });
    await transaction.done;
    return Boolean(unchanged);
  }

  async markExerciseDirty(exerciseKey: string, userId?: string): Promise<void> {
    const uid = userId ?? await this.getActiveUserId();
    const tx = this.db.transaction('exerciseLibrary', 'readwrite');
    const current = await tx.store.get([uid, exerciseKey]);
    if (current) await tx.store.put({ ...current, syncStatus: 'dirty' });
    await tx.done;
  }

  async markMappingDirty(sourceKey: string, userId?: string): Promise<void> {
    const uid = userId ?? await this.getActiveUserId();
    const tx = this.db.transaction('exerciseMappings', 'readwrite');
    const current = await tx.store.get([uid, sourceKey]);
    if (current) await tx.store.put({ ...current, syncStatus: 'dirty' });
    await tx.done;
  }

  private assertDate(date: DateOnly): void {
    if (!isValidDateOnly(date)) throw new RangeError(`無效日期：${date}`);
  }

  private assertInProgram(date: DateOnly, program: Program): void {
    if (!isDateWithinRange(date, program)) throw new RangeError('日期不在週期內');
  }
}
