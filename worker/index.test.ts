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
});
