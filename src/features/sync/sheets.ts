import { summarizeDailyExercisesByKey } from '../../domain/exerciseSummary';
import { validateProgram } from '../../domain/schemas';
import type { DailyRecord, Program } from '../../domain/types';
import { GoogleApiError } from './googleApi';

export const META_TITLE = '_APP_META';
export const META_HEADERS = ['programId', 'sheetId', 'program_json', 'column_keys_json', 'updated_at'];
export const RECORD_HEADERS = ['日期', '__record_json', '__record_updated_at', '__record_version'];
export const MAX_CELL_CHARS = 45_000;
export type Cell = string | number | boolean;
export type SheetInfo = Readonly<{ sheetId: number; title: string; hidden?: boolean; gridProperties?: { rowCount?: number; columnCount?: number } }>;
export type ProgramMeta = Readonly<{ programId: string; sheetId: number; program: Program; keys: readonly string[]; row: number; updatedAt: string }>;
export type CloudRow = Readonly<{ row: number; date: string; raw: string; updatedAt: string; version: string }>;

function kind(status: number): ConstructorParameters<typeof GoogleApiError>[0] {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'missing';
  if (status === 429) return 'rate-limited';
  if (status >= 500) return 'server';
  return 'other';
}

function sheetRange(title: string, range: string): string {
  return `'${title.replaceAll("'", "''")}'!${range}`;
}

export function columnName(index: number): string {
  let value = index + 1;
  let result = '';
  while (value > 0) { value -= 1; result = String.fromCharCode(65 + value % 26) + result; value = Math.floor(value / 26); }
  return result;
}

export function validateSheetTitle(title: string, existing: readonly SheetInfo[], currentSheetId?: number): void {
  if (!title || title.length > 100 || [...title].some((char) => '[]\\/?*:'.includes(char)) || title.startsWith("'") || title.endsWith("'")) {
    throw new Error('週期名稱不能作為 Google 工作表名稱；請修改名稱（最多 100 字，不含 []\\/?*:）');
  }
  if (title === META_TITLE || existing.some((sheet) => sheet.sheetId !== currentSheetId && sheet.title.toLowerCase() === title.toLowerCase())) {
    throw new Error('工作表名稱已存在；請修改週期名稱後重試');
  }
}

export function recordRaw(record: DailyRecord): string {
  const raw = JSON.stringify({ ...record, syncStatus: 'synced' });
  if (raw.length > MAX_CELL_CHARS) throw new Error(`${record.date} 的原始紀錄超過單格上限，已保留本機資料`);
  return raw;
}

export function programRaw(program: Program): string {
  const raw = JSON.stringify(program);
  if (raw.length > MAX_CELL_CHARS) throw new Error(`週期「${program.name}」超過單格上限，已保留本機資料`);
  return raw;
}

export function projectRow(record: DailyRecord, keys: readonly string[]): Cell[] {
  const summaries = new Map(summarizeDailyExercisesByKey(record).map((summary) => [summary.exerciseKey, summary]));
  const values: Cell[] = [record.date, recordRaw(record), record.updatedAt, record.localRevision];
  for (const key of keys) {
    const summary = summaries.get(key);
    const details = summary?.instances.flatMap((exercise) => exercise.actualGroups.map((group) =>
      `${exercise.completed && !exercise.removedFromDay ? '' : '未完成：'}${group.weightKg}kg×${group.reps}×${group.sets}`)).join('；') ?? '';
    values.push(details, summary?.completedSets ?? 0, summary?.totalReps ?? 0, summary?.volumeLoadKg ?? 0);
  }
  return values;
}

export function columnHeaders(keys: readonly string[]): string[] {
  return [...RECORD_HEADERS, ...keys.flatMap((key) => [`${key}_重量與次數明細`, `${key}_完成組數`, `${key}_總次數`, `${key}_VolumeLoadKg`])];
}

export class SheetsClient {
  constructor(private readonly spreadsheetId: string, private readonly token: string, private readonly fetcher: typeof fetch = fetch) {}

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher.call(globalThis, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(this.spreadsheetId)}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${this.token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
      });
    } catch { throw new GoogleApiError('network'); }
    if (!response.ok) throw new GoogleApiError(kind(response.status), response.status);
    return response.json() as Promise<T>;
  }

  async sheets(): Promise<SheetInfo[]> {
    const data = await this.json<{ sheets?: { properties?: SheetInfo }[] }>('?fields=sheets.properties(sheetId,title,hidden,gridProperties)');
    return data.sheets?.flatMap((sheet) => sheet.properties ? [sheet.properties] : []) ?? [];
  }

  async batch(requests: readonly unknown[]): Promise<{ replies?: { addSheet?: { properties?: SheetInfo } }[] }> {
    return this.json(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests }) });
  }

  async values(title: string, range: string): Promise<Cell[][]> {
    const encoded = encodeURIComponent(sheetRange(title, range));
    const data = await this.json<{ values?: Cell[][] }>(`/values/${encoded}?valueRenderOption=UNFORMATTED_VALUE`);
    return data.values ?? [];
  }

  async put(title: string, range: string, values: readonly (readonly Cell[])[]): Promise<void> {
    const encoded = encodeURIComponent(sheetRange(title, range));
    await this.json(`/values/${encoded}?valueInputOption=RAW`, {
      method: 'PUT', body: JSON.stringify({ range: sheetRange(title, range), majorDimension: 'ROWS', values }),
    });
  }

  async ensureMeta(): Promise<void> {
    const sheets = await this.sheets();
    if (!sheets.some((sheet) => sheet.title === META_TITLE)) {
      const result = await this.batch([{ addSheet: { properties: { title: META_TITLE, hidden: true } } }]);
      if (result.replies?.[0]?.addSheet?.properties?.sheetId === undefined) throw new Error('無法建立雲端中繼工作表');
    }
    const header = await this.values(META_TITLE, 'A1:E1');
    if (header.length === 0) await this.put(META_TITLE, 'A1:E1', [META_HEADERS]);
    else if (JSON.stringify(header[0]) !== JSON.stringify(META_HEADERS)) throw new Error('雲端 _APP_META 格式不符，已停止操作');
  }

  async meta(): Promise<ProgramMeta[]> {
    const rows = await this.values(META_TITLE, 'A1:E');
    if (JSON.stringify(rows[0]) !== JSON.stringify(META_HEADERS)) throw new Error('雲端 _APP_META 格式不符，無法安全同步或還原');
    const entries = rows.slice(1).flatMap((row, index) => {
      if (!row[0]) return [];
      try {
        const parsed = validateProgram(JSON.parse(String(row[2])));
        if (!parsed.success) throw new Error();
        const program = parsed.data;
        const keys = JSON.parse(String(row[3])) as string[];
        if (!Array.isArray(keys) || !keys.every((key) => typeof key === 'string') || program.programId !== row[0] || !Number.isInteger(Number(row[1]))) throw new Error();
        return [{ programId: String(row[0]), sheetId: Number(row[1]), program, keys, row: index + 2, updatedAt: String(row[4] ?? '') }];
      } catch { throw new Error(`雲端 _APP_META 第 ${index + 2} 列損壞，已停止操作`); }
    });
    if (new Set(entries.map((entry) => entry.programId)).size !== entries.length
      || new Set(entries.map((entry) => entry.sheetId)).size !== entries.length) {
      throw new Error('雲端 _APP_META 有重複的週期或工作表對應，已停止操作');
    }
    return entries;
  }

  async createProgramSheet(title: string, sheets: readonly SheetInfo[]): Promise<SheetInfo> {
    validateSheetTitle(title, sheets);
    const result = await this.batch([{ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } }]);
    const sheet = result.replies?.[0]?.addSheet?.properties;
    if (!sheet?.sheetId && sheet?.sheetId !== 0) throw new Error('建立週期工作表失敗');
    await this.batch([{ updateDimensionProperties: {
      range: { sheetId: sheet.sheetId, dimension: 'COLUMNS', startIndex: 1, endIndex: 4 },
      properties: { hiddenByUser: true }, fields: 'hiddenByUser',
    } }]);
    await this.put(title, 'A1:D1', [RECORD_HEADERS]);
    return sheet;
  }

  async renameSheet(sheetId: number, title: string, sheets: readonly SheetInfo[]): Promise<void> {
    validateSheetTitle(title, sheets, sheetId);
    await this.batch([{ updateSheetProperties: { properties: { sheetId, title }, fields: 'title' } }]);
  }

  async ensureGrid(sheetId: number, neededRows: number, neededColumns: number): Promise<void> {
    const sheet = (await this.sheets()).find((item) => item.sheetId === sheetId);
    if (!sheet) throw new Error('雲端工作表已消失');
    const requests: unknown[] = [];
    if ((sheet.gridProperties?.rowCount ?? 1000) < neededRows) requests.push({ updateSheetProperties: {
      properties: { sheetId, gridProperties: { rowCount: neededRows } }, fields: 'gridProperties.rowCount',
    } });
    if ((sheet.gridProperties?.columnCount ?? 26) < neededColumns) requests.push({ updateSheetProperties: {
      properties: { sheetId, gridProperties: { columnCount: neededColumns } }, fields: 'gridProperties.columnCount',
    } });
    if (requests.length) await this.batch(requests);
  }

  async ensureHeaders(title: string, keys: readonly string[]): Promise<void> {
    const expected = columnHeaders(keys);
    const existing = (await this.values(title, `A1:${columnName(expected.length - 1)}1`))[0] ?? [];
    if (existing.some((value, index) => value !== expected[index])) throw new Error(`「${title}」的欄位標題與資料映射不符，已停止同步`);
    if (existing.length < expected.length) {
      const start = columnName(existing.length);
      const end = columnName(expected.length - 1);
      await this.put(title, `${start}1:${end}1`, [expected.slice(existing.length)]);
    }
  }

  async putMeta(entry: Omit<ProgramMeta, 'row'> & { row: number }): Promise<void> {
    const keys = JSON.stringify(entry.keys);
    if (keys.length > MAX_CELL_CHARS) throw new Error('動作欄位映射超過單格上限，已停止同步');
    await this.put(META_TITLE, `A${entry.row}:E${entry.row}`, [[entry.programId, entry.sheetId, programRaw(entry.program), keys, entry.updatedAt]]);
  }

  async rows(title: string): Promise<CloudRow[]> {
    const header = await this.values(title, 'A1:D1');
    if (JSON.stringify(header[0]) !== JSON.stringify(RECORD_HEADERS)) throw new Error(`「${title}」缺少原始紀錄欄，已停止操作`);
    const data = await this.values(title, 'A2:D');
    const seen = new Set<string>();
    return data.flatMap((values, index) => {
      if (!values[0]) return [];
      const date = String(values[0]);
      if (seen.has(date)) throw new Error(`「${title}」有重複日期 ${date}，已停止同步`);
      seen.add(date);
      return [{ row: index + 2, date, raw: String(values[1] ?? ''), updatedAt: String(values[2] ?? ''), version: String(values[3] ?? '') }];
    });
  }
}
