import type { IDBPDatabase } from 'idb';
import { isDateWithinRange, isValidDateOnly } from '../domain/dateOnly';
import { projectPlannedExercises } from '../domain/dailyRecords';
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
import { getCycleId, getTrainingType, isRunningProgram } from '../domain/types';
import type {
  DailyExerciseRecord,
  DailyRecord,
  DateOnly,
  Program,
  RunningPlannedSession,
  RunningProgram,
  RunningSessionRecord,
  SyncStatus,
} from '../domain/types';
import type { CloudVersion, SprintLogDb, StoredProgram, SyncBaseline } from './schema';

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

export type ProgramApplyOptions = Readonly<{
  cycleId?: string;
  importSourceActuals?: boolean;
  allowPlanUpdate?: boolean;
  resolveActualConflict?: 'keep_existing' | 'overwrite';
  overwriteActualSessionIds?: readonly string[];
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

    // P1: Shared merge + full re-validation for running program updates (never mutates/truncates dates or drops sessions)
    const retainedSessionIds: string[] = [];
    let mergedProgram: Program = incomingProgram;

    if (isRunningProgram(incomingProgram) && previousEntry && isRunningProgram(previousEntry.program)) {
      const existingProgramRecords = await this.db.getAllFromIndex('dailyRecords', 'by-program', incomingProgram.programId);
      const existingRecordDates = existingProgramRecords.map((rec) => rec.date);
      const mergeResult = mergeAndValidateRunningProgram(previousEntry.program, incomingProgram, existingRecordDates);
      if (!mergeResult.success) {
        const detail = mergeResult.errors.map((e) => `${e.path}：${e.reason}`).join('；');
        throw new Error(`合併課表驗證失敗：${detail || '週期日期與既有課次或紀錄不相容'}`);
      }
      mergedProgram = mergeResult.merged;
      incomingProgram = mergeResult.normalizedIncoming;
      retainedSessionIds.push(...mergeResult.retainedSessions.map((session) => session.sessionId));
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

    // Pure idempotent re-import: neither plan nor any actual needs writing -> zero writes, zero snapshot, zero dirty mark!
    if (!planNeedsWrite && !actualsNeedWrite && previousEntry) {
      return {
        status: 'duplicate',
        program: previousEntry.program,
        importedActuals: 0,
        overwrittenActuals: 0,
        skippedActualConflicts,
        retainedSessionIds,
      };
    }

    // Create durable pre-import checkpoint snapshot BEFORE any plan or actual overwrite writes
    const checkpointId = crypto.randomUUID();
    const [allPrograms, allRecords, activeSetting, activeCycleSetting] = await Promise.all([
      this.db.getAll('programs'),
      this.db.getAll('dailyRecords'),
      this.db.get('settings', 'activeProgramId'),
      this.db.get('settings', 'activeCycleId'),
    ]);
    const checkpointPayload = {
      schemaVersion: 1,
      exportedAt: now.toISOString(),
      activeProgramId: activeSetting?.key === 'activeProgramId' ? activeSetting.value : null,
      ...(activeCycleSetting?.key === 'activeCycleId' ? { activeCycleId: activeCycleSetting.value } : {}),
      programs: allPrograms.map((entry) => entry.program),
      dailyRecords: allRecords,
    };
    const cpTx = this.db.transaction('backupSnapshots', 'readwrite');
    await cpTx.store.put({
      backupId: checkpointId,
      createdAt: now.toISOString(),
      json: JSON.stringify(checkpointPayload, null, 2),
    });
    await cpTx.done;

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

    const transaction = this.db.transaction(['programs', 'dailyRecords', 'settings'], 'readwrite');
    let importedActuals = 0;
    let overwrittenActuals = 0;
    try {
      const programStore = transaction.objectStore('programs');
      const recordStore = transaction.objectStore('dailyRecords');
      const settingsStore = transaction.objectStore('settings');

      if (planNeedsWrite) {
        const stored: StoredProgram = {
          programId: finalProgram.programId,
          program: finalProgram,
          programHash: programContentSignature(finalProgram),
          importedAt: previousEntry?.importedAt ?? now.toISOString(),
          metadataSyncStatus: 'dirty',
        };
        await programStore.put(stored);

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
    return (await this.db.get('programs', programId))?.program ?? null;
  }

  async listPrograms(): Promise<readonly StoredProgram[]> {
    return this.db.getAll('programs');
  }

  async listCycles(): Promise<readonly CycleSummary[]> {
    return groupProgramsByCycle(await this.listPrograms());
  }

  async listAllDailyRecords(): Promise<readonly DailyRecord[]> {
    return this.db.getAll('dailyRecords');
  }

  async getCloudVersion(userId: string, kind: CloudVersion['kind'], programId: string, date = ''): Promise<CloudVersion | undefined> {
    return this.db.get('cloudVersions', [userId, kind, programId, date]);
  }

  async confirmCloudProgram(userId: string, snapshot: Program, revision: number, fingerprint: string): Promise<boolean> {
    const transaction = this.db.transaction(['programs', 'cloudVersions'], 'readwrite');
    const store = transaction.objectStore('programs');
    const current = await store.get(snapshot.programId);
    const unchanged = current && JSON.stringify(current.program) === JSON.stringify(snapshot);
    if (current && unchanged) await store.put({ ...current, metadataSyncStatus: 'synced' });
    await transaction.objectStore('cloudVersions').put({ userId, kind: 'program', programId: snapshot.programId, date: '', revision, fingerprint });
    await transaction.done;
    return Boolean(unchanged);
  }

  async confirmCloudRecord(userId: string, snapshot: DailyRecord, revision: number, fingerprint: string): Promise<boolean> {
    const transaction = this.db.transaction(['dailyRecords', 'cloudVersions'], 'readwrite');
    const store = transaction.objectStore('dailyRecords');
    const current = await store.get([snapshot.programId, snapshot.date]);
    const unchanged = current?.localRevision === snapshot.localRevision && current.updatedAt === snapshot.updatedAt;
    if (current && unchanged) await store.put({ ...current, syncStatus: 'synced' });
    await transaction.objectStore('cloudVersions').put({ userId, kind: 'record', programId: snapshot.programId, date: snapshot.date, revision, fingerprint });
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
    const setting = await this.db.get('settings', 'activeProgramId');
    return setting?.key === 'activeProgramId' ? setting.value : null;
  }

  async setActiveProgramId(programId: string): Promise<void> {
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
    this.assertDate(date);
    return (await this.db.get('dailyRecords', [programId, date])) ?? null;
  }

  async listDailyRecords(programId: string, startDate: DateOnly, endDate: DateOnly): Promise<readonly DailyRecord[]> {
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
      const record: DailyRecord = {
        programId,
        date,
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

  private assertDate(date: DateOnly): void {
    if (!isValidDateOnly(date)) throw new RangeError(`無效日期：${date}`);
  }

  private assertInProgram(date: DateOnly, program: Program): void {
    if (!isDateWithinRange(date, program)) throw new RangeError('日期不在週期內');
  }
}
