import type { TrainingRepository } from '../../db/repository';
import type { DailyRecord, Program } from '../../domain/types';
import { GoogleApiError } from './googleApi';
import { columnHeaders, columnName, programRaw, projectRow, recordRaw, SheetsClient, validateSheetTitle } from './sheets';
import type { CloudRow, SheetInfo } from './sheets';

export type SyncResult = Readonly<{ programs: number; records: number; conflicts: readonly string[]; errors: readonly string[] }>;
type ClientFactory = (spreadsheetId: string, token: string) => SheetsClient;

function shouldRetry(error: unknown): boolean {
  return error instanceof GoogleApiError && (error.kind === 'rate-limited' || error.kind === 'server' || error.kind === 'network');
}

async function retry<T>(operation: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await operation(); }
    catch (error) {
      last = error;
      if (!shouldRetry(error) || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
    }
  }
  throw last;
}

function requiredKeys(program: Program, records: readonly DailyRecord[]): string[] {
  const keys = new Set(program.sessions.flatMap((session) => session.exercises.map((exercise) => exercise.exerciseKey)));
  for (const record of records) for (const exercise of record.exercises) keys.add(exercise.exerciseKey);
  return [...keys];
}

export class SyncService {
  private busy = false;
  constructor(private readonly repository: TrainingRepository, private readonly createClient: ClientFactory = (id, token) => new SheetsClient(id, token)) {}

  async sync(spreadsheetId: string, token: string): Promise<SyncResult> {
    if (this.busy) throw new Error('同步已在進行中');
    if (!navigator.onLine) throw new Error('目前離線；本機資料仍已保存，連線後可重試');
    this.busy = true;
    try { return await this.perform(spreadsheetId, token); }
    finally { this.busy = false; }
  }

  private async perform(spreadsheetId: string, token: string): Promise<SyncResult> {
    const client = this.createClient(spreadsheetId, token);
    const programs = await this.repository.listPrograms();
    const records = await this.repository.listAllDailyRecords();
    let sheets = await retry(() => client.sheets());
    await retry(() => client.ensureMeta());
    sheets = await retry(() => client.sheets());
    const meta = await retry(() => client.meta());
    const errors: string[] = [];
    const conflicts: string[] = [];
    let programCount = 0;
    let recordCount = 0;

    for (const stored of programs) {
      const program = stored.program;
      const programRecords = records.filter((record) => record.programId === program.programId);
      try {
        let entry = meta.find((item) => item.programId === program.programId);
        let sheet: SheetInfo;
        if (entry) {
          const found = sheets.find((item) => item.sheetId === entry!.sheetId);
          if (!found) throw new Error(`週期「${program.name}」的雲端工作表已消失`);
          sheet = found;
        } else {
          validateSheetTitle(program.name, sheets);
          sheet = await client.createProgramSheet(program.name, sheets);
          sheets = [...sheets, sheet];
          entry = { programId: program.programId, sheetId: sheet.sheetId, program, keys: [], row: Math.max(1, ...meta.map((item) => item.row)) + 1, updatedAt: '' };
          meta.push(entry);
        }

        const desiredProgramRaw = programRaw(program);
        const remoteProgramRaw = entry.updatedAt ? programRaw(entry.program) : '';
        const baseline = await this.repository.getSyncBaseline(spreadsheetId, program.programId, '__program__');
        if (remoteProgramRaw && remoteProgramRaw !== desiredProgramRaw && remoteProgramRaw !== baseline?.raw) {
          conflicts.push(`${program.name}：雲端週期內容不同`);
          continue;
        }
        if (sheet.title !== program.name) {
          await retry(() => client.renameSheet(sheet.sheetId, program.name, sheets));
          sheets = sheets.map((item) => item.sheetId === sheet.sheetId ? { ...item, title: program.name } : item);
          sheet = { ...sheet, title: program.name };
        }
        const keys = [...entry.keys];
        for (const key of requiredKeys(program, programRecords)) if (!keys.includes(key)) keys.push(key);
        if (keys.length !== entry.keys.length || remoteProgramRaw !== desiredProgramRaw) {
          await retry(() => client.ensureGrid(sheets.find((item) => item.title === '_APP_META')!.sheetId, entry!.row, 5));
          await retry(() => client.putMeta({ ...entry!, program, keys, updatedAt: new Date().toISOString() }));
          entry = { ...entry, program, keys, updatedAt: new Date().toISOString() };
          meta[meta.findIndex((item) => item.programId === program.programId)] = entry;
          programCount++;
        }
        await retry(() => client.ensureGrid(sheet.sheetId, 1, columnHeaders(keys).length));
        await retry(() => client.ensureHeaders(sheet.title, keys));
        await this.repository.confirmProgramUpload(spreadsheetId, program, desiredProgramRaw);

        for (const record of programRecords) {
          try {
            const result = await this.syncRecord(client, spreadsheetId, sheet.title, keys, record);
            if (result === 'written') recordCount++;
            if (result === 'conflict') conflicts.push(`${program.name} · ${record.date}`);
          } catch (error) {
            await this.repository.setSyncStatusIfRevision(record.programId, record.date, record.localRevision, 'error');
            errors.push(`${program.name} · ${record.date}：${error instanceof Error ? error.message : '同步失敗'}`);
          }
        }
      } catch (error) {
        errors.push(`${program.name}：${error instanceof Error ? error.message : '同步失敗'}`);
      }
    }
    return { programs: programCount, records: recordCount, conflicts, errors };
  }

  private async syncRecord(client: SheetsClient, spreadsheetId: string, title: string, keys: readonly string[], record: DailyRecord): Promise<'written' | 'unchanged' | 'conflict'> {
    const raw = recordRaw(record);
    const baseline = await this.repository.getSyncBaseline(spreadsheetId, record.programId, record.date);
    // Re-read before every attempt: a lost success response must not append a duplicate.
    const rows = await retry(() => client.rows(title));
    const remote = rows.find((row) => row.date === record.date);
    if (remote?.raw === raw) {
      await this.repository.confirmRecordUpload(spreadsheetId, record, raw);
      return 'unchanged';
    }
    if ((remote && remote.raw !== baseline?.raw) || (!remote && baseline)) {
      await this.repository.setSyncStatusIfRevision(record.programId, record.date, record.localRevision, 'conflict');
      return 'conflict';
    }

    const row = remote?.row ?? Math.max(1, ...rows.map((item: CloudRow) => item.row)) + 1;
    const last = columnName(columnHeaders(keys).length - 1);
    try {
      const sheets = await retry(() => client.sheets());
      const sheet = sheets.find((item) => item.title === title);
      if (!sheet) throw new Error('雲端工作表已消失');
      await retry(() => client.ensureGrid(sheet.sheetId, row, columnHeaders(keys).length));
      await retry(() => client.put(title, `A${row}:${last}${row}`, [projectRow(record, keys)]));
    } catch (error) {
      const after = await client.rows(title).catch(() => [] as CloudRow[]);
      if (after.find((item) => item.date === record.date)?.raw !== raw) throw error;
    }
    const after = await retry(() => client.rows(title));
    if (after.find((item) => item.date === record.date)?.raw !== raw) throw new Error('雲端寫入未確認，請重試');
    await this.repository.confirmRecordUpload(spreadsheetId, record, raw);
    return 'written';
  }
}
