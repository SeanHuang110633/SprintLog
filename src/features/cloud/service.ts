import type { TrainingRepository } from '../../db/repository';
import type { BackupPreview, BackupService } from '../backup/service';
import { CloudApi, CloudApiError } from './api';
import { programFingerprint, recordFingerprint } from './protocol';
import type { CloudSnapshot } from './protocol';

export type CloudSyncResult = Readonly<{
  userId: string;
  programs: number;
  records: number;
  conflicts: readonly string[];
  errors: readonly string[];
}>;
export type CloudRestorePreview = Readonly<{ snapshot: CloudSnapshot; backup: BackupPreview }>;
export type RestoreChoice = 'skip' | 'cloud' | 'local';

function recordKey(programId: string, date: string): string {
  return `record:${JSON.stringify([programId, date])}`;
}

export class CloudService {
  private busy = false;
  constructor(
    private readonly repository: TrainingRepository,
    private readonly backup: BackupService,
    private readonly api = new CloudApi(),
  ) {}

  async sync(): Promise<CloudSyncResult> {
    if (this.busy) throw new Error('同步已在進行中');
    if (!navigator.onLine) throw new Error('目前離線；本機資料仍已保存');
    this.busy = true;
    try {
      const snapshot = await this.api.snapshot();
      const localPrograms = await this.repository.listPrograms();
      const localRecords = await this.repository.listAllDailyRecords();
      const remotePrograms = new Map(snapshot.programs.map((item) => [item.data.programId, item]));
      const remoteRecords = new Map(snapshot.records.map((item) => [JSON.stringify([item.data.programId, item.data.date]), item]));
      const conflicts: string[] = [];
      const errors: string[] = [];
      let programs = 0;
      let records = 0;
      const blockedPrograms = new Set<string>();

      for (const item of localPrograms) {
        const program = item.program;
        const remote = remotePrograms.get(program.programId);
        const fingerprint = programFingerprint(program);
        const baseline = await this.repository.getCloudVersion(snapshot.userId, 'program', program.programId);
        try {
          if (remote && programFingerprint(remote.data) === fingerprint) {
            await this.repository.confirmCloudProgram(snapshot.userId, program, remote.revision, fingerprint);
            continue;
          }
          if (remote && baseline?.revision !== remote.revision || remote && !baseline || !remote && baseline) {
            conflicts.push(program.name);
            blockedPrograms.add(program.programId);
            continue;
          }
          const uploaded = await this.api.putProgram(program, baseline?.revision ?? null);
          await this.repository.confirmCloudProgram(snapshot.userId, program, uploaded.revision, fingerprint);
          programs++;
        } catch (reason) {
          if (reason instanceof CloudApiError && reason.status === 409) conflicts.push(program.name);
          else errors.push(`${program.name}：${reason instanceof Error ? reason.message : '同步失敗'}`);
          blockedPrograms.add(program.programId);
        }
      }

      for (const record of localRecords) {
        if (blockedPrograms.has(record.programId)) continue;
        const remote = remoteRecords.get(JSON.stringify([record.programId, record.date]));
        const fingerprint = recordFingerprint(record);
        const baseline = await this.repository.getCloudVersion(snapshot.userId, 'record', record.programId, record.date);
        try {
          if (remote && recordFingerprint(remote.data) === fingerprint) {
            await this.repository.confirmCloudRecord(snapshot.userId, record, remote.revision, fingerprint);
            continue;
          }
          if (remote && baseline?.revision !== remote.revision || remote && !baseline || !remote && baseline) {
            await this.repository.setSyncStatusIfRevision(record.programId, record.date, record.localRevision, 'conflict');
            conflicts.push(`${record.programId} · ${record.date}`);
            continue;
          }
          const uploaded = await this.api.putRecord(record, baseline?.revision ?? null);
          await this.repository.confirmCloudRecord(snapshot.userId, record, uploaded.revision, fingerprint);
          records++;
        } catch (reason) {
          if (reason instanceof CloudApiError && reason.status === 409) {
            await this.repository.setSyncStatusIfRevision(record.programId, record.date, record.localRevision, 'conflict');
            conflicts.push(`${record.programId} · ${record.date}`);
          } else {
            await this.repository.setSyncStatusIfRevision(record.programId, record.date, record.localRevision, 'error');
            errors.push(`${record.programId} · ${record.date}：${reason instanceof Error ? reason.message : '同步失敗'}`);
          }
        }
      }
      return { userId: snapshot.userId, programs, records, conflicts, errors };
    } finally { this.busy = false; }
  }

  async previewRestore(): Promise<CloudRestorePreview> {
    const snapshot = await this.api.snapshot();
    const text = JSON.stringify({
      schemaVersion: 1, exportedAt: new Date().toISOString(), activeProgramId: null,
      programs: snapshot.programs.map((item) => item.data),
      dailyRecords: snapshot.records.map((item) => item.data),
    });
    const preview = await this.backup.previewImport(text);
    if ('errors' in preview) throw new Error(`雲端資料驗證失敗：${preview.errors[0]?.path ?? '$'}`);
    return { snapshot, backup: preview };
  }

  async applyRestore(preview: CloudRestorePreview, choices: ReadonlyMap<string, RestoreChoice>): Promise<{ importedPrograms: number; importedRecords: number; checkpointId?: string }> {
    const current = await this.api.snapshot();
    if (current.userId !== preview.snapshot.userId || JSON.stringify(current.programs) !== JSON.stringify(preview.snapshot.programs)
      || JSON.stringify(current.records) !== JSON.stringify(preview.snapshot.records)) {
      throw new Error('雲端資料已改變，請重新預覽');
    }
    const selected: string[] = [];
    for (const item of preview.backup.items) {
      const choice = choices.get(item.key) ?? 'skip';
      if (item.contentConflict && choice !== 'skip') throw new Error('原定課表內容不同，請使用新 ID 匯入');
      if (choice === 'cloud' && item.status !== 'identical') selected.push(item.key);
    }
    let result: { importedPrograms: number; importedRecords: number; checkpointId?: string } = { importedPrograms: 0, importedRecords: 0 };
    if (selected.length) result = await this.backup.applyImport(preview.backup, selected);

    for (const item of preview.snapshot.programs) {
      const key = `program:${item.data.programId}`;
      const choice = choices.get(key);
      if (choice === 'cloud' || preview.backup.items.find((entry) => entry.key === key)?.status === 'identical') {
        await this.repository.confirmCloudProgram(current.userId, item.data, item.revision, programFingerprint(item.data));
      } else if (choice === 'local') {
        await this.repository.setCloudVersion(current.userId, 'program', item.data.programId, '', item.revision, programFingerprint(item.data));
        await this.repository.markProgramDirty(item.data.programId);
      }
    }
    for (const item of preview.snapshot.records) {
      const key = recordKey(item.data.programId, item.data.date);
      const choice = choices.get(key);
      if (choice === 'cloud' || preview.backup.items.find((entry) => entry.key === key)?.status === 'identical') {
        await this.repository.confirmCloudRecord(current.userId, item.data, item.revision, recordFingerprint(item.data));
      } else if (choice === 'local') {
        await this.repository.setCloudVersion(current.userId, 'record', item.data.programId, item.data.date, item.revision, recordFingerprint(item.data));
        await this.repository.markRecordDirty(item.data.programId, item.data.date);
      }
    }
    return result;
  }
}
