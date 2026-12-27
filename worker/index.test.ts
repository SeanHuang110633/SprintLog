import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair, SignJWT, type FetchImplementation, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { projectPlannedExercises } from '../src/domain/dailyRecords';
import type { DailyRecord, Program } from '../src/domain/types';
import { ACCESS_JWT_HEADER } from './accessAuth';
import { createWorker, type Env } from './index';

const TEAM_DOMAIN = 'https://test-team.cloudflareaccess.com';
const POLICY_AUD = 'test-policy-aud-123456';

const program: Program = {
  schemaVersion: 1,
  programId: 'test-cycle',
  name: '測試週期',
  goal: '測試',
  startDate: '2026-10-25',
  endDate: '2026-10-25',
  sessions: [{
    sessionId: 'session-1', date: '2026-10-25', title: '測試日',
    exercises: [{
      exerciseId: 'squat-1', exerciseKey: 'squat', name: '深蹲', primaryMuscle: 'quads',
      plannedGroups: [{ sets: 2, reps: 8, weightKg: 60 }],
    }],
  }],
};
const record: DailyRecord = {
  programId: program.programId, date: '2026-10-25',
  exercises: projectPlannedExercises(program, '2026-10-25'),
  updatedAt: '2026-10-25T12:00:00.000Z', localRevision: 1, syncStatus: 'dirty',
};

let signingKey: CryptoKey;
let publicJwk: JWK;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  signingKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'worker-test-key', alg: 'RS256', use: 'sig' };
});

async function issueJwt(email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'worker-test-key' })
    .setIssuedAt()
    .setIssuer(TEAM_DOMAIN)
    .setAudience(POLICY_AUD)
    .setExpirationTime('10m')
    .sign(signingKey);
}

function setup(fetchImpl?: FetchImplementation) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(readFileSync('migrations/0001_initial.sql', 'utf8'));
  const database = {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      let values: unknown[] = [];
      return {
        bind(...next: unknown[]) { values = next; return this; },
        async first<T>() { return (statement.get(...values as []) as T | undefined) ?? null; },
        async all<T>() { return { results: statement.all(...values as []) as T[] }; },
        async run() { return { meta: { changes: Number(statement.run(...values as []).changes) } }; },
      };
    },
  };
  const env: Env = {
    DB: database,
    ASSETS: { fetch: async () => new Response('site') },
    TEAM_DOMAIN,
    POLICY_AUD,
  };
  const jwksFetch: FetchImplementation = fetchImpl ?? (async () => new Response(JSON.stringify({ keys: [publicJwk] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  }));
  const worker = createWorker({ fetchImpl: jwksFetch });

  async function call(
    path: string,
    method = 'GET',
    data?: unknown,
    email = 'owner@example.com',
    authenticated = true,
    origin = 'https://sprintlog.example',
  ) {
    const headers: Record<string, string> = method === 'GET'
      ? {}
      : { Origin: origin, 'Content-Type': 'application/json' };
    if (authenticated) {
      headers[ACCESS_JWT_HEADER] = await issueJwt(email);
    }
    const request = new Request(`https://sprintlog.example${path}`, {
      method,
      headers,
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return worker.fetch(request, env);
  }
  return { call, sqlite };
}

describe('Cloudflare Worker API with Access JWT and SQLite', () => {
  it('requires valid Access JWT and keeps users isolated', async () => {
    const { call } = setup();
    expect((await call('/api/snapshot', 'GET', undefined, '', false)).status).toBe(401);
    expect((await call('/api/programs/test-cycle', 'PUT', { expectedRevision: null, data: program })).status).toBe(200);
    const owner = await (await call('/api/snapshot', 'GET', undefined, 'OWNER@EXAMPLE.COM')).json();
    expect(owner.userId).toBe('owner@example.com');
    expect(owner.programs).toHaveLength(1);
    const other = await (await call('/api/snapshot', 'GET', undefined, 'other@example.com')).json();
    expect(other.programs).toEqual([]);
  });

  it('rejects cross-origin PUT requests with 403', async () => {
    const { call } = setup();
    const response = await call(
      '/api/programs/test-cycle',
      'PUT',
      { expectedRevision: null, data: program },
      'owner@example.com',
      true,
      'https://evil.example',
    );
    expect(response.status).toBe(403);
  });

  it('returns 503 when JWKS endpoint is unavailable', async () => {
    const { call } = setup(async () => new Response('down', { status: 503 }));
    expect((await call('/api/snapshot', 'GET')).status).toBe(503);
  });

  it('uses conditional revisions and deduplicates a lost success response', async () => {
    const { call, sqlite } = setup();
    const path = '/api/programs/test-cycle';
    const first = await call(path, 'PUT', { expectedRevision: null, data: program });
    expect((await first.json()).revision).toBe(1);
    const repeated = await call(path, 'PUT', { expectedRevision: null, data: program });
    expect((await repeated.json()).revision).toBe(1);
    const changed = { ...program, name: '新名稱' };
    const updated = await call(path, 'PUT', { expectedRevision: 1, data: changed });
    expect((await updated.json()).revision).toBe(2);
    expect((await call(path, 'PUT', { expectedRevision: 1, data: { ...program, name: '舊裝置名稱' } })).status).toBe(409);

    const recordPath = '/api/records/test-cycle/2026-10-25';
    expect((await call(recordPath, 'PUT', { expectedRevision: null, data: record })).status).toBe(200);
    const newer = { ...record, updatedAt: '2026-10-25T13:00:00.000Z', localRevision: 2 };
    expect((await call(recordPath, 'PUT', { expectedRevision: 1, data: newer })).status).toBe(200);
    const stale = { ...record, updatedAt: '2026-10-25T14:00:00.000Z', localRevision: 3 };
    expect((await call(recordPath, 'PUT', { expectedRevision: 1, data: stale })).status).toBe(409);
    expect(sqlite.prepare('SELECT count(*) AS total FROM daily_records').get()).toMatchObject({ total: 1 });
  });

  it('stores and restores programs and daily records with calves, glutes, and adductors', async () => {
    const { call } = setup();
    const expandedProgram: Program = {
      schemaVersion: 1,
      programId: 'gpp-expanded',
      name: '十一肌群雲端驗證',
      goal: '驗證新肌群儲存與還原',
      startDate: '2026-10-25',
      endDate: '2026-10-25',
      sessions: [{
        sessionId: 's1',
        date: '2026-10-25',
        title: '下肢訓練',
        exercises: [
          { exerciseId: 'e1', exerciseKey: 'calf', name: '站姿單腳提踵', primaryMuscle: 'calves', plannedGroups: [{ sets: 3, reps: 12, weightKg: 10 }] },
          { exerciseId: 'e2', exerciseKey: 'glute', name: '單腳臀推', primaryMuscle: 'glutes', plannedGroups: [{ sets: 3, reps: 10, weightKg: 20 }] },
          { exerciseId: 'e3', exerciseKey: 'adductor', name: '短槓桿哥本哈根棒式', primaryMuscle: 'adductors', plannedGroups: [{ sets: 3, reps: 8, weightKg: 0 }] },
        ],
      }],
    };
    const expandedRecord: DailyRecord = {
      programId: 'gpp-expanded',
      date: '2026-10-25',
      exercises: projectPlannedExercises(expandedProgram, '2026-10-25').map((item) => ({ ...item, completed: true })),
      updatedAt: '2026-10-25T12:00:00.000Z',
      localRevision: 1,
      syncStatus: 'dirty',
    };

    expect((await call('/api/programs/gpp-expanded', 'PUT', { expectedRevision: null, data: expandedProgram })).status).toBe(200);
    expect((await call('/api/records/gpp-expanded/2026-10-25', 'PUT', { expectedRevision: null, data: expandedRecord })).status).toBe(200);
    const snap = await (await call('/api/snapshot', 'GET')).json();
    expect(snap.programs[0].data.sessions[0].exercises.map((e: { primaryMuscle: string }) => e.primaryMuscle)).toEqual([
      'calves', 'glutes', 'adductors',
    ]);
    expect(snap.records[0].data.exercises.map((e: { primaryMuscle: string }) => e.primaryMuscle)).toEqual([
      'calves', 'glutes', 'adductors',
    ]);
  });

  it('catches async request errors (400/413) and invalid muscles cleanly', async () => {
    const { call } = setup();
    const env: Env = {
      DB: {
        prepare() {
          throw new Error('should not touch DB on malformed request');
        },
      },
      ASSETS: { fetch: async () => new Response('site') },
      TEAM_DOMAIN,
      POLICY_AUD,
    };
    const worker = createWorker({
      fetchImpl: async () => new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    const jwt = await issueJwt('owner@example.com');
    const makePut = (path: string, rawBody: string, contentType = 'application/json') =>
      worker.fetch(new Request(`https://sprintlog.example${path}`, {
        method: 'PUT',
        headers: {
          Origin: 'https://sprintlog.example',
          'Content-Type': contentType,
          [ACCESS_JWT_HEADER]: jwt,
        },
        body: rawBody,
      }), env);

    const badJson = await makePut('/api/programs/test-cycle', '{invalid-json');
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: 'JSON 格式錯誤' });

    const missingFields = await makePut('/api/programs/test-cycle', JSON.stringify({ expectedRevision: null }));
    expect(missingFields.status).toBe(400);
    expect(await missingFields.json()).toEqual({ error: '缺少必要欄位' });

    const oversized = await makePut('/api/programs/test-cycle', JSON.stringify({
      expectedRevision: null,
      data: 'x'.repeat(1_000_100),
    }));
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ error: '資料超過單筆大小限制' });

    const invalidUri = await makePut('/api/programs/%E0%A4%A', JSON.stringify({ expectedRevision: null, data: program }));
    expect(invalidUri.status).toBe(400);

    const invalidMuscleProgram = {
      ...program,
      sessions: [{
        ...program.sessions[0],
        exercises: [{ ...program.sessions[0].exercises[0], primaryMuscle: 'invalid_muscle' }],
      }],
    };
    expect((await call('/api/programs/test-cycle', 'PUT', { expectedRevision: null, data: invalidMuscleProgram })).status).toBe(400);

    expect((await call('/api/programs/test-cycle', 'PUT', { expectedRevision: null, data: program })).status).toBe(200);
    const invalidMuscleRecord = {
      ...record,
      exercises: [{ ...record.exercises[0], primaryMuscle: 'invalid_muscle' }],
    };
    expect((await call('/api/records/test-cycle/2026-10-25', 'PUT', { expectedRevision: null, data: invalidMuscleRecord })).status).toBe(400);
  });

  it('catches async D1 errors and returns a controlled 500 JSON without leaking SQL or sensitive details', async () => {
    const failingDb = {
      prepare() {
        return {
          bind() { return this; },
          async first<T>(): Promise<T | null> {
            throw new Error('D1_ERROR: SQLITE_BUSY SELECT program_json JSON 資料 FROM programs WHERE user_id = secret_token');
          },
          async all<T>(): Promise<{ results: T[] }> {
            throw new Error('D1_ERROR: SQLITE_ERROR SELECT * FROM daily_records token=secret-jwt-value');
          },
          async run() {
            throw new Error('D1_ERROR: disk I/O error on table programs');
          },
        };
      },
    };
    const env: Env = {
      DB: failingDb,
      ASSETS: { fetch: async () => new Response('site') },
      TEAM_DOMAIN,
      POLICY_AUD,
    };
    const worker = createWorker({
      fetchImpl: async () => new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    const jwt = await issueJwt('owner@example.com');

    const snapRes = await worker.fetch(new Request('https://sprintlog.example/api/snapshot', {
      method: 'GET',
      headers: { [ACCESS_JWT_HEADER]: jwt },
    }), env);
    expect(snapRes.status).toBe(500);
    const snapText = await snapRes.text();
    expect(JSON.parse(snapText)).toEqual({ error: '伺服器暫時無法處理' });
    expect(snapText).not.toContain('SQLITE');
    expect(snapText).not.toContain('SELECT');
    expect(snapText).not.toContain('secret-jwt-value');

    const putRes = await worker.fetch(new Request('https://sprintlog.example/api/programs/test-cycle', {
      method: 'PUT',
      headers: {
        Origin: 'https://sprintlog.example',
        'Content-Type': 'application/json',
        [ACCESS_JWT_HEADER]: jwt,
      },
      body: JSON.stringify({ expectedRevision: null, data: program }),
    }), env);
    expect(putRes.status).toBe(500);
    const putText = await putRes.text();
    expect(JSON.parse(putText)).toEqual({ error: '伺服器暫時無法處理' });
    expect(putText).not.toContain('SQLITE');
    expect(putText).not.toContain('secret_token');
  });

  it('persists and returns daily records containing per-exercise notes', async () => {
    const { call } = setup();
    expect((await call('/api/programs/test-cycle', 'PUT', { expectedRevision: null, data: program })).status).toBe(200);
    const notedRecord: DailyRecord = {
      ...record,
      exercises: record.exercises.map((item) => ({ ...item, note: '重心穩定，下次可加 2.5 kg' })),
    };
    const put = await call('/api/records/test-cycle/2026-10-25', 'PUT', { expectedRevision: null, data: notedRecord });
    expect(put.status).toBe(200);
    const snap = await (await call('/api/snapshot')).json();
    expect(snap.records[0].data.exercises[0].note).toBe('重心穩定，下次可加 2.5 kg');

    const overlongRecord: DailyRecord = {
      ...record,
      exercises: record.exercises.map((item) => ({ ...item, note: 'x'.repeat(501) })),
    };
    expect((await call('/api/records/test-cycle/2026-10-25', 'PUT', { expectedRevision: 1, data: overlongRecord })).status).toBe(400);
  });
});
