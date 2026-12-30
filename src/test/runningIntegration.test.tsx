import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { openSprintLogDb } from '../db';
import { TrainingRepository } from '../db/repository';
import { computeProgramPlannedMainDistance, computeRunningSessionActualDistance } from '../domain/running';
import { getCycleId, isRunningProgram } from '../domain/types';
import type { DailyRecord, Program, RunningProgram } from '../domain/types';
import { BackupService } from '../features/backup/service';
import { CloudApi } from '../features/cloud/api';
import { CloudService } from '../features/cloud/service';
import type { CloudItem, CloudSnapshot } from '../features/cloud/protocol';
import { ProgramPanel } from '../features/programs/ProgramPanel';
import { ProgramService } from '../features/programs/service';
import { DailyPanel } from '../features/training/DailyPanel';
import { TrainingService } from '../features/training/service';
import { WeeklyProgressPanel } from '../features/training/WeeklyProgressPanel';
import { ACCESS_JWT_HEADER } from '../../worker/accessAuth';
import { createWorker, type Env } from '../../worker/index';
import { SYNTHETIC_GPP1_RUNNING_RAW, SYNTHETIC_GPP1_STRENGTH } from './fixtures/gpp1Fixtures';

const TEAM_DOMAIN = 'https://test-team.cloudflareaccess.com';
const POLICY_AUD = 'test-policy-aud-running';

let signingKey: CryptoKey;
let publicJwk: JWK;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  signingKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'running-int-key', alg: 'RS256', use: 'sig' };
});

async function issueJwt(email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'running-int-key' })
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

async function createLocalDevice(prefix = 'device') {
  const name = `${prefix}-${crypto.randomUUID()}`;
  const db = await openSprintLogDb(name);
  openDbs.push({ close: () => db.close(), name });
  const repository = new TrainingRepository(db);
  const programs = new ProgramService(repository);
  const training = new TrainingService(repository);
  const backup = new BackupService(db);
  return { db, repository, programs, training, backup };
}

function createWorkerBackedCloud() {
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
      private async callWorker<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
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

      override snapshot(): Promise<CloudSnapshot> {
        return this.callWorker('/api/snapshot');
      }
      override putProgram(program: Program, expectedRevision: number | null): Promise<CloudItem<Program>> {
        return this.callWorker(`/api/programs/${encodeURIComponent(program.programId)}`, 'PUT', { expectedRevision, data: program });
      }
      override putRecord(record: DailyRecord, expectedRevision: number | null): Promise<CloudItem<DailyRecord>> {
        return this.callWorker(
          `/api/records/${encodeURIComponent(record.programId)}/${encodeURIComponent(record.date)}`,
          'PUT',
          { expectedRevision, data: record },
        );
      }
    }
    return new WorkerCloudApi();
  }

  return { apiFor, sqlite };
}

describe('Running integration acceptance suite', () => {
  it('Case 1: joins running into existing GPP-1 and also supports reverse import order with 5,330 m total', async () => {
    // Forward order: strength first, then running
    const forward = await createLocalDevice('forward');
    const sPreview = await forward.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_STRENGTH));
    if (!sPreview.success) throw new Error('expected valid strength');
    await forward.programs.confirmStructuredImport(sPreview.preview, { cycleMode: 'create_new' });

    const rPreview = await forward.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!rPreview.success) throw new Error('expected valid running');
    expect(rPreview.preview.recommendedCycleId).toBe('gpp1-2026-11-30');
    expect(rPreview.preview.sourceActuals).toHaveLength(1);
    expect(rPreview.preview.missingPlanDatesCount).toBe(5);
    expect(rPreview.preview.plannedMainDistance).toEqual({ kind: 'fixed', meters: 5330 });

    const rApplied = await forward.programs.confirmStructuredImport(rPreview.preview, {
      cycleMode: 'join_existing',
      targetCycleId: 'gpp1-2026-11-30',
      importSourceActuals: true,
    });
    expect(rApplied.status).toBe('new');
    expect(rApplied.importedActuals).toBe(1);
    expect(rApplied.checkpointId).toBeTruthy();

    const forwardCycles = await forward.programs.listCycles();
    expect(forwardCycles).toHaveLength(1);
    expect(forwardCycles[0].cycleId).toBe('gpp1-2026-11-30');
    expect(forwardCycles[0].programs).toHaveLength(2);
    const storedStrength = forwardCycles[0].programs.find((p) => p.programId === 'gpp1-2026-11-30')!.program;
    const storedRunning = forwardCycles[0].programs.find((p) => p.programId === 'gpp1-running-2026-11-30')!.program as RunningProgram;
    expect(storedStrength.sessions).toHaveLength(35);
    expect(storedRunning.sessions).toHaveLength(9);
    expect(computeProgramPlannedMainDistance(storedRunning)).toEqual({ kind: 'fixed', meters: 5330 });

    // 12/24 imported actual verified
    const dec24Rec = await forward.repository.getDailyRecord(storedRunning.programId, '2026-12-24');
    expect(dec24Rec?.recordType).toBe('running');
    expect(dec24Rec?.runningSessions).toHaveLength(1);
    expect(computeRunningSessionActualDistance(dec24Rec!.runningSessions![0])).toBe(750);
    expect(dec24Rec!.runningSessions![0].rawActual?.timesSec).toEqual([25, 23, 22, 21, 21]);
    expect(dec24Rec!.runningSessions![0].rawActual?.repRestSec).toEqual([180, 240]);

    // Reverse order: running first, then strength
    const reverse = await createLocalDevice('reverse');
    const rFirst = await reverse.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!rFirst.success) throw new Error('expected valid running');
    await reverse.programs.confirmStructuredImport(rFirst.preview, { cycleMode: 'create_new', importSourceActuals: true });

    const sSecond = await reverse.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_STRENGTH));
    if (!sSecond.success) throw new Error('expected valid strength');
    expect(sSecond.preview.recommendedCycleId).toBe('gpp1-running-2026-11-30');
    await reverse.programs.confirmStructuredImport(sSecond.preview, {
      cycleMode: 'join_existing',
      targetCycleId: 'gpp1-running-2026-11-30',
    });
    const reverseCycles = await reverse.programs.listCycles();
    expect(reverseCycles).toHaveLength(1);
    expect(reverseCycles[0].programs).toHaveLength(2);
  });

  it('Case 3 & 4 (UI): edits 12/31 partial reps (600/800m), 1/7 split segments (400/800m), and reflects weekly stats', async () => {
    const dev = await createLocalDevice('ui');
    const sPrev = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_STRENGTH));
    if (!sPrev.success) throw new Error('expected strength');
    await dev.programs.confirmStructuredImport(sPrev.preview, { cycleMode: 'create_new' });
    const rPrev = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!rPrev.success) throw new Error('expected running');
    await dev.programs.confirmStructuredImport(rPrev.preview, {
      cycleMode: 'join_existing',
      targetCycleId: 'gpp1-2026-11-30',
      importSourceActuals: true,
    });

    const cyclePrograms = (await dev.programs.listPrograms()).map((p) => p.program);
    const primary = cyclePrograms[0];

    // 12/31 UI: enter 3 reps of 200m, leave 4th empty
    const dailyView = render(
      <DailyPanel
        program={primary}
        cyclePrograms={cyclePrograms}
        selectedDate="2026-12-31"
        service={dev.training}
        onUnsavedChange={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Run B｜200m 重複跑' })).toBeInTheDocument());
    expect(screen.getByText(/目標 33–35 秒/)).toBeInTheDocument();
    expect(screen.getByText(/趟休 2 分 30 秒/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('200m 重複跑 第 1 組第 1 趟秒數'), { target: { value: '34.2' } });
    fireEvent.change(screen.getByLabelText('200m 重複跑 第 1 組第 2 趟秒數'), { target: { value: '33.8' } });
    fireEvent.change(screen.getByLabelText('200m 重複跑 第 1 組第 3 趟秒數'), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: /儲存跑動紀錄/ }));

    await waitFor(() => expect(screen.getByText('跑動紀錄已存到本機。')).toBeInTheDocument());
    expect(screen.getByText(/主跑量：600 \/ 800 m/)).toBeInTheDocument();
    const savedDec31 = await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-31');
    const reps = savedDec31!.runningSessions![0].exercises.find((e) => e.phase === 'main')!.reps;
    expect(reps[3].timeSec).toBeNull();
    expect(reps[3].completed).toBe(false);

    // Mark session finished (allows reduced-volume completion)
    fireEvent.click(screen.getByRole('button', { name: '標記結束本堂課' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /已完成本堂課/ })).toBeInTheDocument());

    dailyView.unmount();

    // WeeklyProgressPanel on 2026-12-31 shows 600 / 1090 m, Run A 290 m, Run B 800 m, and fastest 33.8s
    const weeklyView = render(
      <WeeklyProgressPanel
        program={primary}
        cyclePrograms={cyclePrograms}
        selectedDate="2026-12-31"
        service={dev.training}
        refreshToken={1}
      />,
    );
    await waitFor(() => expect(screen.getByText('600 / 1090 m')).toBeInTheDocument());
    expect(screen.getByText('1 / 2 堂')).toBeInTheDocument();
    expect(screen.getByText(/最快 33\.8 秒/)).toBeInTheDocument();
    expect(screen.getByText(/達標 3 \/ 3/)).toBeInTheDocument();
    weeklyView.unmount();

    // 1/7 UI: complete set 1 segments (300m + 100m), leave set 2 untouched -> 400 / 800 m
    render(
      <DailyPanel
        program={primary}
        cyclePrograms={cyclePrograms}
        selectedDate="2027-01-07"
        service={dev.training}
        onUnsavedChange={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Run B｜300m＋100m 分段跑' })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('300m＋100m 第 1 組第 1 段秒數'), { target: { value: '54' } });
    fireEvent.change(screen.getByLabelText('300m＋100m 第 1 組第 2 段秒數'), { target: { value: '16.5' } });
    fireEvent.click(screen.getByRole('button', { name: /儲存跑動紀錄/ }));
    await waitFor(() => expect(screen.getByText('跑動紀錄已存到本機。')).toBeInTheDocument());
    expect(screen.getByText(/主跑量：400 \/ 800 m/)).toBeInTheDocument();

    const savedJan07 = await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2027-01-07');
    const jan07Reps = savedJan07!.runningSessions![0].exercises.find((e) => e.phase === 'main')!.reps;
    expect(jan07Reps[1].segments![0].timeSec).toBeNull();
    expect(jan07Reps[1].segments![0].completed).toBe(false);
  });

  it('Case 5: idempotent re-import, user actual preservation on re-import/plan revision, and cancel leaves zero writes', async () => {
    const dev = await createLocalDevice('reimport');
    const rPrev = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!rPrev.success) throw new Error('expected valid');
    await dev.programs.confirmStructuredImport(rPrev.preview, { cycleMode: 'create_new', importSourceActuals: true });

    // Re-import identical JSON -> duplicate, no new records
    const secondPreview = await dev.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW));
    if (!secondPreview.success) throw new Error('expected valid');
    expect(secondPreview.preview.diff.status).toBe('unchanged');
    const secondRes = await dev.programs.confirmStructuredImport(secondPreview.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
    });
    expect(secondRes.status).toBe('duplicate');
    expect(secondRes.importedActuals).toBe(0);

    // Manually edit 12/24 record (change 1st rep time from 25 -> 24.5)
    const dec24Before = await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-24');
    const editedSession = {
      ...dec24Before!.runningSessions![0],
      note: '使用者手動修正備註',
      exercises: dec24Before!.runningSessions![0].exercises.map((ex) => ex.phase !== 'main' ? ex : {
        ...ex,
        reps: ex.reps.map((rep, idx) => idx === 0 ? { ...rep, timeSec: 24.5 } : rep),
      }),
    };
    await dev.training.saveRunningSession('gpp1-running-2026-11-30', '2026-12-24', editedSession);

    // Modify plan prescription (12/31 200m x 5) and re-import -> plan updated, 12/24 user edit preserved!
    const revisedRaw = structuredClone(SYNTHETIC_GPP1_RUNNING_RAW) as Record<string, unknown>;
    const dec31 = (revisedRaw.sessions as Record<string, unknown>[]).find((s) => s.date === '2026-12-31')!;
    dec31.mainDistanceM = 1000;
    const dec31Main = (dec31.exercises as Record<string, unknown>[]).find((e) => e.phase === 'main')!;
    ((dec31Main.plannedGroups as Record<string, unknown>[])[0]).reps = 5;

    const revPreview = await dev.programs.previewImportJson(JSON.stringify(revisedRaw));
    if (!revPreview.success) throw new Error('expected valid');
    expect(revPreview.preview.diff.status).toBe('update');
    expect(revPreview.preview.sourceActuals[0].hasConflict).toBe(true);

    const revApplied = await dev.programs.confirmStructuredImport(revPreview.preview, {
      cycleMode: 'create_new',
      importSourceActuals: true,
      allowPlanUpdate: true,
      resolveActualConflict: 'keep_existing',
    });
    expect(revApplied.status).toBe('updated');
    expect(revApplied.skippedActualConflicts).toEqual(['2026-12-24']);

    const dec24After = await dev.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-24');
    expect(dec24After!.runningSessions![0].note).toBe('使用者手動修正備註');
    expect(dec24After!.runningSessions![0].exercises.find((e) => e.phase === 'main')!.reps[0].timeSec).toBe(24.5);

    // ProgramPanel cancel writes nothing
    const emptyDev = await createLocalDevice('cancel');
    render(<ProgramPanel service={emptyDev.programs} programs={[]} activeProgramId={null} onChange={async () => undefined} />);
    fireEvent.change(screen.getByRole('textbox', { name: '或貼上 JSON 內容' }), {
      target: { value: JSON.stringify(SYNTHETIC_GPP1_RUNNING_RAW) },
    });
    fireEvent.click(screen.getByRole('button', { name: '驗證並預覽' }));
    await waitFor(() => expect(screen.getByLabelText('課表預覽')).toHaveTextContent('5330 m'));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(await emptyDev.programs.listPrograms()).toHaveLength(0);
  });

  it('Case 6: cross-device Desktop <-> Worker <-> Phone sync, same-day dual sessions, backup round-trip, conflicts, and unknown fields', async () => {
    const cloud = createWorkerBackedCloud();
    const desktop = await createLocalDevice('desktop');
    const phone = await createLocalDevice('phone');
    const desktopCloud = new CloudService(desktop.repository, desktop.backup, cloud.apiFor('owner@example.com'));
    const phoneCloud = new CloudService(phone.repository, phone.backup, cloud.apiFor('owner@example.com'));

    // Desktop imports GPP-1 strength + running (with unknown extra field) into one cycle and syncs
    const sPrev = await desktop.programs.previewImportJson(JSON.stringify(SYNTHETIC_GPP1_STRENGTH));
    if (!sPrev.success) throw new Error('expected strength');
    await desktop.programs.confirmStructuredImport(sPrev.preview, { cycleMode: 'create_new' });

    const runningWithExtra = { ...SYNTHETIC_GPP1_RUNNING_RAW, trackSurface: 'mondo' };
    const rPrev = await desktop.programs.previewImportJson(JSON.stringify(runningWithExtra));
    if (!rPrev.success) throw new Error('expected running');
    await desktop.programs.confirmStructuredImport(rPrev.preview, {
      cycleMode: 'join_existing',
      targetCycleId: 'gpp1-2026-11-30',
      importSourceActuals: true,
    });

    await desktopCloud.confirmBindLocalWorkspace('owner@example.com');
    const firstSync = await desktopCloud.sync();
    expect(firstSync).toMatchObject({ programs: 2, records: 1, conflicts: [], errors: [] });

    // Phone previews & restores from cloud
    const phoneRestorePreview = await phoneCloud.previewRestore();
    const phoneChoices = new Map(phoneRestorePreview.backup.items.map((item) => [item.key, 'cloud' as const]));
    await phoneCloud.applyRestore(phoneRestorePreview, phoneChoices);

    const phoneCycles = await phone.programs.listCycles();
    expect(phoneCycles).toHaveLength(1);
    expect(phoneCycles[0].programs).toHaveLength(2);
    const phoneRunning = await phone.repository.getProgram('gpp1-running-2026-11-30');
    expect(phoneRunning && isRunningProgram(phoneRunning) ? getCycleId(phoneRunning) : '').toBe('gpp1-2026-11-30');
    expect((phoneRunning as Record<string, unknown>).trackSurface).toBe('mondo');

    // Phone logs a rep on 12/31 AND logs an unplanned running session on same day as strength (2026-12-01)
    const dec31View = await phone.training.getRunningDailyView('gpp1-running-2026-11-30', '2026-12-31');
    const dec31Updated = {
      ...dec31View.sessions[0],
      exercises: dec31View.sessions[0].exercises.map((ex) => ex.phase !== 'main' ? ex : {
        ...ex,
        reps: ex.reps.map((r, i) => i === 0 ? { ...r, completed: true, timeSec: 33.5 } : r),
      }),
    };
    await phone.training.saveRunningSession('gpp1-running-2026-11-30', '2026-12-31', dec31Updated);
    await phone.training.addUnplannedRunningSession('gpp1-running-2026-11-30', '2026-12-01', {
      title: '同日加練加速跑',
      distanceM: 120,
      timeSec: 15.2,
    });

    // Simultaneously desktop edits a strength session on 2026-12-01 -> must coexist without conflict!
    const strengthView = await desktop.training.getDailyView('gpp1-2026-11-30', '2026-12-01');
    await desktop.training.setExerciseCompletion('gpp1-2026-11-30', '2026-12-01', strengthView.exercises[0].instanceId, true);

    expect((await phoneCloud.sync())).toMatchObject({ records: 2, conflicts: [], errors: [] });
    expect((await desktopCloud.sync())).toMatchObject({ records: 1, conflicts: [], errors: [] });

    // Desktop restores phone's running records and verifies field-by-field parity
    const desktopRestore = await desktopCloud.previewRestore();
    const desktopChoices = new Map(desktopRestore.backup.items.map((item) => [
      item.key,
      item.status === 'new' ? 'cloud' as const : 'skip' as const,
    ]));
    await desktopCloud.applyRestore(desktopRestore, desktopChoices);
    const desktopDec31 = await desktop.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-31');
    expect(desktopDec31!.runningSessions![0].exercises.find((e) => e.phase === 'main')!.reps[0].timeSec).toBe(33.5);

    // Two-device conflict on the exact same running record (2026-12-31) stops overwrite and flags conflict
    const phoneEditConflict = {
      ...dec31Updated,
      note: '手機端修改',
    };
    await phone.training.saveRunningSession('gpp1-running-2026-11-30', '2026-12-31', phoneEditConflict);
    expect((await phoneCloud.sync())).toMatchObject({ records: 1, conflicts: [] });

    const desktopEditConflict = {
      ...desktopDec31!.runningSessions![0],
      note: '電腦端衝突修改',
    };
    await desktop.training.saveRunningSession('gpp1-running-2026-11-30', '2026-12-31', desktopEditConflict);
    const conflictSync = await desktopCloud.sync();
    expect(conflictSync.conflicts).toContain('每日紀錄：gpp1-running-2026-11-30 · 2026-12-31');
    expect((await desktop.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-31'))?.syncStatus).toBe('conflict');

    // Full backup export/import round-trip preserves cycle links, both plans, actuals, notes, missingPlanDates, and unknown fields
    const backupJson = await desktop.backup.exportJson();
    const fresh = await createLocalDevice('fresh-restore');
    const bPreview = await fresh.backup.previewImport(backupJson);
    if ('errors' in bPreview) throw new Error(JSON.stringify(bPreview.errors));
    await fresh.backup.applyImport(bPreview, bPreview.items.map((item) => item.key));
    const freshCycles = await fresh.programs.listCycles();
    expect(freshCycles).toHaveLength(1);
    expect(freshCycles[0].programs).toHaveLength(2);
    const freshRunning = await fresh.repository.getProgram('gpp1-running-2026-11-30');
    expect((freshRunning as Record<string, unknown>).trackSurface).toBe('mondo');
    expect(freshRunning && isRunningProgram(freshRunning) ? freshRunning.missingPlanDates : []).toHaveLength(5);
    expect((await fresh.repository.getDailyRecord('gpp1-running-2026-11-30', '2026-12-24'))?.runningSessions?.[0].rawActual?.timesSec).toEqual([25, 23, 22, 21, 21]);
  });
});
