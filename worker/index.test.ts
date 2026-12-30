import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair, SignJWT, type FetchImplementation, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { projectPlannedExercises } from '../src/domain/dailyRecords';
import { projectRunningSession } from '../src/domain/running';
import { parseProgramJson } from '../src/domain/schemas';
import { isRunningProgram } from '../src/domain/types';
import type { DailyRecord, Program, RunningProgram } from '../src/domain/types';
import { SYNTHETIC_GPP1_RUNNING_RAW } from '../src/test/fixtures/gpp1Fixtures';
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
  sqlite.exec(readFileSync('migrations/0002_running_support.sql', 'utf8'));
  sqlite.exec(readFileSync('migrations/0003_exercise_library.sql', 'utf8'));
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

  it('migrates 0001 legacy D1 rows to 0002 seamlessly and supports running programs, revisions, unknown fields, and downgrade protection', async () => {
    // 1. Verify upgrade from 0001 with pre-existing strength data
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    sqlite.exec(readFileSync('migrations/0001_initial.sql', 'utf8'));
    sqlite.prepare(
      'INSERT INTO programs (user_id, program_id, program_json, content_signature, revision, updated_at) VALUES (?, ?, ?, ?, 1, ?)',
    ).run('owner@example.com', program.programId, JSON.stringify(program), 'legacy-sig', '2026-10-25T12:00:00.000Z');
    sqlite.exec(readFileSync('migrations/0002_running_support.sql', 'utf8'));
    const migratedRow = sqlite.prepare(
      'SELECT training_type, format_version FROM programs WHERE user_id = ? AND program_id = ?',
    ).get('owner@example.com', program.programId) as { training_type: string; format_version: number };
    expect(migratedRow).toEqual({ training_type: 'strength', format_version: 1 });

    // 2. Full Worker running program + running record + revision + unknown fields + user isolation
    const { call } = setup();
    const parsed = parseProgramJson(JSON.stringify({
      ...SYNTHETIC_GPP1_RUNNING_RAW,
      cycleId: 'gpp1-2026-11-30',
      customCoachMeta: 'preserve-me',
    }));
    if (!parsed.success || !isRunningProgram(parsed.data)) throw new Error('expected running program');
    const runningProgram: RunningProgram = parsed.data;

    expect((await call(`/api/programs/${runningProgram.programId}`, 'PUT', {
      expectedRevision: null,
      data: runningProgram,
    })).status).toBe(200);

    // Running plan revision update succeeds with matching expectedRevision
    const revisedRunning: RunningProgram = {
      ...runningProgram,
      planRevision: 2,
      sessions: runningProgram.sessions.map((s) => s.date === '2026-12-31' ? { ...s, title: 'Run B｜200m 重複跑（修訂）' } : s),
    };
    const revRes = await call(`/api/programs/${runningProgram.programId}`, 'PUT', {
      expectedRevision: 1,
      data: revisedRunning,
    });
    expect(revRes.status).toBe(200);
    expect((await revRes.json()).revision).toBe(2);

    // Running daily record with 12/24 actual + custom unknown field
    const dec24 = runningProgram.sessions.find((s) => s.date === '2026-12-24')!;
    const runSession = projectRunningSession(runningProgram, dec24, { applySourceActual: true });
    const runRecord: DailyRecord & { extraDeviceTag?: string } = {
      programId: runningProgram.programId,
      date: '2026-12-24',
      recordType: 'running',
      formatVersion: 2,
      exercises: [],
      runningSessions: [runSession],
      extraDeviceTag: 'iphone-safari',
      updatedAt: '2026-12-24T12:00:00.000Z',
      localRevision: 1,
      syncStatus: 'dirty',
    };
    expect((await call(`/api/records/${runningProgram.programId}/2026-12-24`, 'PUT', {
      expectedRevision: null,
      data: runRecord,
    })).status).toBe(200);

    const ownerSnap = await (await call('/api/snapshot')).json();
    expect(ownerSnap.programs[0].data.customCoachMeta).toBe('preserve-me');
    expect(ownerSnap.records[0].data.extraDeviceTag).toBe('iphone-safari');
    expect(ownerSnap.records[0].data.runningSessions[0].rawActual.timesSec).toEqual([25, 23, 22, 21, 21]);

    // Different user sees nothing
    const otherSnap = await (await call('/api/snapshot', 'GET', undefined, 'other@example.com')).json();
    expect(otherSnap.programs).toEqual([]);
    expect(otherSnap.records).toEqual([]);

    // Old client trying to downgrade a v2 strength program (stripping cycleId) is blocked with 409
    const v2Strength: Program = { ...program, cycleId: 'shared-cycle' };
    expect((await call('/api/programs/test-cycle', 'PUT', { expectedRevision: null, data: v2Strength })).status).toBe(200);
    expect((await call('/api/programs/test-cycle', 'PUT', { expectedRevision: 1, data: program })).status).toBe(409);
  });

  it('supports 0003 exercise library & mappings APIs with strict user isolation, canonical key protection, and v2 strength per-set downgrade blocking', async () => {
    const { call } = setup();
    const nowIso = '2026-12-30T00:00:00.000Z';
    const customEx = {
      exerciseKey: 'custom_machine_chest_press',
      name: '機械臥推',
      englishName: 'Machine Chest Press',
      primaryMuscle: 'chest',
      secondaryMuscles: ['triceps'],
      equipment: 'machine',
      aliases: ['機械胸推'],
      isCustom: true,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
      revision: 1,
    };

    // Create custom exercise for owner
    const putEx1 = await call('/api/exercises/custom_machine_chest_press', 'PUT', {
      expectedRevision: null,
      data: customEx,
    });
    expect(putEx1.status).toBe(200);
    expect((await putEx1.json()).revision).toBe(1);

    // Optimistic locking conflict on stale revision
    expect((await call('/api/exercises/custom_machine_chest_press', 'PUT', {
      expectedRevision: 1,
      data: { ...customEx, name: '機械胸推（更新）', updatedAt: '2026-12-30T01:00:00.000Z', revision: 2 },
    })).status).toBe(200);
    expect((await call('/api/exercises/custom_machine_chest_press', 'PUT', {
      expectedRevision: 1,
      data: { ...customEx, name: '過期裝置修改', updatedAt: '2026-12-30T02:00:00.000Z', revision: 2 },
    })).status).toBe(409);

    // Create valid source key mapping
    const mapping = {
      sourceKey: 'bb_squat',
      targetExerciseKey: 'barbell_squat',
      sourceName: 'Barbell Squat',
      createdAt: nowIso,
      updatedAt: nowIso,
      revision: 1,
    };
    expect((await call('/api/mappings/bb_squat', 'PUT', { expectedRevision: null, data: mapping })).status).toBe(200);

    // Canonical built-in or user exerciseKey CANNOT be redirected via mapping!
    expect((await call('/api/mappings/barbell_squat', 'PUT', {
      expectedRevision: null,
      data: { ...mapping, sourceKey: 'barbell_squat', targetExerciseKey: 'hack_squat' },
    })).status).toBe(409);
    expect((await call('/api/mappings/custom_machine_chest_press', 'PUT', {
      expectedRevision: null,
      data: { ...mapping, sourceKey: 'custom_machine_chest_press', targetExerciseKey: 'barbell_bench_press' },
    })).status).toBe(409);

    // Strict user isolation: other user sees zero exercises and zero mappings
    const ownerSnap = await (await call('/api/snapshot')).json();
    expect(ownerSnap.exercises).toHaveLength(1);
    expect(ownerSnap.mappings).toHaveLength(1);
    const otherSnap = await (await call('/api/snapshot', 'GET', undefined, 'other@example.com')).json();
    expect(otherSnap.exercises).toEqual([]);
    expect(otherSnap.mappings).toEqual([]);

    // v2 strength per-set record cannot be overwritten by a legacy v1 client (without actualSets/formatVersion 2)
    expect((await call('/api/programs/test-cycle', 'PUT', { expectedRevision: null, data: program })).status).toBe(200);
    const v2Record: DailyRecord = {
      ...record,
      formatVersion: 2,
      updatedAt: '2026-10-25T13:00:00.000Z',
    };
    expect((await call('/api/records/test-cycle/2026-10-25', 'PUT', { expectedRevision: null, data: v2Record })).status).toBe(200);

    const legacyV1ClientRecord: DailyRecord = {
      programId: program.programId,
      date: '2026-10-25',
      exercises: [{
        instanceId: record.exercises[0].instanceId,
        source: 'planned',
        exerciseKey: 'squat',
        name: '深蹲',
        primaryMuscle: 'quads',
        actualGroups: [{ sets: 2, reps: 8, weightKg: 60 }],
        completed: true,
      }],
      updatedAt: '2026-10-25T14:00:00.000Z',
      localRevision: 2,
      syncStatus: 'dirty',
    };
    expect((await call('/api/records/test-cycle/2026-10-25', 'PUT', { expectedRevision: 1, data: legacyV1ClientRecord })).status).toBe(409);
  });

  it('serves lightweight GET /api/me for startup identity verification without touching D1', async () => {
    const { call } = setup();
    // Unauthenticated -> 401
    expect((await call('/api/me', 'GET', undefined, '', false)).status).toBe(401);
    // Authenticated -> 200 with normalized userId & no-store cache header
    const res = await call('/api/me', 'GET', undefined, 'OWNER@EXAMPLE.COM');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ authenticated: true, userId: 'owner@example.com' });
    // JWKS failure -> 503
    const down = setup(async () => new Response('down', { status: 503 }));
    expect((await down.call('/api/me', 'GET')).status).toBe(503);
  });
});
