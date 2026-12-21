import type { TrainingRepository } from '../../db/repository';
import type { DailyRecord } from '../../domain/types';
import { parseBackupJson } from '../backup/format';
import type { BackupPreview } from '../backup/service';
import { BackupService } from '../backup/service';
import { programRaw, SheetsClient } from './sheets';

export type RestoreChoice = 'cloud' | 'local' | 'skip';
export type RestorePreview = Readonly<{
  backup: BackupPreview;
  programRaw: ReadonlyMap<string, string>;
  recordRaw: ReadonlyMap<string, string>;
}>;

type ClientFactory = (spreadsheetId: string, token: string) => SheetsClient;
const recordKey = (programId: string, date: string) => `record:${JSON.stringify([programId, date])}`;

export class RestoreService {
  constructor(
    private readonly repository: TrainingRepository,
    private readonly backup: BackupService,
    private readonly createClient: ClientFactory = (id, token) => new SheetsClient(id, token),
  ) {}

  async preview(spreadsheetId: string, token: string): Promise<RestorePreview> {
    const client = this.createClient(spreadsheetId, token);
    const sheets = await client.sheets();
    if (!sheets.some((sheet) => sheet.title === '_APP_META')) throw new Error('此試算表沒有 _APP_META，無法完整還原');
    const entries = await client.meta();
    const programRawMap = new Map<string, string>();
    const recordRawMap = new Map<string, string>();
    const records: DailyRecord[] = [];
    for (const entry of entries) {
      const sheet = sheets.find((item) => item.sheetId === entry.sheetId);
      if (!sheet) throw new Error(`週期 ${entry.programId} 的工作表遺失`);
      programRawMap.set(entry.programId, programRaw(entry.program));
      for (const row of await client.rows(sheet.title)) {
        if (!row.raw) throw new Error(`雲端 ${entry.programId} · ${row.date} 缺少原始紀錄`);
        let parsed: DailyRecord;
        try { parsed = JSON.parse(row.raw) as DailyRecord; }
        catch { throw new Error(`雲端 ${entry.programId} · ${row.date} 原始紀錄損壞`); }
        if (parsed.programId !== entry.programId || parsed.date !== row.date) throw new Error(`雲端 ${entry.programId} · ${row.date} 日期或週期不符`);
        records.push(parsed);
        recordRawMap.set(recordKey(entry.programId, row.date), row.raw);
      }
    }
    const payload = {
      schemaVersion: 1, exportedAt: new Date().toISOString(), activeProgramId: null,
      programs: entries.map((entry) => entry.program), dailyRecords: records,
    };
    const validated = parseBackupJson(JSON.stringify(payload));
    if (!validated.success) throw new Error(`雲端還原資料驗證失敗：${validated.errors[0]?.path ?? '$'} ${validated.errors[0]?.reason ?? ''}`);
    const backup = await this.backup.previewImport(JSON.stringify(payload));
    if ('errors' in backup) throw new Error(`雲端還原預覽失敗：${backup.errors[0]?.reason ?? ''}`);
    return { backup, programRaw: programRawMap, recordRaw: recordRawMap };
  }

  async apply(spreadsheetId: string, token: string, preview: RestorePreview, choices: ReadonlyMap<string, RestoreChoice>): Promise<{ importedPrograms: number; importedRecords: number; checkpointId: string | null }> {
    if (preview.backup.items.some((item) => item.kind === 'program' && item.contentConflict && choices.get(item.key) !== 'skip')) {
      throw new Error('週期原定課表結構不同，請用新的週期 ID 匯入；不能覆蓋同一 ID 的課表');
    }
    const selected = preview.backup.items.filter((item) => choices.get(item.key) === 'cloud' && item.status !== 'identical').map((item) => item.key);
    const resolved = preview.backup.items.filter((item) => choices.get(item.key) === 'cloud' || choices.get(item.key) === 'local');
    if (resolved.length === 0) throw new Error('請先選擇要還原或保留的項目');
    // A preview cannot authorize overwriting newer cloud changes. Read again immediately before applying.
    const fresh = await this.preview(spreadsheetId, token);
    for (const item of resolved) {
      const before = item.kind === 'program' ? preview.programRaw.get(item.programId) : preview.recordRaw.get(item.key);
      const now = item.kind === 'program' ? fresh.programRaw.get(item.programId) : fresh.recordRaw.get(item.key);
      if (before !== now) throw new Error(`雲端 ${item.label} 已變更，請重新預覽`);
    }
    const applied = selected.length ? await this.backup.applyImport(preview.backup, selected)
      : { checkpointId: null, importedPrograms: 0, importedRecords: 0 };
    for (const item of resolved) {
      const raw = item.kind === 'program' ? preview.programRaw.get(item.programId) : preview.recordRaw.get(item.key);
      if (!raw) continue;
      if (item.kind === 'program') {
        if (choices.get(item.key) === 'cloud') {
          const program = await this.repository.getProgram(item.programId);
          if (program) await this.repository.confirmProgramUpload(spreadsheetId, program, raw);
        } else {
          await this.repository.putSyncBaseline(spreadsheetId, item.programId, '__program__', raw);
          await this.repository.markProgramDirty(item.programId);
        }
      } else {
        const date = JSON.parse(item.key.slice('record:'.length))[1] as string;
        if (choices.get(item.key) === 'cloud') {
          const record = await this.repository.getDailyRecord(item.programId, date);
          if (record) await this.repository.confirmRecordUpload(spreadsheetId, record, raw);
        } else {
          await this.repository.putSyncBaseline(spreadsheetId, item.programId, date, raw);
          await this.repository.markRecordDirty(item.programId, date);
        }
      }
    }
    return applied;
  }
}
