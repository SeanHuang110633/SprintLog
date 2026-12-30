import type { TrainingRepository } from '../../db/repository';
import { isStrengthProgram } from '../../domain/types';
import type { BackupPreview, BackupService } from '../backup/service';
import { CloudApi, CloudApiError } from './api';
import { exerciseFingerprint, mappingFingerprint, programFingerprint, recordFingerprint } from './protocol';
import type { CloudSnapshot } from './protocol';

export type CloudSyncResult = Readonly<{
  userId: string;
  exercises: number;
  mappings: number;
  programs: number;
  records: number;
  conflicts: readonly string[];
  errors: readonly string[];
}>;

export type CloudPendingSummary = Readonly<{
  exercises: number;
  mappings: number;
  programs: number;
  records: number;
  total: number;
}>;

export type CloudUnboundSummary = Readonly<{
  exercises: number;
  mappings: number;
  programs: number;
  records: number;
  hasAny: boolean;
}>;

export type CloudConnectResult = Readonly<{
  userId: string;
  localOwnerUserId: string | null;
  activeUserId: string;
  status: 'ready' | 'needs_bind' | 'account_mismatch';
  accountSwitched: boolean;
  unboundSummary?: CloudUnboundSummary;
}>;

export type CloudRestorePreview = Readonly<{ snapshot: CloudSnapshot; backup: BackupPreview }>;
export type RestoreChoice = 'skip' | 'cloud' | 'local';

function recordKey(programId: string, date: string): string {
  return `record:${JSON.stringify([programId, date])}`;
}

function formatUnboundCounts(summary: CloudUnboundSummary): string {
  const parts: string[] = [];
  if (summary.programs > 0) parts.push(`${summary.programs} 個課表`);
  if (summary.records > 0) parts.push(`${summary.records} 筆每日紀錄`);
  if (summary.exercises > 0) parts.push(`${summary.exercises} 個自訂動作`);
  if (summary.mappings > 0) parts.push(`${summary.mappings} 筆動作對應`);
  return parts.join('、') || '本機資料';
}

export class CloudService {
  private busy = false;
  constructor(
    private readonly repository: TrainingRepository,
    private readonly backup: BackupService,
    private readonly api = new CloudApi(),
  ) {}

  /**
   * Verify Cloudflare Access identity and synchronize local user context without ever
   * silently attributing unbound DEFAULT_LOCAL_USER_ID data or mixing different accounts.
   */
  async connect(): Promise<CloudConnectResult> {
    const snapshot = await this.api.snapshot();
    const userId = snapshot.userId.trim().toLowerCase();
    const [prevActive, owner, unbound] = await Promise.all([
      this.repository.getActiveUserId(),
      this.repository.getLocalOwnerUserId(),
      this.repository.getUnboundLocalDataSummary(),
    ]);

    // Case 1: Local workspace already belongs to this user -> switch active context back if needed
    if (owner === userId) {
      const switched = prevActive !== userId;
      if (switched) {
        await this.repository.switchActiveUserContext(userId);
      }
      return {
        userId,
        localOwnerUserId: userId,
        activeUserId: userId,
        status: 'ready',
        accountSwitched: switched,
      };
    }

    // Case 2: Fresh empty browser with zero unbound local data -> safe automatic first bind
    if (owner === null && !unbound.hasAny) {
      await this.repository.bindLocalWorkspaceToUser(userId, { migrateDefaultLocalData: false });
      return {
        userId,
        localOwnerUserId: userId,
        activeUserId: userId,
        status: 'ready',
        accountSwitched: prevActive !== userId,
      };
    }

    // Case 3: Unbound local/offline data exists -> require explicit user confirmation before claiming!
    if (owner === null && unbound.hasAny) {
      return {
        userId,
        localOwnerUserId: null,
        activeUserId: prevActive,
        status: 'needs_bind',
        accountSwitched: false,
        unboundSummary: unbound,
      };
    }

    // Case 4: Account mismatch (owner is a different user!) -> isolate exercise library immediately & block workspace sync!
    const switched = prevActive !== userId;
    if (switched) {
      await this.repository.switchActiveUserContext(userId);
    }
    return {
      userId,
      localOwnerUserId: owner,
      activeUserId: userId,
      status: 'account_mismatch',
      accountSwitched: switched,
    };
  }

  /** User explicitly confirms binding unbound local data to the currently verified cloud user. */
  async confirmBindLocalWorkspace(
    expectedUserId: string,
    options: Readonly<{ migrateDefaultLocalData: boolean }> = { migrateDefaultLocalData: true },
  ): Promise<CloudConnectResult> {
    const snapshot = await this.api.snapshot();
    const verifiedUser = snapshot.userId.trim().toLowerCase();
    if (verifiedUser !== expectedUserId.trim().toLowerCase()) {
      throw new Error(`雲端登入帳戶已變更為 ${verifiedUser}，請重新檢查連線後再確認綁定`);
    }
    await this.repository.bindLocalWorkspaceToUser(verifiedUser, options);
    return {
      userId: verifiedUser,
      localOwnerUserId: verifiedUser,
      activeUserId: verifiedUser,
      status: 'ready',
      accountSwitched: true,
    };
  }

  /** Switch active exercise library context to verified cloud user without claiming unbound local data. */
  async switchExerciseContextWithoutBinding(expectedUserId: string): Promise<void> {
    const snapshot = await this.api.snapshot();
    const verifiedUser = snapshot.userId.trim().toLowerCase();
    if (verifiedUser !== expectedUserId.trim().toLowerCase()) {
      throw new Error(`雲端登入帳戶已變更為 ${verifiedUser}，請重新檢查連線`);
    }
    await this.repository.switchActiveUserContext(verifiedUser);
  }

  /**
   * Single shared pending-sync counter used by UI and aligned 1:1 with sync() rules.
   * Only counts programs/records when localOwnerUserId matches `userId`; always scopes exercises/mappings by `userId`.
   */
  async getPendingSyncSummary(userId: string): Promise<CloudPendingSummary> {
    const uid = userId.trim().toLowerCase();
    const [owner, localExercises, localMappings] = await Promise.all([
      this.repository.getLocalOwnerUserId(),
      this.repository.listUserExercises(uid),
      this.repository.listExerciseMappings(uid),
    ]);

    const exFlags = await Promise.all(
      localExercises.map(async (stored) => (
        (await this.repository.getCloudVersion(uid, 'exercise', stored.definition.exerciseKey))?.fingerprint
        !== exerciseFingerprint(stored.definition)
      )),
    );
    const mapFlags = await Promise.all(
      localMappings.map(async (stored) => (
        (await this.repository.getCloudVersion(uid, 'mapping', stored.mapping.sourceKey))?.fingerprint
        !== mappingFingerprint(stored.mapping)
      )),
    );

    let programs = 0;
    let records = 0;
    if (owner === uid) {
      const [localPrograms, localRecords] = await Promise.all([
        this.repository.listPrograms(),
        this.repository.listAllDailyRecords(),
      ]);
      const progFlags = await Promise.all(
        localPrograms.map(async (item) => (
          (await this.repository.getCloudVersion(uid, 'program', item.programId))?.fingerprint
          !== programFingerprint(item.program)
        )),
      );
      const recFlags = await Promise.all(
        localRecords.map(async (item) => (
          (await this.repository.getCloudVersion(uid, 'record', item.programId, item.date))?.fingerprint
          !== recordFingerprint(item)
        )),
      );
      programs = progFlags.filter(Boolean).length;
      records = recFlags.filter(Boolean).length;
    }

    const exercises = exFlags.filter(Boolean).length;
    const mappings = mapFlags.filter(Boolean).length;
    return {
      exercises,
      mappings,
      programs,
      records,
      total: exercises + mappings + programs + records,
    };
  }

  private async assertSessionMatches(syncUserId: string): Promise<void> {
    const [active, owner] = await Promise.all([
      this.repository.getActiveUserId(),
      this.repository.getLocalOwnerUserId(),
    ]);
    if (active !== syncUserId || owner !== syncUserId) {
      throw new Error('同步途中偵測到帳戶切換，已立即中止寫入並保留未同步狀態');
    }
  }

  async sync(): Promise<CloudSyncResult> {
    if (this.busy) throw new Error('同步已在進行中');
    if (!navigator.onLine) throw new Error('目前離線；本機資料仍已保存');
    this.busy = true;
    try {
      const snapshot = await this.api.snapshot();
      const syncUserId = snapshot.userId.trim().toLowerCase();
      const [owner, unbound] = await Promise.all([
        this.repository.getLocalOwnerUserId(),
        this.repository.getUnboundLocalDataSummary(),
      ]);

      if (owner === null) {
        if (unbound.hasAny) {
          throw new Error(
            `本機尚有未綁定帳戶的資料（${formatUnboundCounts(unbound)}），請先於雲端同步面板確認綁定至 ${syncUserId} 後再同步。`,
          );
        }
        await this.repository.bindLocalWorkspaceToUser(syncUserId, { migrateDefaultLocalData: false });
      } else if (owner !== syncUserId) {
        await this.repository.switchActiveUserContext(syncUserId);
        throw new Error(
          `目前登入帳戶（${syncUserId}）與本機訓練資料擁有者（${owner}）不一致，已阻止同步以避免跨帳戶寫入。`,
        );
      } else {
        const currentActive = await this.repository.getActiveUserId();
        if (currentActive !== syncUserId) {
          await this.repository.switchActiveUserContext(syncUserId);
        }
      }

      const localExercises = await this.repository.listUserExercises(syncUserId);
      const localMappings = await this.repository.listExerciseMappings(syncUserId);
      const localPrograms = await this.repository.listPrograms();
      const localRecords = await this.repository.listAllDailyRecords();

      const remoteExercises = new Map((snapshot.exercises ?? []).map((item) => [item.data.exerciseKey, item]));
      const remoteMappings = new Map((snapshot.mappings ?? []).map((item) => [item.data.sourceKey, item]));
      const remotePrograms = new Map(snapshot.programs.map((item) => [item.data.programId, item]));
      const remoteRecords = new Map(snapshot.records.map((item) => [JSON.stringify([item.data.programId, item.data.date]), item]));

      const conflicts: string[] = [];
      const errors: string[] = [];
      let exercises = 0;
      let mappings = 0;
      let programs = 0;
      let records = 0;
      const failedExerciseKeys = new Set<string>();
      const blockedPrograms = new Set<string>();

      // Strict sync order: 1. User Exercise Library definitions
      for (const stored of localExercises) {
        await this.assertSessionMatches(syncUserId);
        const def = stored.definition;
        const remote = remoteExercises.get(def.exerciseKey);
        const fingerprint = exerciseFingerprint(def);
        const baseline = await this.repository.getCloudVersion(syncUserId, 'exercise', def.exerciseKey);
        try {
          if (remote && exerciseFingerprint(remote.data) === fingerprint) {
            await this.repository.confirmCloudExercise(syncUserId, def, remote.revision, fingerprint, syncUserId);
            continue;
          }
          if ((remote && baseline?.revision !== remote.revision) || (remote && !baseline) || (!remote && baseline)) {
            conflicts.push(`自訂動作：${def.name}`);
            failedExerciseKeys.add(def.exerciseKey);
            continue;
          }
          const uploaded = await this.api.putExercise(def, baseline?.revision ?? null, syncUserId);
          if (uploaded.userId && uploaded.userId.toLowerCase() !== syncUserId) {
            throw new Error('同步途中偵測到雲端帳戶切換，已中止標記同步');
          }
          await this.assertSessionMatches(syncUserId);
          await this.repository.confirmCloudExercise(syncUserId, def, uploaded.revision, fingerprint, syncUserId);
          exercises++;
        } catch (reason) {
          failedExerciseKeys.add(def.exerciseKey);
          if (reason instanceof CloudApiError && reason.status === 409) conflicts.push(`自訂動作：${def.name}`);
          else errors.push(`自訂動作：${def.name}（${reason instanceof Error ? reason.message : '同步失敗'}）`);
        }
      }

      // 2. Exercise Key Mappings (skip any mapping pointing to a failed exerciseKey)
      for (const stored of localMappings) {
        await this.assertSessionMatches(syncUserId);
        const mapping = stored.mapping;
        if (failedExerciseKeys.has(mapping.targetExerciseKey)) {
          errors.push(`動作對應：${mapping.sourceKey}（相依的自訂動作 ${mapping.targetExerciseKey} 尚未同步成功，已略過）`);
          continue;
        }
        const remote = remoteMappings.get(mapping.sourceKey);
        const fingerprint = mappingFingerprint(mapping);
        const baseline = await this.repository.getCloudVersion(syncUserId, 'mapping', mapping.sourceKey);
        try {
          if (remote && mappingFingerprint(remote.data) === fingerprint) {
            await this.repository.confirmCloudMapping(syncUserId, mapping, remote.revision, fingerprint, syncUserId);
            continue;
          }
          if ((remote && baseline?.revision !== remote.revision) || (remote && !baseline) || (!remote && baseline)) {
            conflicts.push(`動作對應：${mapping.sourceKey}`);
            continue;
          }
          const uploaded = await this.api.putMapping(mapping, baseline?.revision ?? null, syncUserId);
          if (uploaded.userId && uploaded.userId.toLowerCase() !== syncUserId) {
            throw new Error('同步途中偵測到雲端帳戶切換，已中止標記同步');
          }
          await this.assertSessionMatches(syncUserId);
          await this.repository.confirmCloudMapping(syncUserId, mapping, uploaded.revision, fingerprint, syncUserId);
          mappings++;
        } catch (reason) {
          if (reason instanceof CloudApiError && reason.status === 409) conflicts.push(`動作對應：${mapping.sourceKey}`);
          else errors.push(`動作對應：${mapping.sourceKey}（${reason instanceof Error ? reason.message : '同步失敗'}）`);
        }
      }

      // 3. Programs (skip any strength program referencing a failed custom exerciseKey)
      for (const item of localPrograms) {
        await this.assertSessionMatches(syncUserId);
        const program = item.program;
        if (
          failedExerciseKeys.size > 0
          && isStrengthProgram(program)
          && program.sessions.some((s) => s.exercises.some((ex) => failedExerciseKeys.has(ex.exerciseKey)))
        ) {
          blockedPrograms.add(program.programId);
          errors.push(`課表：${program.name}（相依的自訂動作尚未同步成功，已略過）`);
          continue;
        }
        const remote = remotePrograms.get(program.programId);
        const fingerprint = programFingerprint(program);
        const baseline = await this.repository.getCloudVersion(syncUserId, 'program', program.programId);
        try {
          if (remote && programFingerprint(remote.data) === fingerprint) {
            await this.repository.confirmCloudProgram(syncUserId, program, remote.revision, fingerprint);
            continue;
          }
          if ((remote && baseline?.revision !== remote.revision) || (remote && !baseline) || (!remote && baseline)) {
            conflicts.push(`課表：${program.name}`);
            blockedPrograms.add(program.programId);
            continue;
          }
          const uploaded = await this.api.putProgram(program, baseline?.revision ?? null, syncUserId);
          if (uploaded.userId && uploaded.userId.toLowerCase() !== syncUserId) {
            throw new Error('同步途中偵測到雲端帳戶切換，已中止標記同步');
          }
          await this.assertSessionMatches(syncUserId);
          await this.repository.confirmCloudProgram(syncUserId, program, uploaded.revision, fingerprint);
          programs++;
        } catch (reason) {
          if (reason instanceof CloudApiError && reason.status === 409) conflicts.push(`課表：${program.name}`);
          else errors.push(`課表：${program.name}（${reason instanceof Error ? reason.message : '同步失敗'}）`);
          blockedPrograms.add(program.programId);
        }
      }

      // 4. Daily Records (skip blocked programs OR records referencing failed custom exerciseKeys)
      for (const record of localRecords) {
        await this.assertSessionMatches(syncUserId);
        if (blockedPrograms.has(record.programId)) continue;
        if (
          failedExerciseKeys.size > 0
          && record.recordType !== 'running'
          && record.exercises.some((ex) => (
            failedExerciseKeys.has(ex.exerciseKey)
            || (ex.plannedSnapshot !== undefined && failedExerciseKeys.has(ex.plannedSnapshot.exerciseKey))
          ))
        ) {
          errors.push(`每日紀錄：${record.programId} · ${record.date}（相依的自訂動作尚未同步成功，已略過）`);
          continue;
        }
        const remote = remoteRecords.get(JSON.stringify([record.programId, record.date]));
        const fingerprint = recordFingerprint(record);
        const baseline = await this.repository.getCloudVersion(syncUserId, 'record', record.programId, record.date);
        try {
          if (remote && recordFingerprint(remote.data) === fingerprint) {
            await this.repository.confirmCloudRecord(syncUserId, record, remote.revision, fingerprint);
            continue;
          }
          if ((remote && baseline?.revision !== remote.revision) || (remote && !baseline) || (!remote && baseline)) {
            await this.repository.setSyncStatusIfRevision(record.programId, record.date, record.localRevision, 'conflict');
            conflicts.push(`每日紀錄：${record.programId} · ${record.date}`);
            continue;
          }
          const uploaded = await this.api.putRecord(record, baseline?.revision ?? null, syncUserId);
          if (uploaded.userId && uploaded.userId.toLowerCase() !== syncUserId) {
            throw new Error('同步途中偵測到雲端帳戶切換，已中止標記同步');
          }
          await this.assertSessionMatches(syncUserId);
          await this.repository.confirmCloudRecord(syncUserId, record, uploaded.revision, fingerprint);
          records++;
        } catch (reason) {
          if (reason instanceof CloudApiError && reason.status === 409) {
            await this.repository.setSyncStatusIfRevision(record.programId, record.date, record.localRevision, 'conflict');
            conflicts.push(`每日紀錄：${record.programId} · ${record.date}`);
          } else {
            await this.repository.setSyncStatusIfRevision(record.programId, record.date, record.localRevision, 'error');
            errors.push(`每日紀錄：${record.programId} · ${record.date}（${reason instanceof Error ? reason.message : '同步失敗'}）`);
          }
        }
      }
      return { userId: syncUserId, exercises, mappings, programs, records, conflicts, errors };
    } finally { this.busy = false; }
  }

  async previewRestore(): Promise<CloudRestorePreview> {
    const snapshot = await this.api.snapshot();
    const userId = snapshot.userId.trim().toLowerCase();
    const [owner, unbound] = await Promise.all([
      this.repository.getLocalOwnerUserId(),
      this.repository.getUnboundLocalDataSummary(),
    ]);
    if (owner !== null && owner !== userId) {
      await this.repository.switchActiveUserContext(userId);
      throw new Error(`目前登入帳戶（${userId}）與本機訓練資料擁有者（${owner}）不一致，已阻止還原覆蓋。`);
    }
    if (owner === null && unbound.hasAny) {
      throw new Error(`本機尚有未綁定帳戶的資料（${formatUnboundCounts(unbound)}），請先確認綁定帳戶後再預覽雲端還原。`);
    }
    if (owner === null && !unbound.hasAny) {
      await this.repository.bindLocalWorkspaceToUser(userId, { migrateDefaultLocalData: false });
    } else {
      await this.repository.switchActiveUserContext(userId);
    }

    const exercises = (snapshot.exercises ?? []).map((item) => item.data);
    const exerciseMappings = (snapshot.mappings ?? []).map((item) => item.data);
    const text = JSON.stringify({
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      activeProgramId: null,
      programs: snapshot.programs.map((item) => item.data),
      dailyRecords: snapshot.records.map((item) => item.data),
      ...(exercises.length > 0 ? { exercises } : {}),
      ...(exerciseMappings.length > 0 ? { exerciseMappings } : {}),
    });
    const preview = await this.backup.previewImport(text, userId);
    if ('errors' in preview) throw new Error(`雲端資料驗證失敗：${preview.errors[0]?.path ?? '$'}`);
    return { snapshot: { ...snapshot, userId }, backup: preview };
  }

  async applyRestore(preview: CloudRestorePreview, choices: ReadonlyMap<string, RestoreChoice>): Promise<{
    importedPrograms: number;
    importedRecords: number;
    importedExercises: number;
    importedMappings: number;
    checkpointId?: string;
  }> {
    const current = await this.api.snapshot();
    const userId = current.userId.trim().toLowerCase();
    const owner = await this.repository.getLocalOwnerUserId();
    if (owner !== null && owner !== userId) {
      throw new Error(`目前登入帳戶（${userId}）與本機訓練資料擁有者（${owner}）不一致，已阻止還原覆蓋。`);
    }
    if (
      userId !== preview.snapshot.userId.trim().toLowerCase()
      || JSON.stringify(current.programs) !== JSON.stringify(preview.snapshot.programs)
      || JSON.stringify(current.records) !== JSON.stringify(preview.snapshot.records)
      || JSON.stringify(current.exercises ?? []) !== JSON.stringify(preview.snapshot.exercises ?? [])
      || JSON.stringify(current.mappings ?? []) !== JSON.stringify(preview.snapshot.mappings ?? [])
    ) {
      throw new Error('雲端資料已改變，請重新預覽');
    }
    const selected: string[] = [];
    for (const item of preview.backup.items) {
      const choice = choices.get(item.key) ?? 'skip';
      if (item.contentConflict && choice !== 'skip') throw new Error('原定課表內容不同，請使用新 ID 匯入');
      if (choice === 'cloud' && item.status !== 'identical') selected.push(item.key);
    }
    let result: {
      importedPrograms: number;
      importedRecords: number;
      importedExercises: number;
      importedMappings: number;
      checkpointId?: string;
    } = { importedPrograms: 0, importedRecords: 0, importedExercises: 0, importedMappings: 0 };
    if (selected.length) result = await this.backup.applyImport(preview.backup, selected, userId);

    for (const item of preview.snapshot.exercises ?? []) {
      const key = `exercise:${item.data.exerciseKey}`;
      const choice = choices.get(key);
      if (choice === 'cloud' || preview.backup.items.find((entry) => entry.key === key)?.status === 'identical') {
        await this.repository.confirmCloudExercise(userId, item.data, item.revision, exerciseFingerprint(item.data), userId);
      } else if (choice === 'local') {
        await this.repository.setCloudVersion(userId, 'exercise', item.data.exerciseKey, '', item.revision, exerciseFingerprint(item.data));
        await this.repository.markExerciseDirty(item.data.exerciseKey, userId);
      }
    }
    for (const item of preview.snapshot.mappings ?? []) {
      const key = `mapping:${item.data.sourceKey}`;
      const choice = choices.get(key);
      if (choice === 'cloud' || preview.backup.items.find((entry) => entry.key === key)?.status === 'identical') {
        await this.repository.confirmCloudMapping(userId, item.data, item.revision, mappingFingerprint(item.data), userId);
      } else if (choice === 'local') {
        await this.repository.setCloudVersion(userId, 'mapping', item.data.sourceKey, '', item.revision, mappingFingerprint(item.data));
        await this.repository.markMappingDirty(item.data.sourceKey, userId);
      }
    }
    for (const item of preview.snapshot.programs) {
      const key = `program:${item.data.programId}`;
      const choice = choices.get(key);
      if (choice === 'cloud' || preview.backup.items.find((entry) => entry.key === key)?.status === 'identical') {
        await this.repository.confirmCloudProgram(userId, item.data, item.revision, programFingerprint(item.data));
      } else if (choice === 'local') {
        await this.repository.setCloudVersion(userId, 'program', item.data.programId, '', item.revision, programFingerprint(item.data));
        await this.repository.markProgramDirty(item.data.programId);
      }
    }
    for (const item of preview.snapshot.records) {
      const key = recordKey(item.data.programId, item.data.date);
      const choice = choices.get(key);
      if (choice === 'cloud' || preview.backup.items.find((entry) => entry.key === key)?.status === 'identical') {
        await this.repository.confirmCloudRecord(userId, item.data, item.revision, recordFingerprint(item.data));
      } else if (choice === 'local') {
        await this.repository.setCloudVersion(userId, 'record', item.data.programId, item.data.date, item.revision, recordFingerprint(item.data));
        await this.repository.markRecordDirty(item.data.programId, item.data.date);
      }
    }
    return result;
  }
}
