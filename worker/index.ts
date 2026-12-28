import { parseBackupJson } from '../src/features/backup/format';
import { programContentSignature } from '../src/domain/programs';
import { validateProgram } from '../src/domain/schemas';
import { getCycleId, getTrainingType, isRunningProgram } from '../src/domain/types';
import type { DailyRecord, Program } from '../src/domain/types';
import { recordFingerprint } from '../src/features/cloud/protocol';
import { createAccessVerifier, type AccessAuthEnv, type AccessVerifierOptions } from './accessAuth';

type QueryResult = { meta: { changes: number } };
type Statement = {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<QueryResult>;
};
type Database = { prepare(sql: string): Statement };
export type Env = AccessAuthEnv & {
  DB: Database;
  ASSETS: { fetch(request: Request): Promise<Response> };
};
type ProgramRow = {
  program_json: string;
  content_signature: string;
  revision: number;
  training_type?: string;
  format_version?: number;
};
type RecordRow = {
  record_json: string;
  fingerprint: string;
  revision: number;
  record_type?: string;
  format_version?: number;
};

class RequestError extends Error {
  constructor(readonly status: 400 | 413, message: string) {
    super(message);
    this.name = 'RequestError';
  }
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

function programFormatVersion(program: Program): number {
  if (isRunningProgram(program) || program.cycleId !== undefined || program.planRevision !== undefined) {
    return 2;
  }
  return 1;
}

function recordFormatVersion(record: DailyRecord): number {
  if (record.recordType === 'running' || (record.formatVersion ?? 1) >= 2) {
    return Math.max(2, record.formatVersion ?? 2);
  }
  return 1;
}

async function body(request: Request): Promise<{ expectedRevision: number | null; data: unknown }> {
  if (request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new RequestError(400, '資料格式不正確');
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > 1_000_000) {
    throw new RequestError(413, '資料超過單筆大小限制');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new RequestError(400, 'JSON 格式錯誤'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RequestError(400, '資料格式不正確');
  }
  const value = parsed as Record<string, unknown>;
  if (!('expectedRevision' in value) || !('data' in value)) {
    throw new RequestError(400, '缺少必要欄位');
  }
  if (value.expectedRevision !== null && (!Number.isSafeInteger(value.expectedRevision) || Number(value.expectedRevision) < 1)) {
    throw new RequestError(400, '預期版本不正確');
  }
  return { expectedRevision: value.expectedRevision as number | null, data: value.data };
}

async function putProgram(request: Request, db: Database, userId: string, programId: string): Promise<Response> {
  const input = await body(request);
  const existing = await db.prepare(
    'SELECT program_json, content_signature, revision, training_type, format_version FROM programs WHERE user_id = ? AND program_id = ?',
  ).bind(userId, programId).first<ProgramRow>();

  const existingProgram = existing ? JSON.parse(existing.program_json) as Program : undefined;
  const knownType = existingProgram ? getTrainingType(existingProgram) : undefined;
  const result = validateProgram(input.data, { knownTrainingType: knownType });
  if (!result.success || result.data.programId !== programId) return json({ error: '課表資料無效' }, 400);

  const program = result.data;
  const trainingType = getTrainingType(program);
  const cycleId = getCycleId(program);
  const formatVer = programFormatVersion(program);
  const serialized = JSON.stringify(program);
  const signature = programContentSignature(program);

  if (existing?.program_json === serialized) return json({ data: program, revision: existing.revision });

  if (existing && existingProgram) {
    const existingType = getTrainingType(existingProgram);
    if (existingType !== trainingType) {
      return json({ error: '課表類型不可變更' }, 409);
    }
    const existingFormatVer = Math.max(existing.format_version ?? 1, programFormatVersion(existingProgram));
    if (formatVer < existingFormatVer) {
      return json({ error: '雲端課表格式較新，請更新應用程式後再同步' }, 409);
    }
    if (!isRunningProgram(program) && existing.content_signature !== signature) {
      return json({ error: '原定課表內容不同' }, 409);
    }
  }

  const now = new Date().toISOString();
  if (input.expectedRevision === null) {
    const write = await db.prepare(
      'INSERT OR IGNORE INTO programs (user_id, program_id, program_json, content_signature, revision, updated_at, cycle_id, training_type, format_version) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)',
    ).bind(userId, programId, serialized, signature, now, cycleId, trainingType, formatVer).run();
    if (write.meta.changes !== 1) return json({ error: '雲端已有不同版本' }, 409);
    return json({ data: program, revision: 1 });
  }

  const write = isRunningProgram(program)
    ? await db.prepare(
      'UPDATE programs SET program_json = ?, content_signature = ?, revision = revision + 1, updated_at = ?, cycle_id = ?, training_type = ?, format_version = ? WHERE user_id = ? AND program_id = ? AND revision = ?',
    ).bind(serialized, signature, now, cycleId, trainingType, formatVer, userId, programId, input.expectedRevision).run()
    : await db.prepare(
      'UPDATE programs SET program_json = ?, revision = revision + 1, updated_at = ?, cycle_id = ?, training_type = ?, format_version = ? WHERE user_id = ? AND program_id = ? AND revision = ? AND content_signature = ?',
    ).bind(serialized, now, cycleId, trainingType, formatVer, userId, programId, input.expectedRevision, signature).run();

  if (write.meta.changes !== 1) return json({ error: '雲端版本已變更' }, 409);
  return json({ data: program, revision: input.expectedRevision + 1 });
}

async function putRecord(request: Request, db: Database, userId: string, programId: string, date: string): Promise<Response> {
  const input = await body(request);
  const programRow = await db.prepare('SELECT program_json FROM programs WHERE user_id = ? AND program_id = ?')
    .bind(userId, programId).first<{ program_json: string }>();
  if (!programRow) return json({ error: '找不到對應週期' }, 404);
  const program = JSON.parse(programRow.program_json) as Program;
  const checked = parseBackupJson(JSON.stringify({
    schemaVersion: 1, exportedAt: new Date().toISOString(), activeProgramId: null,
    programs: [program], dailyRecords: [input.data],
  }));
  if (!checked.success) return json({ error: '每日紀錄無效' }, 400);
  const record = checked.data.dailyRecords[0] as DailyRecord;
  if (record.programId !== programId || record.date !== date) return json({ error: '紀錄識別鍵不符' }, 400);

  const recordType = record.recordType === 'running' ? 'running' : 'strength';
  const formatVer = recordFormatVersion(record);
  const fingerprint = recordFingerprint(record);
  const existing = await db.prepare(
    'SELECT record_json, fingerprint, revision, record_type, format_version FROM daily_records WHERE user_id = ? AND program_id = ? AND date = ?',
  ).bind(userId, programId, date).first<RecordRow>();

  if (existing?.fingerprint === fingerprint) return json({ data: JSON.parse(existing.record_json), revision: existing.revision });

  if (existing) {
    const existingRecord = JSON.parse(existing.record_json) as DailyRecord;
    const existingFormatVer = Math.max(existing.format_version ?? 1, recordFormatVersion(existingRecord));
    if (formatVer < existingFormatVer) {
      return json({ error: '雲端紀錄格式較新，請更新應用程式後再同步' }, 409);
    }
  }

  const serialized = JSON.stringify(record);
  const now = new Date().toISOString();
  if (input.expectedRevision === null) {
    const write = await db.prepare(
      'INSERT OR IGNORE INTO daily_records (user_id, program_id, date, record_json, fingerprint, revision, updated_at, record_type, format_version) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)',
    ).bind(userId, programId, date, serialized, fingerprint, now, recordType, formatVer).run();
    if (write.meta.changes !== 1) return json({ error: '雲端已有不同版本' }, 409);
    return json({ data: record, revision: 1 });
  }
  const write = await db.prepare(
    'UPDATE daily_records SET record_json = ?, fingerprint = ?, revision = revision + 1, updated_at = ?, record_type = ?, format_version = ? WHERE user_id = ? AND program_id = ? AND date = ? AND revision = ?',
  ).bind(serialized, fingerprint, now, recordType, formatVer, userId, programId, date, input.expectedRevision).run();
  if (write.meta.changes !== 1) return json({ error: '雲端版本已變更' }, 409);
  return json({ data: record, revision: input.expectedRevision + 1 });
}

async function snapshot(db: Database, userId: string): Promise<Response> {
  const [programs, records] = await Promise.all([
    db.prepare('SELECT program_json, revision FROM programs WHERE user_id = ? ORDER BY program_id').bind(userId).all<ProgramRow>(),
    db.prepare('SELECT record_json, revision FROM daily_records WHERE user_id = ? ORDER BY program_id, date').bind(userId).all<RecordRow>(),
  ]);
  return json({
    userId,
    programs: programs.results.map((row) => ({ data: JSON.parse(row.program_json), revision: row.revision })),
    records: records.results.map((row) => ({ data: JSON.parse(row.record_json), revision: row.revision })),
  });
}

export function createWorker(authOptions?: AccessVerifierOptions) {
  const verifyAccess = createAccessVerifier(authOptions);

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
      const auth = await verifyAccess(request, env);
      if (!auth.ok) return json({ error: auth.error }, auth.status);
      const userId = auth.email;
      if (request.method !== 'GET' && request.headers.get('Origin') !== url.origin) return json({ error: '請求來源不允許' }, 403);
      try {
        if (url.pathname === '/api/snapshot' && request.method === 'GET') {
          return await snapshot(env.DB, userId);
        }
        let path: string[];
        try {
          path = url.pathname.split('/').slice(2).map(decodeURIComponent);
        } catch {
          throw new RequestError(400, '請求路徑格式不正確');
        }
        if (request.method === 'PUT' && path[0] === 'programs' && path.length === 2) {
          return await putProgram(request, env.DB, userId, path[1]);
        }
        if (request.method === 'PUT' && path[0] === 'records' && path.length === 3) {
          return await putRecord(request, env.DB, userId, path[1], path[2]);
        }
        return json({ error: '找不到 API 路徑' }, 404);
      } catch (error) {
        if (error instanceof RequestError) {
          return json({ error: error.message }, error.status);
        }
        return json({ error: '伺服器暫時無法處理' }, 500);
      }
    },
  };
}

export default createWorker();
