import 'fake-indexeddb/auto';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { openSprintLogDb } from '../db';
import { TrainingRepository } from '../db/repository';
import { getWeekRange } from '../domain/dateOnly';
import {
  computeProgramPlannedMainDistance,
  computeRunningSessionActualDistance,
  getWeeklyRunningStats,
  projectRunningSession,
  resolveSessionPlannedMainDistance,
} from '../domain/running';
import { parseProgramJson, validateProgram } from '../domain/schemas';
import { isRunningProgram } from '../domain/types';
import type { DailyRecord, Program, RunningProgram } from '../domain/types';
import { BackupService } from '../features/backup/service';
import { CloudApi } from '../features/cloud/api';
import { CloudService } from '../features/cloud/service';
import type { CloudItem, CloudSnapshot } from '../features/cloud/protocol';
import { ProgramService } from '../features/programs/service';
import { DailyPanel } from '../features/training/DailyPanel';
import { TrainingService } from '../features/training/service';
import { WeeklyProgressPanel } from '../features/training/WeeklyProgressPanel';
import { ACCESS_JWT_HEADER } from '../../worker/accessAuth';
import { createWorker, type Env } from '../../worker/index';
import { SYNTHETIC_GPP1_RUNNING_RAW, SYNTHETIC_GPP1_STRENGTH } from './fixtures/gpp1Fixtures';

const TEAM_DOMAIN = 'https://test-team.cloudflareaccess.com';
const POLICY_AUD = 'test-policy-aud-fixes';

let signingKey: CryptoKey;
let publicJwk: JWK;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  signingKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'fixes-key', alg: 'RS256', use: 'sig' };
});

async function issueJwt(email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'fixes-key' })
    .setIssuedAt()
    .setIssuer(TEAM_DOMAIN)
    .setAudience(POLICY_AUD)
    .setExpirationTime('10m')
    .sign(signingKey);
}

const openDbs: { close(): void; name: string }[] = [];
afterEach(async () => {
  cleanup();
  for (const db of openDbs.splice(0)) {
    db.close();
    await deleteDB(db.name);
  }
});

async function createDevice(prefix: string) {
  const name = `${prefix}-${crypto.randomUUID()}`;
  const db = await openSprintLogDb(name);
  openDbs.push({ close: () => db.close(), name });
  const repository = new TrainingRepository(db);
  return {
    name,
    db,
    repository,
    programs: new ProgramService(repository),
    training: new TrainingService(repository),
    backup: new BackupService(db),
  };
}

function createWorkerCloud() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(readFileSync('migrations/0001_initial.sql', 'utf8'));
  sqlite.exec(readFileSync('migrations/0002_running_support.sql', 'utf8'));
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
  const worker = createWorker({
    fetchImpl: async () => new Response(JSON.stringify({ keys: [publicJwk] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  });

  function apiFor(email: string): CloudApi {
    class WorkerCloudApi extends CloudApi {
      private async call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
        const jwt = await issueJwt(email);
        const res = await worker.fetch(new Request(`https://sprintlog.example${path}`, {
          method,
          headers: {
            ...(method !== 'GET' ? { Origin: 'https://sprintlog.example', 'Content-Type': 'application/json' } : {}),
            [ACCESS_JWT_HEADER]: jwt,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }), env);
        if (!res.ok) {
          const payload = await res.json().catch(() => ({})) as { error?: string };
          const { CloudApiError } = await import('../features/cloud/api');
          throw new CloudApiError(payload.error ?? `HTTP ${res.status}`, res.status);
        }
        return res.json() as Promise<T>;
      }
      override snapshot(): Promise<CloudSnapshot> { return this.call('/api/snapshot'); }
      override putProgram(program: Program, expectedRevision: number | null): Promise<CloudItem<Program>> {
        return this.call(`/api/programs/${encodeURIComponent(program.programId)}`, 'PUT', { expectedRevision, data: program });
      }
      override putRecord(record: DailyRecord, expectedRevision: number | null): Promise<CloudItem<DailyRecord>> {
        return this.call(
          `/api/records/${encodeURIComponent(record.programId)}/${encodeURIComponent(record.date)}`,
          'PUT',
          { expectedRevision, data: record },
        );
      }
    }
    return new WorkerCloudApi();
  }
  return { apiFor };
}

describe('P1-1: Re-importing running plan with omitted sessions retains sessions, actuals, and weekly stats', () => {
  it('retains 12/24 session, 750m actual, 5 timing records, and completed session count when re-importing JSON without 12/24', async () => {
    const dev = await createDevice('p1-1');

    // Step 1: Import full GPP-1 running program (includes 12/24 with 150m x 5 actual)
    const initialPrev = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!initialPrev.success) throw new Error('expected valid initial running');
    await dev.programs.confirmStructuredImport(initialPrev.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
    });

    // Step 2: Re-import JSON with same programId, omitting 12/24 and updating 12/31 title
    const withoutDec24 = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    withoutDec24.sessions = (withoutDec24.sessions as { date: string; title: string }[])
      .filter((s) => s.date !== '2026-12-24')
      .map((s) => (s.date === '2026-12-31' ? { ...s, title: 'Run B｜200m 重複跑（修訂）' } : s));

    const preview = await dev.programs.previewImportJson(JSON.stringify(withoutDec24));
    if (!preview.success) throw new Error('expected valid partial running');
    // Preview explicitly lists which existing session will be retained
    expect(preview.preview.diff.omittedExistingSessions).toEqual(['2026-12-24 Run B｜150m 分組節奏跑']);
    expect(preview.preview.diff.warnings.some((w) => w.includes('2026-12-24') && w.includes('保留'))).toBe(true);

    const applied = await dev.programs.confirmStructuredImport(preview.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
      allowPlanUpdate: true,
    });
    expect(applied.status).toBe('updated');
    expect(applied.retainedSessionIds).toEqual(['gpp1-run-2026-12-24']);

    // Stored program retained 12/24 alongside updated 12/31 without duplication
    const stored = await dev.repository.getProgram('gpp1-running-2026-11-30');
    expect(stored && isRunningProgram(stored) ? stored.sessions : []).toHaveLength(9);
    expect(stored && isRunningProgram(stored) ? stored.sessions.filter((s) => s.date === '2026-12-24') : []).toHaveLength(1);

    // Weekly stats for 12/24 week STILL show 750m, 5 timing records, 1 completed session (no double counting!)
    const week = getWeekRange('2026-12-24'); // 2026-12-21 .. 2026-12-27 (12/24 900m + 12/27 190m = 1090m)
    const records = await dev.repository.listDailyRecords('gpp1-running-2026-11-30', week.startDate, week.endDate);
    const stats = getWeeklyRunningStats([stored as RunningProgram], records, week);
    expect(stats.plannedSessions).toBe(2);
    expect(stats.completedSessions).toBe(1);
    expect(stats.plannedMainDistanceM).toBe(1090);
    expect(stats.actualMainDistanceM).toBe(750);
    expect(stats.timings).toEqual([expect.objectContaining({
      exerciseKey: 'tempo_150',
      distanceM: 150,
      count: 5,
      fastestSec: 21,
    })]);

    // Safety net: even if a RunningProgram lacks 12/24 in sessions (orphan historical record), weekly stats STILL count it without losing or doubling!
    const strippedProgram: RunningProgram = {
      ...(stored as RunningProgram),
      sessions: (stored as RunningProgram).sessions.filter((s) => s.date !== '2026-12-24'),
    };
    const orphanStats = getWeeklyRunningStats([strippedProgram], records, week);
    expect(orphanStats.completedSessions).toBe(1);
    expect(orphanStats.actualMainDistanceM).toBe(750);
    expect(orphanStats.plannedSessions).toBe(2);
    expect(orphanStats.plannedMainDistanceM).toBe(1090);
    expect(orphanStats.timings[0].count).toBe(5);
  });
});

describe('P1-2: Multi-exercise & segmented running actuals, validation, and unmapped safety', () => {
  it('imports partial multi-exercise actual (only 30m x 2 of 30m/40m/60m) as 60m + 2 timings without counting unfinished exercises', () => {
    const raw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const jan03 = (raw.sessions as Record<string, unknown>[]).find((s) => s.date === '2027-01-03')!;
    jan03.actual = {
      notes: '僅完成 30m 兩趟',
      exercises: [
        {
          exerciseId: 'gpp1-run-2027-01-03-14',
          sets: 1,
          reps: 2,
          distanceM: 30,
          timesSec: [4.32, 4.28],
          repRestSec: 120,
          notes: '起跑節奏順暢',
        },
      ],
    };

    const parsed = validateProgram(raw);
    expect(parsed.success).toBe(true);
    if (!parsed.success || !isRunningProgram(parsed.data)) throw new Error('expected valid running');

    const session = parsed.data.sessions.find((s) => s.date === '2027-01-03')!;
    const projected = projectRunningSession(parsed.data, session, { applySourceActual: true });

    const ex30 = projected.exercises.find((e) => e.instanceId.includes('gpp1-run-2027-01-03-14'))!;
    const ex40 = projected.exercises.find((e) => e.instanceId.includes('gpp1-run-2027-01-03-15'))!;
    const ex60 = projected.exercises.find((e) => e.instanceId.includes('gpp1-run-2027-01-03-16'))!;

    expect(ex30.completed).toBe(true);
    expect(ex30.reps).toHaveLength(2);
    expect(ex30.reps.map((r) => r.timeSec)).toEqual([4.32, 4.28]);
    expect(ex30.note).toBe('起跑節奏順暢');

    expect(ex40.completed).toBe(false);
    expect(ex40.reps.every((r) => !r.completed && r.timeSec === null)).toBe(true);
    expect(ex60.completed).toBe(false);
    expect(ex60.reps.every((r) => !r.completed && r.timeSec === null)).toBe(true);

    expect(computeRunningSessionActualDistance(projected)).toBe(60);

    const week = getWeekRange('2027-01-03');
    const stats = getWeeklyRunningStats([parsed.data], [{
      programId: parsed.data.programId,
      date: '2027-01-03',
      recordType: 'running',
      formatVersion: 2,
      exercises: [],
      runningSessions: [projected],
      updatedAt: '2027-01-03T10:00:00.000Z',
      localRevision: 1,
      syncStatus: 'dirty',
    }], week);
    expect(stats.actualMainDistanceM).toBe(60);
    expect(stats.timings).toEqual([expect.objectContaining({
      exerciseKey: 'acceleration',
      distanceM: 30,
      count: 2,
      fastestSec: 4.28,
      averageSec: 4.3,
    })]);
  });

  it('supports segmented actual via segmentReps and keeps legacy GPP-1 12/24 actual compatible', () => {
    const raw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const jan07 = (raw.sessions as Record<string, unknown>[]).find((s) => s.date === '2027-01-07')!;
    jan07.actual = {
      exercises: [
        {
          exerciseId: 'gpp1-run-2027-01-07-6',
          sets: 1,
          reps: 1,
          segmentReps: [
            {
              segments: [
                { distanceM: 300, timeSec: 54.1, restAfterSec: 60 },
                { distanceM: 100, timeSec: 16.2 },
              ],
            },
          ],
        },
      ],
    };

    const parsed = validateProgram(raw);
    expect(parsed.success).toBe(true);
    if (!parsed.success || !isRunningProgram(parsed.data)) throw new Error('expected valid running');

    // Segmented actual on 1/7 -> 400m
    const jan07Proj = projectRunningSession(parsed.data, parsed.data.sessions.find((s) => s.date === '2027-01-07')!, {
      applySourceActual: true,
    });
    expect(computeRunningSessionActualDistance(jan07Proj)).toBe(400);
    const mainSegs = jan07Proj.exercises.find((e) => e.phase === 'main')!.reps[0].segments!;
    expect(mainSegs.map((s) => s.timeSec)).toEqual([54.1, 16.2]);

    // Legacy 12/24 flat actual still produces 750m & 5 times
    const dec24Proj = projectRunningSession(parsed.data, parsed.data.sessions.find((s) => s.date === '2026-12-24')!, {
      applySourceActual: true,
    });
    expect(computeRunningSessionActualDistance(dec24Proj)).toBe(750);
    expect(dec24Proj.status).toBe('completed');
  });

  it('preserves rawActual without guessing or marking completed when actual cannot be unambiguously mapped, and rejects count mismatches', () => {
    // Ambiguous legacy flat actual on multi-main 1/3 session
    const ambiguous = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const jan03 = (ambiguous.sessions as Record<string, unknown>[]).find((s) => s.date === '2027-01-03')!;
    jan03.actual = { distanceM: 30, sets: 1, reps: 2, timesSec: [4.3, 4.2] };

    const parsed = validateProgram(ambiguous);
    expect(parsed.success).toBe(true);
    if (!parsed.success || !isRunningProgram(parsed.data)) throw new Error('expected valid');
    const projected = projectRunningSession(parsed.data, parsed.data.sessions.find((s) => s.date === '2027-01-03')!, {
      applySourceActual: true,
    });
    expect(projected.status).toBe('in_progress'); // MUST NOT auto-mark completed!
    expect(projected.rawActualUnmappedReason).toContain('exerciseId');
    expect(projected.rawActual?.timesSec).toEqual([4.3, 4.2]);
    expect(computeRunningSessionActualDistance(projected)).toBe(0);

    // Array length vs sets * reps mismatch is rejected during validation
    const badLen = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const dec24 = (badLen.sessions as Record<string, unknown>[]).find((s) => s.date === '2026-12-24')!;
    (dec24.actual as Record<string, unknown>).reps = 6; // timesSec has 5 items, sets*reps = 6
    const badRes = validateProgram(badLen);
    expect(badRes.success).toBe(false);
    if (!badRes.success) {
      expect(badRes.errors[0].path).toContain('actual.timesSec');
      expect(badRes.errors[0].reason).toContain('長度');
    }

    // Multi-exercise segmentReps length vs sets * reps mismatch is rejected
    const badSegLen = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const jan07 = (badSegLen.sessions as Record<string, unknown>[]).find((s) => s.date === '2027-01-07')!;
    jan07.actual = {
      exercises: [{
        exerciseId: 'gpp1-run-2027-01-07-6',
        sets: 2,
        reps: 1,
        segmentReps: [{ segments: [{ distanceM: 300, timeSec: 54 }] }], // length 1 != 2*1
      }],
    };
    const badSegRes = validateProgram(badSegLen);
    expect(badSegRes.success).toBe(false);
    if (!badSegRes.success) {
      expect(badSegRes.errors[0].path).toContain('segmentReps');
    }
  });
});

describe('P2-1: Declared vs computed main distance preference persists across UI, reload, backup, and cloud sync', () => {
  it('honors declared (850m) vs computed (800m) consistently without losing either value or affecting actual distance', async () => {
    const mismatchRaw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const dec31 = (mismatchRaw.sessions as Record<string, unknown>[]).find((s) => s.date === '2026-12-31')!;
    dec31.mainDistanceM = 850; // computed is 200m x 4 = 800m

    // Case A: Choose 'declared' (850m)
    const devDeclared = await createDevice('p2-1-declared');
    const prevDeclared = await devDeclared.programs.previewImportJson(JSON.stringify(mismatchRaw));
    if (!prevDeclared.success) throw new Error('expected valid');
    expect(prevDeclared.preview.distanceChecks.find((c) => c.sessionId === 'gpp1-run-2026-12-31')?.mismatch).toBe(true);

    await devDeclared.programs.confirmStructuredImport(prevDeclared.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
      mainDistanceChoices: { 'gpp1-run-2026-12-31': 'declared' },
    });

    const progDeclared = (await devDeclared.repository.getProgram('gpp1-running-2026-11-30')) as RunningProgram;
    const dec31Declared = progDeclared.sessions.find((s) => s.sessionId === 'gpp1-run-2026-12-31')!;
    expect(dec31Declared.mainDistanceM).toBe(850);
    expect(dec31Declared.mainDistanceSource).toBe('declared');
    expect(resolveSessionPlannedMainDistance(dec31Declared)).toMatchObject({
      effectiveMeters: 850,
      source: 'declared',
      declaredMeters: 850,
      computed: { kind: 'fixed', meters: 800 },
    });
    expect(computeProgramPlannedMainDistance(progDeclared)).toEqual({ kind: 'fixed', meters: 5380 });

    // Record 3 reps (600m actual) -> actual stays 600m, planned shows 850m (week 850 + 290 = 1140m)
    const dec31View = await devDeclared.training.getRunningDailyView(progDeclared.programId, '2026-12-31');
    const edited = {
      ...dec31View.sessions[0],
      status: 'completed' as const,
      exercises: dec31View.sessions[0].exercises.map((ex) => ex.phase !== 'main' ? ex : {
        ...ex,
        reps: ex.reps.map((r, i) => (i < 3 ? { ...r, completed: true, timeSec: 34 } : r)),
      }),
    };
    await devDeclared.training.saveRunningSession(progDeclared.programId, '2026-12-31', edited);

    // Verify DailyPanel and WeeklyProgressPanel both display 850m / 1140m
    const dailyRender = render(
      <DailyPanel program={progDeclared} cyclePrograms={[progDeclared]} selectedDate="2026-12-31" service={devDeclared.training} onUnsavedChange={() => undefined} />,
    );
    await waitFor(() => expect(screen.getByText(/主跑量：600 \/ 850 m/)).toBeInTheDocument());
    expect(screen.getByText(/原宣告 850 m／重算 800 m/)).toBeInTheDocument();
    dailyRender.unmount();

    const weeklyRender = render(
      <WeeklyProgressPanel program={progDeclared} cyclePrograms={[progDeclared]} selectedDate="2026-12-31" service={devDeclared.training} refreshToken={1} />,
    );
    await waitFor(() => expect(screen.getByText('600 / 1140 m')).toBeInTheDocument());
    expect(screen.getByText(/600 \/ 850 m/)).toBeInTheDocument();
    weeklyRender.unmount();

    // Verify persistence across Backup round-trip AND Worker Cloud Sync + Restore
    const backupJson = await devDeclared.backup.exportJson();
    const restoredBackupDev = await createDevice('p2-1-backup');
    const bPrev = await restoredBackupDev.backup.previewImport(backupJson);
    if ('errors' in bPrev) throw new Error(JSON.stringify(bPrev.errors));
    await restoredBackupDev.backup.applyImport(bPrev, bPrev.items.map((item) => item.key));
    const afterBackup = (await restoredBackupDev.repository.getProgram('gpp1-running-2026-11-30')) as RunningProgram;
    expect(afterBackup.sessions.find((s) => s.sessionId === 'gpp1-run-2026-12-31')?.mainDistanceSource).toBe('declared');
    expect(afterBackup.sessions.find((s) => s.sessionId === 'gpp1-run-2026-12-31')?.mainDistanceM).toBe(850);

    const cloud = createWorkerCloud();
    const syncSource = new CloudService(devDeclared.repository, devDeclared.backup, cloud.apiFor('owner@example.com'));
    await syncSource.confirmBindLocalWorkspace('owner@example.com');
    await syncSource.sync();
    const phoneDev = await createDevice('p2-1-phone');
    const phoneCloud = new CloudService(phoneDev.repository, phoneDev.backup, cloud.apiFor('owner@example.com'));
    const cPrev = await phoneCloud.previewRestore();
    await phoneCloud.applyRestore(cPrev, new Map(cPrev.backup.items.map((i) => [i.key, 'cloud' as const])));
    const afterCloud = (await phoneDev.repository.getProgram('gpp1-running-2026-11-30')) as RunningProgram;
    expect(afterCloud.sessions.find((s) => s.sessionId === 'gpp1-run-2026-12-31')?.mainDistanceSource).toBe('declared');
    expect(afterCloud.sessions.find((s) => s.sessionId === 'gpp1-run-2026-12-31')?.mainDistanceM).toBe(850);

    // Case B: Choose 'computed' (800m) -> displays 800m while STILL preserving original declared 850m!
    const devComputed = await createDevice('p2-1-computed');
    const prevComputed = await devComputed.programs.previewImportJson(JSON.stringify(mismatchRaw));
    if (!prevComputed.success) throw new Error('expected valid');
    await devComputed.programs.confirmStructuredImport(prevComputed.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
      mainDistanceChoices: { 'gpp1-run-2026-12-31': 'computed' },
    });
    const progComputed = (await devComputed.repository.getProgram('gpp1-running-2026-11-30')) as RunningProgram;
    const dec31Computed = progComputed.sessions.find((s) => s.sessionId === 'gpp1-run-2026-12-31')!;
    expect(dec31Computed.mainDistanceM).toBe(850); // original declared preserved for traceability!
    expect(dec31Computed.mainDistanceSource).toBe('computed');
    expect(resolveSessionPlannedMainDistance(dec31Computed).effectiveMeters).toBe(800);
    expect(computeProgramPlannedMainDistance(progComputed)).toEqual({ kind: 'fixed', meters: 5330 });
  });
});

describe('P2-2: Duplicate plan import honors explicit actual overwrite with snapshot while staying idempotent otherwise', () => {
  it('separates plan duplicate check from explicit actual overwrite, snapshots before overwrite, only updates confirmed items, and stays idempotent on identical re-import', async () => {
    const dev = await createDevice('p2-2');
    // Prepare JSON with TWO sessions carrying actuals (12/24 and 12/31) so we can verify selective overwrite!
    const twoActualsRaw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const dec31 = (twoActualsRaw.sessions as Record<string, unknown>[]).find((s) => s.date === '2026-12-31')!;
    dec31.actual = { distanceM: 200, sets: 1, reps: 4, timesSec: [34, 34, 34, 34], repRestSec: 150, notes: '匯入版 12/31' };

    // 1. Initial import
    const p1 = await dev.programs.previewImportJson(JSON.stringify(twoActualsRaw));
    if (!p1.success) throw new Error('expected valid');
    await dev.programs.confirmStructuredImport(p1.preview, { cycleMode: 'create_new', importSourceActuals: true });
    const checkpointsAfterFirst = (await dev.backup.listCheckpoints()).length;

    // 2. Identical re-import -> purely idempotent (no new snapshot, no dirty bump, status duplicate)
    const pIdentical = await dev.programs.previewImportJson(JSON.stringify(twoActualsRaw));
    if (!pIdentical.success) throw new Error('expected valid');
    expect(pIdentical.preview.sourceActuals.every((a) => a.alreadyImported && !a.hasConflict)).toBe(true);
    const resIdentical = await dev.programs.confirmStructuredImport(pIdentical.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
    });
    expect(resIdentical.status).toBe('duplicate');
    expect(resIdentical.checkpointId).toBeUndefined();
    expect((await dev.backup.listCheckpoints()).length).toBe(checkpointsAfterFirst);

    // 3. User edits BOTH 12/24 and 12/31 locally, and marks program synced to verify unchanged plan isn't dirtied
    const dec24Rec = (await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-24'))!;
    await dev.training.saveRunningSession('gpp1-running-2026-11-30', '2026-12-24', {
      ...dec24Rec.runningSessions![0],
      note: '使用者編輯 12/24',
      exercises: dec24Rec.runningSessions![0].exercises.map((ex) => ex.phase !== 'main' ? ex : {
        ...ex,
        reps: ex.reps.map((r, i) => (i === 0 ? { ...r, timeSec: 24.1 } : r)),
      }),
    });
    const dec31Rec = (await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-31'))!;
    await dev.training.saveRunningSession('gpp1-running-2026-11-30', '2026-12-31', {
      ...dec31Rec.runningSessions![0],
      note: '使用者編輯 12/31',
      exercises: dec31Rec.runningSessions![0].exercises.map((ex) => ex.phase !== 'main' ? ex : {
        ...ex,
        reps: ex.reps.map((r, i) => (i === 0 ? { ...r, timeSec: 32.9 } : r)),
      }),
    });

    // 4. Re-import EXACT SAME JSON with default keep_existing -> both edits preserved!
    const pConflict = await dev.programs.previewImportJson(JSON.stringify(twoActualsRaw));
    if (!pConflict.success) throw new Error('expected valid');
    expect(pConflict.preview.diff.status).toBe('unchanged'); // plan unchanged
    expect(pConflict.preview.sourceActuals.map((a) => a.hasConflict)).toEqual([true, true]);

    const resKeep = await dev.programs.confirmStructuredImport(pConflict.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
      resolveActualConflict: 'keep_existing',
    });
    expect(resKeep.status).toBe('duplicate');
    expect(resKeep.overwrittenActuals).toBe(0);
    expect(resKeep.skippedActualConflicts).toEqual(['2026-12-24', '2026-12-31']);

    // 5. Re-import EXACT SAME JSON and explicitly confirm overwrite ONLY for 12/24 (not 12/31)!
    const resOverwrite = await dev.programs.confirmStructuredImport(pConflict.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
      resolveActualConflict: 'overwrite',
      overwriteActualSessionIds: ['gpp1-run-2026-12-24'],
    });
    expect(resOverwrite.status).toBe('updated');
    expect(resOverwrite.overwrittenActuals).toBe(1);
    expect(resOverwrite.skippedActualConflicts).toEqual(['2026-12-31']);
    expect(resOverwrite.checkpointId).toBeTruthy();

    // Snapshot saved BEFORE overwrite contains user's 24.1s edit!
    const snapshotJson = await dev.backup.getCheckpoint(resOverwrite.checkpointId!);
    expect(snapshotJson).toContain('使用者編輯 12/24');

    // 12/24 was overwritten back to 25s; 12/31 user edit (32.9s) was completely untouched!
    const dec24Final = (await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-24'))!;
    expect(dec24Final.runningSessions![0].exercises.find((e) => e.phase === 'main')!.reps[0].timeSec).toBe(25);
    const dec31Final = (await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-31'))!;
    expect(dec31Final.runningSessions![0].note).toBe('使用者編輯 12/31');
    expect(dec31Final.runningSessions![0].exercises.find((e) => e.phase === 'main')!.reps[0].timeSec).toBe(32.9);
  });

  it('validates real local GPP-1 strength and running JSON files across full import/re-import/retention flow when present', async () => {
    const strengthPath = 'docs/06_課表範本/01_GPP-1_重訓課表.json';
    const runningPath = 'docs/06_課表範本/02_GPP-1_跑動課表.json';
    if (!existsSync(strengthPath) || !existsSync(runningPath)) return;

    const dev = await createDevice('real-gpp1');
    const strengthText = readFileSync(strengthPath, 'utf8');
    const runningText = readFileSync(runningPath, 'utf8');

    const sPrev = await dev.programs.previewImportJson(strengthText);
    if (!sPrev.success) throw new Error('expected valid real strength JSON');
    await dev.programs.confirmStructuredImport(sPrev.preview, { cycleMode: 'create_new' });

    const rPrev = await dev.programs.previewImportJson(runningText);
    if (!rPrev.success) throw new Error('expected valid real running JSON');
    expect(rPrev.preview.recommendedCycleId).toBe('gpp1-2026-11-30');
    await dev.programs.confirmStructuredImport(rPrev.preview, {
      cycleMode: 'join_existing',
      targetCycleId: 'gpp1-2026-11-30',
      importSourceActuals: true,
    });

    // Re-import real running JSON omitting 12/24 -> 12/24 retained + 750m + 5 timings intact
    const parsedReal = parseProgramJson(runningText);
    if (!parsedReal.success || !isRunningProgram(parsedReal.data)) throw new Error('expected running');
    const omittedReal = {
      ...JSON.parse(runningText),
      sessions: (JSON.parse(runningText).sessions as { date: string }[]).filter((s) => s.date !== '2026-12-24'),
    };
    const pOmitted = await dev.programs.previewImportJson(JSON.stringify(omittedReal));
    if (!pOmitted.success) throw new Error('expected valid');
    await dev.programs.confirmStructuredImport(pOmitted.preview, {
      cycleMode: 'join_existing',
      targetCycleId: 'gpp1-2026-11-30',
      allowPlanUpdate: true,
    });

    const week = getWeekRange('2026-12-24');
    const storedRun = (await dev.repository.getProgram('gpp1-running-2026-11-30')) as RunningProgram;
    const recs = await dev.repository.listDailyRecords('gpp1-running-2026-11-30', week.startDate, week.endDate);
    const stats = getWeeklyRunningStats([storedRun], recs, week);
    expect(stats.actualMainDistanceM).toBe(750);
    expect(stats.completedSessions).toBe(1);
    expect(stats.timings[0].count).toBe(5);
    expect((await dev.repository.getProgram(SYNTHETIC_GPP1_STRENGTH.programId))?.sessions).toHaveLength(35);
  });
});

describe('Round 2 Review P1: Merged running program re-validation blocks out-of-range shortened cycles', () => {
  it('blocks shortening endDate when retained sessions (2027-01-17) fall outside the new range and leaves existing data untouched', async () => {
    const dev = await createDevice('r2-p1-shorten-end');
    const pInit = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!pInit.success) throw new Error('expected valid initial');
    await dev.programs.confirmStructuredImport(pInit.preview, { cycleMode: 'create_new', importSourceActuals: true });

    // Mark program synced to verify failed import does NOT touch sync status or create checkpoints
    const beforeStored = (await dev.repository.listPrograms())[0];
    await dev.repository.confirmCloudProgram('owner@example.com', beforeStored.program, 1, 'fp-1');
    const checkpointsBefore = (await dev.backup.listCheckpoints()).length;
    const recordsBefore = await dev.repository.listAllDailyRecords();

    // Shorten endDate from 2027-01-17 to 2027-01-10 and omit sessions after 2027-01-10
    const shortenedRaw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    shortenedRaw.endDate = '2027-01-10';
    shortenedRaw.sessions = (shortenedRaw.sessions as { date: string }[]).filter((s) => s.date <= '2027-01-10');

    // Preview rejects with explicit conflict dates (2027-01-14 and 2027-01-17)
    const preview = await dev.programs.previewImportJson(JSON.stringify(shortenedRaw));
    expect(preview.success).toBe(false);
    if (preview.success) throw new Error('expected preview failure');
    expect(preview.errors.some((e) => e.reason.includes('2027-01-17') && e.reason.includes('2027-01-10'))).toBe(true);
    expect(preview.errors.some((e) => e.reason.includes('2027-01-14'))).toBe(true);

    // Direct repository applyProgramImport ALSO rejects with zero writes and zero status changes
    const parsedStandalone = parseProgramJson(JSON.stringify(shortenedRaw));
    if (!parsedStandalone.success) throw new Error('standalone shortened JSON itself is syntactically valid');
    await expect(
      dev.repository.applyProgramImport(parsedStandalone.data, { allowPlanUpdate: true }),
    ).rejects.toThrow(/2027-01-17/);

    const afterStored = (await dev.repository.listPrograms())[0];
    expect(afterStored.program.endDate).toBe('2027-01-17');
    expect(afterStored.program.sessions).toHaveLength(9);
    expect(afterStored.metadataSyncStatus).toBe('synced');
    expect((await dev.backup.listCheckpoints()).length).toBe(checkpointsBefore);
    expect(await dev.repository.listAllDailyRecords()).toEqual(recordsBefore);
  });

  it('blocks moving startDate forward when retained missingPlanDates, retained sessions, or existing records fall outside range', async () => {
    const dev = await createDevice('r2-p1-move-start');
    const pInit = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!pInit.success) throw new Error('expected valid initial');
    await dev.programs.confirmStructuredImport(pInit.preview, { cycleMode: 'create_new', importSourceActuals: true });

    // Also add an unplanned record on 2026-12-03 (an early missingPlanDate)
    await dev.training.addUnplannedRunningSession('gpp1-running-2026-11-30', '2026-12-03', {
      title: '早期補登跑課',
      distanceM: 300,
      timeSec: 50,
    });

    // Move startDate forward to 2026-12-22, omit missingPlanDates and 2026-12-20 session
    const movedStart = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    movedStart.startDate = '2026-12-22';
    delete movedStart.missingPlanDates;
    movedStart.sessions = (movedStart.sessions as { date: string }[]).filter((s) => s.date >= '2026-12-22');

    const preview = await dev.programs.previewImportJson(JSON.stringify(movedStart));
    expect(preview.success).toBe(false);
    if (preview.success) throw new Error('expected failure');
    expect(preview.errors.some((e) => e.reason.includes('2026-12-20'))).toBe(true);
    expect(preview.errors.some((e) => e.reason.includes('2026-12-03'))).toBe(true);

    const afterProg = await dev.repository.getProgram('gpp1-running-2026-11-30');
    expect(afterProg?.startDate).toBe('2026-11-30');
  });

  it('allows extending cycle date range while preserving retained sessions and existing records', async () => {
    const dev = await createDevice('r2-p1-extend');
    const pInit = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!pInit.success) throw new Error('expected valid initial');
    await dev.programs.confirmStructuredImport(pInit.preview, { cycleMode: 'create_new', importSourceActuals: true });

    // Extend endDate from 2027-01-17 to 2027-01-31 and omit 12/24 -> should succeed and retain 12/24
    const extendedRaw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    extendedRaw.endDate = '2027-01-31';
    extendedRaw.sessions = (extendedRaw.sessions as { date: string }[]).filter((s) => s.date !== '2026-12-24');

    const preview = await dev.programs.previewImportJson(JSON.stringify(extendedRaw));
    expect(preview.success).toBe(true);
    if (!preview.success) throw new Error('expected valid extended cycle');
    const applied = await dev.programs.confirmStructuredImport(preview.preview, {
      cycleMode: 'create_new',
      allowPlanUpdate: true,
    });
    expect(applied.status).toBe('updated');
    expect(applied.retainedSessionIds).toEqual(['gpp1-run-2026-12-24']);

    const stored = (await dev.repository.getProgram('gpp1-running-2026-11-30')) as RunningProgram;
    expect(stored.endDate).toBe('2027-01-31');
    expect(stored.sessions).toHaveLength(9);
  });
});

describe('Round 2 Review P2: Historical Plan Snapshot stays frozen and consistent when Current Plan is revised', () => {
  it('freezes completed 12/24 snapshot at 900m (2 sets, rev 1) and actual 750m while Current Plan updates to 1,350m (3 sets, rev 2), and applies new plan to unstarted sessions', async () => {
    const dev = await createDevice('r2-p2-snapshot');
    const pInit = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!pInit.success) throw new Error('expected valid');
    await dev.programs.confirmStructuredImport(pInit.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
    });

    // Open 12/31 daily view WITHOUT editing (unstarted session must NOT lock old plan!)
    const unstartedBefore = await dev.training.getRunningDailyView('gpp1-running-2026-11-30', '2026-12-31');
    expect(unstartedBefore.record).toBeNull();
    expect(unstartedBefore.sessions[0].plannedMainDistanceM).toBe(800);

    // Revise plan:
    // - 12/24 (already completed with 750m actual): change from 2 sets x 3 x 150m (900m) -> 3 sets x 3 x 150m (1,350m)
    // - 12/31 (not started): change from 1 x 4 x 200m (800m) -> 1 x 5 x 200m (1,000m)
    const revisedRaw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const dec24Raw = (revisedRaw.sessions as Record<string, unknown>[]).find((s) => s.date === '2026-12-24')!;
    dec24Raw.mainDistanceM = 1350;
    const dec24MainRaw = (dec24Raw.exercises as Record<string, unknown>[]).find((e) => e.phase === 'main')!;
    ((dec24MainRaw.plannedGroups as Record<string, unknown>[])[0]).sets = 3;

    const dec31Raw = (revisedRaw.sessions as Record<string, unknown>[]).find((s) => s.date === '2026-12-31')!;
    dec31Raw.mainDistanceM = 1000;
    const dec31MainRaw = (dec31Raw.exercises as Record<string, unknown>[]).find((e) => e.phase === 'main')!;
    ((dec31MainRaw.plannedGroups as Record<string, unknown>[])[0]).reps = 5;

    const revPreview = await dev.programs.previewImportJson(JSON.stringify(revisedRaw));
    if (!revPreview.success) throw new Error('expected valid revision');
    await dev.programs.confirmStructuredImport(revPreview.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
      allowPlanUpdate: true,
      resolveActualConflict: 'keep_existing',
    });

    // 1. Current Plan updated cleanly to planRevision 2, 12/24 = 1,350m (3 sets), 12/31 = 1,000m (5 reps)
    const currentPlan = (await dev.repository.getProgram('gpp1-running-2026-11-30')) as RunningProgram;
    expect(currentPlan.planRevision).toBe(2);
    const currentDec24 = currentPlan.sessions.find((s) => s.date === '2026-12-24')!;
    expect(resolveSessionPlannedMainDistance(currentDec24).effectiveMeters).toBe(1350);
    expect(currentDec24.exercises.find((e) => e.phase === 'main')!.plannedGroups[0].sets).toBe(3);

    // 2. Historical Record for 12/24 stays 100% internally consistent:
    //    planRevision: 1, plannedGroupsSnapshot: 2 sets, plannedMainDistanceM: 900m, actual: 750m!
    const dec24Rec = (await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-24'))!;
    const dec24Snap = dec24Rec.runningSessions![0];
    expect(dec24Snap.planRevision).toBe(1);
    expect(dec24Snap.plannedMainDistanceM).toBe(900);
    expect(dec24Snap.plannedMainDistanceSource).toBe('computed');
    expect(dec24Snap.exercises.find((e) => e.phase === 'main')!.plannedGroupsSnapshot![0].sets).toBe(2);
    expect(computeRunningSessionActualDistance(dec24Snap)).toBe(750);

    // 3. Historical weekly stats for 12/24 week use 900m snapshot (+ 12/27 190m = 1,090m), NOT distorted to 1,540m!
    const dec24Week = getWeekRange('2026-12-24');
    const dec24WeekRecs = await dev.repository.listDailyRecords(currentPlan.programId, dec24Week.startDate, dec24Week.endDate);
    const dec24WeekStats = getWeeklyRunningStats([currentPlan], dec24WeekRecs, dec24Week);
    expect(dec24WeekStats.plannedMainDistanceM).toBe(1090);
    expect(dec24WeekStats.actualMainDistanceM).toBe(750);
    expect(dec24WeekStats.completedSessions).toBe(1);

    // 4. Unstarted 12/31 session immediately receives updated Current Plan (planRevision 2, 5 reps, 1,000m)
    const unstartedAfter = await dev.training.getRunningDailyView('gpp1-running-2026-11-30', '2026-12-31');
    expect(unstartedAfter.sessions[0].planRevision).toBe(2);
    expect(unstartedAfter.sessions[0].plannedMainDistanceM).toBe(1000);
    expect(unstartedAfter.sessions[0].exercises.find((e) => e.phase === 'main')!.reps).toHaveLength(5);

    const dec31Week = getWeekRange('2026-12-31');
    const dec31WeekStats = getWeeklyRunningStats([currentPlan], [], dec31Week);
    expect(dec31WeekStats.plannedMainDistanceM).toBe(1290); // 1000m + 290m

    // 5. DailyPanel on 12/24 shows historical snapshot 750 / 900 m with traceability to updated Current Plan 1350 m
    const dailyView = render(
      <DailyPanel program={currentPlan} cyclePrograms={[currentPlan]} selectedDate="2026-12-24" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    await waitFor(() => expect(screen.getByText(/主跑量：750 \/ 900 m/)).toBeInTheDocument());
    expect(screen.getByText(/目前課表已更新為 1350 m/)).toBeInTheDocument();
    dailyView.unmount();

    // 6. Backup restore AND Worker Cloud Sync preserve exact historical snapshot + updated current plan!
    const backupJson = await dev.backup.exportJson();
    const backupTarget = await createDevice('r2-p2-backup');
    const bPrev = await backupTarget.backup.previewImport(backupJson);
    if ('errors' in bPrev) throw new Error(JSON.stringify(bPrev.errors));
    await backupTarget.backup.applyImport(bPrev, bPrev.items.map((i) => i.key));
    const backupDec24 = (await backupTarget.repository.getDailyRecord(currentPlan.programId, '2026-12-24'))!.runningSessions![0];
    expect(backupDec24.planRevision).toBe(1);
    expect(backupDec24.plannedMainDistanceM).toBe(900);
    expect(backupDec24.exercises.find((e) => e.phase === 'main')!.plannedGroupsSnapshot![0].sets).toBe(2);
    expect(computeRunningSessionActualDistance(backupDec24)).toBe(750);
    const backupPlan = (await backupTarget.repository.getProgram(currentPlan.programId)) as RunningProgram;
    expect(resolveSessionPlannedMainDistance(backupPlan.sessions.find((s) => s.date === '2026-12-24')!).effectiveMeters).toBe(1350);

    const cloud = createWorkerCloud();
    const srcCloud = new CloudService(dev.repository, dev.backup, cloud.apiFor('owner@example.com'));
    await srcCloud.confirmBindLocalWorkspace('owner@example.com');
    await srcCloud.sync();
    const phone = await createDevice('r2-p2-phone');
    const phoneCloud = new CloudService(phone.repository, phone.backup, cloud.apiFor('owner@example.com'));
    const cPrev = await phoneCloud.previewRestore();
    await phoneCloud.applyRestore(cPrev, new Map(cPrev.backup.items.map((i) => [i.key, 'cloud' as const])));
    const cloudDec24 = (await phone.repository.getDailyRecord(currentPlan.programId, '2026-12-24'))!.runningSessions![0];
    expect(cloudDec24.planRevision).toBe(1);
    expect(cloudDec24.plannedMainDistanceM).toBe(900);
    expect(cloudDec24.exercises.find((e) => e.phase === 'main')!.plannedGroupsSnapshot![0].sets).toBe(2);
    expect(computeRunningSessionActualDistance(cloudDec24)).toBe(750);
    const cloudPlan = (await phone.repository.getProgram(currentPlan.programId)) as RunningProgram;
    expect(resolveSessionPlannedMainDistance(cloudPlan.sessions.find((s) => s.date === '2026-12-24')!).effectiveMeters).toBe(1350);
  });
});

describe('Phase 0: Running cross-date duplicate import prevention (same-week and cross-week)', () => {
  it('blocks cross-week and same-week date moves for sessions with existing actuals (with or without incoming actual) and prevents duplicate 750m stats', async () => {
    const dev = await createDevice('phase0-cross-date');
    const pInit = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!pInit.success) throw new Error('expected valid');
    await dev.programs.confirmStructuredImport(pInit.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
    });

    // Cross-week move: 12/24 -> 12/28 keeping same sessionId and actual -> MUST block!
    const crossWeekRaw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const dec24Cross = (crossWeekRaw.sessions as Record<string, unknown>[]).find((s) => s.sessionId === 'gpp1-run-2026-12-24')!;
    dec24Cross.date = '2026-12-28';

    const crossPrev = await dev.programs.previewImportJson(JSON.stringify(crossWeekRaw));
    expect(crossPrev.success).toBe(false);
    if (crossPrev.success) throw new Error('expected cross-week date move to be blocked');
    expect(crossPrev.errors.some((e) => e.reason.includes('2026-12-24') && e.reason.includes('2026-12-28'))).toBe(true);

    const parsedCross = parseProgramJson(JSON.stringify(crossWeekRaw));
    if (!parsedCross.success) throw new Error('standalone JSON valid');
    await expect(
      dev.repository.applyProgramImport(parsedCross.data, { allowPlanUpdate: true, importSourceActuals: true }),
    ).rejects.toThrow(/2026-12-24/);

    // Same-week move WITHOUT incoming actual: 12/24 -> 12/26 -> MUST also block to avoid orphaned/mismatched stats!
    const sameWeekNoActualRaw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const dec24Same = (sameWeekNoActualRaw.sessions as Record<string, unknown>[]).find((s) => s.sessionId === 'gpp1-run-2026-12-24')!;
    dec24Same.date = '2026-12-26';
    delete dec24Same.actual;

    const samePrev = await dev.programs.previewImportJson(JSON.stringify(sameWeekNoActualRaw));
    expect(samePrev.success).toBe(false);
    if (samePrev.success) throw new Error('expected same-week date move without actual to be blocked');
    expect(samePrev.errors.some((e) => e.reason.includes('2026-12-24') && e.reason.includes('2026-12-26'))).toBe(true);

    // Verify 12/24 still has 750m and 12/28 / 12/26 have ZERO records!
    expect(await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-28')).toBeNull();
    expect(await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-26')).toBeNull();
    const dec24Rec = await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-24');
    expect(computeRunningSessionActualDistance(dec24Rec!.runningSessions![0])).toBe(750);
  });

  it('allows moving an unstarted or empty-draft session to another date cleanly without duplicating drafts', async () => {
    const dev = await createDevice('phase0-unstarted-move');
    const pInit = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!pInit.success) throw new Error('expected valid');
    await dev.programs.confirmStructuredImport(pInit.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
    });

    // Save an empty (0 completed, no note) draft on 12/31 to verify empty drafts are cleaned up on move
    const viewDec31 = await dev.training.getRunningDailyView('gpp1-running-2026-11-30', '2026-12-31');
    await dev.training.saveRunningSession('gpp1-running-2026-11-30', '2026-12-31', viewDec31.sessions[0]);
    expect(await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-31')).not.toBeNull();

    // Move unstarted 12/31 session to 2027-01-01 -> allowed!
    const movedRaw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const dec31 = (movedRaw.sessions as Record<string, unknown>[]).find((s) => s.sessionId === 'gpp1-run-2026-12-31')!;
    dec31.date = '2027-01-01';

    const preview = await dev.programs.previewImportJson(JSON.stringify(movedRaw));
    expect(preview.success).toBe(true);
    if (!preview.success) throw new Error('expected unstarted move to succeed');
    await dev.programs.confirmStructuredImport(preview.preview, {
      cycleMode: 'create_new',
      allowPlanUpdate: true,
    });

    const updatedPlan = (await dev.repository.getProgram('gpp1-running-2026-11-30')) as RunningProgram;
    expect(updatedPlan.sessions.find((s) => s.sessionId === 'gpp1-run-2026-12-31')?.date).toBe('2027-01-01');
    // Empty draft on old date 12/31 was cleanly removed!
    expect(await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-31')).toBeNull();
  });
});

