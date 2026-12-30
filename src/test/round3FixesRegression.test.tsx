import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { DEFAULT_DATABASE_NAME, openSprintLogDb } from '../db';
import { TrainingRepository } from '../db/repository';
import { plannedInstanceId } from '../domain/programs';
import type {
  DailyRecord,
  ExerciseDefinition,
  ExerciseKeyMapping,
  Program,
  StrengthProgram,
} from '../domain/types';
import { BackupService } from '../features/backup/service';
import { CloudApi, CloudApiError, type CloudIdentity } from '../features/cloud/api';
import { CloudService } from '../features/cloud/service';
import type { CloudItem, CloudSnapshot } from '../features/cloud/protocol';
import { DailyPanel } from '../features/training/DailyPanel';
import { TrainingService } from '../features/training/service';
import { ACCESS_JWT_HEADER } from '../../worker/accessAuth';
import { createWorker, type Env } from '../../worker/index';

const TEAM_DOMAIN = 'https://test-team.cloudflareaccess.com';
const POLICY_AUD = 'test-policy-aud-round3';

let signingKey: CryptoKey;
let publicJwk: JWK;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  signingKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'round3-key', alg: 'RS256', use: 'sig' };
});

async function issueJwt(email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'round3-key' })
    .setIssuedAt()
    .setIssuer(TEAM_DOMAIN)
    .setAudience(POLICY_AUD)
    .setExpirationTime('10m')
    .sign(signingKey);
}

const openDbs: { close(): void; name: string }[] = [];
const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');

function setNavigatorOnline(value: boolean) {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => value,
  });
}

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  if (originalOnLineDescriptor) {
    Object.defineProperty(window.navigator, 'onLine', originalOnLineDescriptor);
  } else {
    setNavigatorOnline(true);
  }
  const entries = openDbs.splice(0);
  for (const entry of entries) entry.close();
  for (const name of new Set([...entries.map((entry) => entry.name), DEFAULT_DATABASE_NAME])) {
    await deleteDB(name);
  }
});

async function createDevice(prefix = 'r3-dev', exactName?: string) {
  const name = exactName ?? `${prefix}-${crypto.randomUUID()}`;
  const db = await openSprintLogDb(name);
  openDbs.push({ close: () => db.close(), name });
  const repository = new TrainingRepository(db);
  const training = new TrainingService(repository);
  const backup = new BackupService(db);
  return { name, db, repository, training, backup };
}

const benchProgram: StrengthProgram = {
  schemaVersion: 1,
  programId: 'alice-secret-plan',
  name: '愛麗絲私密週期',
  goal: '力量與肌肥大',
  startDate: '2026-12-01',
  endDate: '2026-12-14',
  sessions: [{
    sessionId: 'w1-a',
    date: '2026-12-01',
    title: '上肢日',
    exercises: [{
      exerciseId: 'bench-1',
      exerciseKey: 'barbell_bench_press',
      name: '槓鈴臥推',
      primaryMuscle: 'chest',
      plannedGroups: [{ sets: 4, reps: 8, weightKg: 60 }],
    }],
  }],
};

function createWorkerCloud() {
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
  const worker = createWorker({
    fetchImpl: async () => new Response(JSON.stringify({ keys: [publicJwk] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  });

  function apiFor(options: {
    getEmail: () => string | null;
    overrideIdentityStatus?: () => number | null;
    identityDelayMs?: number;
    onRequest?: (path: string, method: string) => void;
  }): CloudApi {
    class WorkerCloudApi extends CloudApi {
      private async call<T>(path: string, method = 'GET', payload?: unknown, expectedUserId?: string): Promise<T> {
        options.onRequest?.(path, method);
        if (path === '/api/me' && options.identityDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.identityDelayMs));
        }
        if (path === '/api/me') {
          const forced = options.overrideIdentityStatus?.();
          if (forced !== null && forced !== undefined) {
            throw new CloudApiError(`Simulated HTTP ${forced}`, forced);
          }
        }
        const email = options.getEmail();
        const headers: Record<string, string> = method === 'GET'
          ? {}
          : {
            Origin: 'https://sprintlog.example',
            'Content-Type': 'application/json',
            ...(expectedUserId ? { 'X-Expected-User': expectedUserId } : {}),
          };
        if (email) {
          headers[ACCESS_JWT_HEADER] = await issueJwt(email);
        }
        const res = await worker.fetch(new Request(`https://sprintlog.example${path}`, {
          method,
          headers,
          body: payload === undefined ? undefined : JSON.stringify(payload),
        }), env);
        if (!res.ok) {
          const text = await res.text();
          let msg = `HTTP ${res.status}`;
          try { msg = (JSON.parse(text) as { error?: string }).error ?? msg; } catch { /* ignore */ }
          throw new CloudApiError(msg, res.status);
        }
        return res.json() as Promise<T>;
      }
      override identity(): Promise<CloudIdentity> { return this.call('/api/me'); }
      override snapshot(): Promise<CloudSnapshot> { return this.call('/api/snapshot'); }
      override putProgram(data: Program, expectedRevision: number | null, expectedUserId?: string): Promise<CloudItem<Program>> {
        return this.call(`/api/programs/${encodeURIComponent(data.programId)}`, 'PUT', { expectedRevision, data }, expectedUserId);
      }
      override putRecord(data: DailyRecord, expectedRevision: number | null, expectedUserId?: string): Promise<CloudItem<DailyRecord>> {
        return this.call(`/api/records/${encodeURIComponent(data.programId)}/${encodeURIComponent(data.date)}`, 'PUT', { expectedRevision, data }, expectedUserId);
      }
      override putExercise(data: ExerciseDefinition, expectedRevision: number | null, expectedUserId?: string): Promise<CloudItem<ExerciseDefinition>> {
        return this.call(`/api/exercises/${encodeURIComponent(data.exerciseKey)}`, 'PUT', { expectedRevision, data }, expectedUserId);
      }
      override putMapping(data: ExerciseKeyMapping, expectedRevision: number | null, expectedUserId?: string): Promise<CloudItem<ExerciseKeyMapping>> {
        return this.call(`/api/mappings/${encodeURIComponent(data.sourceKey)}`, 'PUT', { expectedRevision, data }, expectedUserId);
      }
    }
    return new WorkerCloudApi();
  }

  return { sqlite, apiFor };
}

describe('P1: Note-only edit on per-set exercises preserves completed sets, setIds, and extensible fields', () => {
  it('preserves partial completed sets, original setIds, completedAt, and extensible fields when editing note via UI or service', async () => {
    const dev = await createDevice('r3-p1-partial');
    await dev.repository.importProgram(benchProgram);
    const benchId = plannedInstanceId('w1-a', 'bench-1');

    // Complete Set 1 and attach extensible per-set fields (rpe, rir, restSec, note)
    const view = await dev.training.getDailyView(benchProgram.programId, '2026-12-01');
    const set1Id = view.exercises[0].actualSets![0].setId;
    await dev.training.toggleSingleSet(benchProgram.programId, '2026-12-01', benchId, set1Id, true);
    await dev.repository.updateDailyRecord(benchProgram.programId, '2026-12-01', (exercises) => {
      const ex = exercises[0];
      const nextSets = ex.actualSets!.map((s, idx) => (idx === 0
        ? { ...s, weightKg: 62.5, reps: 8, rpe: 8, rir: 2, restSec: 120, note: '第一組順暢' }
        : s));
      return [{ ...ex, actualSets: nextSets }];
    });

    const before = (await dev.repository.getDailyRecord(benchProgram.programId, '2026-12-01'))!.exercises[0];
    const beforeSets = structuredClone(before.actualSets!);
    expect(beforeSets.filter((s) => s.completed)).toHaveLength(1);
    expect(beforeSets[0].completedAt).toBeTruthy();

    // Service-level guard: attempting to replace actualGroups on an actualSets exercise MUST throw and leave record untouched!
    await expect(dev.training.editExercise(benchProgram.programId, '2026-12-01', benchId, {
      actualGroups: [{ sets: 4, reps: 8, weightKg: 60 }],
      note: '不應套用',
    })).rejects.toThrow(/一般編輯僅允許修改備註/);
    expect((await dev.repository.getDailyRecord(benchProgram.programId, '2026-12-01'))!.exercises[0].actualSets).toEqual(beforeSets);

    // UI flow: click 「編輯備註 槓鈴臥推」 -> only note textarea is present (no weight/reps/sets inputs)
    render(
      <DailyPanel program={benchProgram} selectedDate="2026-12-01" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: '編輯備註 槓鈴臥推' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '編輯備註 槓鈴臥推' }));
    const form = screen.getByRole('form', { name: '編輯備註 槓鈴臥推' });
    expect(within(form).queryByLabelText('重量 kg')).not.toBeInTheDocument();
    expect(within(form).queryByLabelText('次數')).not.toBeInTheDocument();
    expect(within(form).queryByLabelText('組數')).not.toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText('備註（選填）'), { target: { value: '保持肩胛下沉' } });
    fireEvent.submit(form);

    await waitFor(() => expect(screen.getByText('保持肩胛下沉')).toBeInTheDocument());
    const after = (await dev.repository.getDailyRecord(benchProgram.programId, '2026-12-01'))!.exercises[0];
    expect(after.note).toBe('保持肩胛下沉');
    expect(after.actualSets).toEqual(beforeSets);
    expect(after.actualSets!.filter((s) => s.completed)).toHaveLength(1);
    expect(after.actualSets![0]).toMatchObject({
      setId: set1Id,
      weightKg: 62.5,
      reps: 8,
      completed: true,
      rpe: 8,
      rir: 2,
      restSec: 120,
      note: '第一組順暢',
    });
  });

  it('preserves all original setIds when editing or clearing note after all sets are completed, and keeps legacy actualGroups editing compatible', async () => {
    const dev = await createDevice('r3-p1-all-complete');
    await dev.repository.importProgram(benchProgram);
    const benchId = plannedInstanceId('w1-a', 'bench-1');

    // Complete all 4 sets
    await dev.training.setExerciseCompletion(benchProgram.programId, '2026-12-01', benchId, true);
    const beforeAll = (await dev.repository.getDailyRecord(benchProgram.programId, '2026-12-01'))!.exercises[0];
    const originalSetIds = beforeAll.actualSets!.map((s) => s.setId);
    const originalCompletedAts = beforeAll.actualSets!.map((s) => s.completedAt);

    // Edit note & then clear note via updateExerciseNote
    const withNote = await dev.training.updateExerciseNote(benchProgram.programId, '2026-12-01', benchId, '全部順推完成');
    expect(withNote.exercises[0].note).toBe('全部順推完成');
    expect(withNote.exercises[0].completed).toBe(true);
    expect(withNote.exercises[0].actualSets!.map((s) => s.setId)).toEqual(originalSetIds);
    expect(withNote.exercises[0].actualSets!.map((s) => s.completedAt)).toEqual(originalCompletedAts);
    expect(withNote.exercises[0].actualSets!.every((s) => s.completed)).toBe(true);

    const cleared = await dev.training.updateExerciseNote(benchProgram.programId, '2026-12-01', benchId, '   ');
    expect('note' in cleared.exercises[0]).toBe(false);
    expect(cleared.exercises[0].actualSets!.map((s) => s.setId)).toEqual(originalSetIds);
    expect(cleared.exercises[0].completed).toBe(true);

    // Legacy actualGroups-only record (without actualSets) still supports editing actualGroups & note
    const legacyRecord: DailyRecord = {
      programId: benchProgram.programId,
      date: '2026-12-02',
      exercises: [{
        instanceId: 'legacy-ex-1',
        source: 'custom',
        exerciseKey: 'barbell_bench_press',
        name: '槓鈴臥推',
        primaryMuscle: 'chest',
        actualGroups: [{ sets: 3, reps: 8, weightKg: 65 }],
        completed: true,
      }],
      updatedAt: '2026-12-02T10:00:00.000Z',
      localRevision: 1,
      syncStatus: 'synced',
    };
    await dev.db.put('dailyRecords', legacyRecord);
    const updatedLegacy = await dev.training.editExercise(benchProgram.programId, '2026-12-02', 'legacy-ex-1', {
      actualGroups: [{ sets: 4, reps: 6, weightKg: 70 }],
      note: '舊版分組備註',
    });
    expect(updatedLegacy.exercises[0].actualSets).toBeUndefined();
    expect(updatedLegacy.exercises[0].actualGroups).toEqual([{ sets: 4, reps: 6, weightKg: 70 }]);
    expect(updatedLegacy.exercises[0].note).toBe('舊版分組備註');
  });
});

describe('P2-1: Draft save failure preserves input, aborts follow-up actions, supports retry, and prevents rapid click duplicates', () => {
  it('keeps user draft input and aborts follow-up action on save failure, then succeeds on retry', async () => {
    const dev = await createDevice('r3-p2-1-retry');
    await dev.repository.importProgram(benchProgram);

    const realUpdateSets = dev.training.updateExerciseSets.bind(dev.training);
    const updateSpy = vi.spyOn(dev.training, 'updateExerciseSets').mockRejectedValueOnce(new Error('模擬磁碟寫入失敗'));
    const addSpy = vi.spyOn(dev.training, 'addSingleSet');

    render(
      <DailyPanel program={benchProgram} selectedDate="2026-12-01" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    await waitFor(() => expect(screen.getByLabelText('槓鈴臥推 第 1 組重量')).toBeInTheDocument());

    // User types new weight & reps into Set 1 and clicks 「新增一組」 without blurring first
    fireEvent.change(screen.getByLabelText('槓鈴臥推 第 1 組重量'), { target: { value: '95' } });
    fireEvent.change(screen.getByLabelText('槓鈴臥推 第 1 組次數'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: '新增一組' }));

    // Save failed -> MUST keep user input (95 / 6), MUST NOT call addSingleSet, and MUST show retry button!
    await waitFor(() => expect(screen.getByRole('button', { name: '重試儲存組次' })).toBeInTheDocument());
    expect(addSpy).not.toHaveBeenCalled();
    expect(screen.getByLabelText('槓鈴臥推 第 1 組重量')).toHaveValue(95);
    expect(screen.getByLabelText('槓鈴臥推 第 1 組次數')).toHaveValue(6);
    expect(screen.getByText(/組次儲存失敗：模擬磁碟寫入失敗/)).toBeInTheDocument();
    expect(await dev.repository.getDailyRecord(benchProgram.programId, '2026-12-01')).toBeNull();

    // Restore implementation and click 「重試儲存組次」 -> succeeds!
    updateSpy.mockImplementation(realUpdateSets);
    fireEvent.click(screen.getByRole('button', { name: '重試儲存組次' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '重試儲存組次' })).not.toBeInTheDocument());
    const savedAfterRetry = await dev.repository.getDailyRecord(benchProgram.programId, '2026-12-01');
    expect(savedAfterRetry?.exercises[0].actualSets?.[0]).toMatchObject({ weightKg: 95, reps: 6 });

    // Validation failure (negative weight) also preserves input and aborts follow-up 「全部完成」
    fireEvent.change(screen.getByLabelText('槓鈴臥推 第 1 組重量'), { target: { value: '-5' } });
    fireEvent.click(screen.getByRole('button', { name: '全部完成' }));
    await waitFor(() => expect(screen.getByText(/重量須為非負數字/)).toBeInTheDocument());
    expect(screen.getByLabelText('槓鈴臥推 第 1 組重量')).toHaveValue(-5);
    expect((await dev.repository.getDailyRecord(benchProgram.programId, '2026-12-01'))?.exercises[0].completed).toBe(false);
  });

  it('prevents duplicate sets on rapid clicks and preserves newer typing during in-flight draft save', async () => {
    const dev = await createDevice('r3-p2-1-race');
    await dev.repository.importProgram(benchProgram);

    const realAdd = dev.training.addSingleSet.bind(dev.training);
    let resolveAdd!: (record: DailyRecord) => void;
    const addSpy = vi.spyOn(dev.training, 'addSingleSet').mockImplementationOnce((...args) => new Promise<DailyRecord>((resolve) => {
      resolveAdd = (rec) => resolve(rec);
      void realAdd(...args).then((rec) => {
        setTimeout(() => resolveAdd(rec), 30);
      });
    }));

    render(
      <DailyPanel program={benchProgram} selectedDate="2026-12-01" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: '新增一組' })).toBeInTheDocument());

    // Rapidly click 「新增一組」 3 times in a row -> synchronous lock MUST allow only 1 call!
    const addBtn = screen.getByRole('button', { name: '新增一組' });
    fireEvent.click(addBtn);
    fireEvent.click(addBtn);
    fireEvent.click(addBtn);

    await waitFor(async () => {
      const rec = await dev.repository.getDailyRecord(benchProgram.programId, '2026-12-01');
      expect(rec?.exercises[0].actualSets).toHaveLength(5);
    });
    await waitFor(() => expect(addBtn).not.toBeDisabled());
    expect(addSpy).toHaveBeenCalledTimes(1);

    // In-flight draft save race: edit Set 1 & blur -> while save is in-flight, user edits Set 2 to 77.5
    const realUpdate = dev.training.updateExerciseSets.bind(dev.training);
    let releaseFirstSave: (() => void) | null = null;
    vi.spyOn(dev.training, 'updateExerciseSets').mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => { releaseFirstSave = resolve; });
      return realUpdate(...args);
    });

    fireEvent.change(screen.getByLabelText('槓鈴臥推 第 1 組重量'), { target: { value: '67.5' } });
    fireEvent.blur(screen.getByLabelText('槓鈴臥推 第 1 組重量'));
    await waitFor(() => expect(releaseFirstSave).not.toBeNull());
    // While Set 1 save is in-flight, type Set 2 weight = 77.5
    fireEvent.change(screen.getByLabelText('槓鈴臥推 第 2 組重量'), { target: { value: '77.5' } });

    await act(async () => {
      releaseFirstSave?.();
    });
    // Newer typing on Set 2 MUST still be preserved (NOT overwritten by Set 1's resolving save!)
    await waitFor(() => expect(screen.getByLabelText('槓鈴臥推 第 1 組重量')).toHaveValue(67.5));
    expect(screen.getByLabelText('槓鈴臥推 第 2 組重量')).toHaveValue(77.5);

    // Blur Set 2 to flush the newer edit cleanly
    fireEvent.blur(screen.getByLabelText('槓鈴臥推 第 2 組重量'));
    await waitFor(async () => {
      const rec = await dev.repository.getDailyRecord(benchProgram.programId, '2026-12-01');
      expect(rec?.exercises[0].actualSets?.[0].weightKg).toBe(67.5);
      expect(rec?.exercises[0].actualSets?.[1].weightKg).toBe(77.5);
    });
  });
});

describe('P2-2: Proactive Cloudflare Access startup identity check & workspace isolation', () => {
  it('blocks Account B from ever seeing Account A local data on startup (zero flash), uses only GET /api/me, and never downloads snapshot', async () => {
    const cloud = createWorkerCloud();
    const dev = await createDevice('r3-p2-2-switch', DEFAULT_DATABASE_NAME);
    const benchId = plannedInstanceId('w1-a', 'bench-1');

    // Account A binds device & stores private training data
    let currentEmail: string | null = 'alice@example.com';
    const setupApi = cloud.apiFor({ getEmail: () => currentEmail });
    await new CloudService(dev.repository, dev.backup, setupApi).connect();
    await dev.repository.importProgram(benchProgram);
    await dev.repository.setActiveProgramId(benchProgram.programId);
    await dev.training.setExerciseCompletion(benchProgram.programId, '2026-12-01', benchId, true);
    // Note: IndexedDB activeUserId is STILL 'alice@example.com' right before browser switches Access account!
    expect(await dev.repository.getActiveUserId()).toBe('alice@example.com');
    expect(await dev.repository.getLocalOwnerUserId()).toBe('alice@example.com');

    // Switch Access JWT to Account B and mount App with delayed /api/me to verify ZERO flash!
    currentEmail = 'bob@example.com';
    const requests: string[] = [];
    const startupApi = cloud.apiFor({
      getEmail: () => currentEmail,
      identityDelayMs: 40,
      onRequest: (path, method) => requests.push(`${method} ${path}`),
    });

    render(<App cloudApi={startupApi} />);

    // During startup check: Alice's private data MUST NOT appear!
    expect(screen.queryByText('愛麗絲私密週期')).not.toBeInTheDocument();
    expect(screen.queryByText('槓鈴臥推')).not.toBeInTheDocument();

    // After check completes: workspace MUST be locked for Bob!
    await waitFor(() => expect(screen.getByRole('heading', { name: '本機訓練工作區已鎖定' })).toBeInTheDocument());
    expect(screen.queryByText('愛麗絲私密週期')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '當日課表' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '本機備份' })).not.toBeInTheDocument();
    expect(requests).toEqual(['GET /api/me']);
    expect(await dev.repository.getActiveUserId()).toBe('bob@example.com');
  });

  it('distinguishes 401/403 auth expiration and 503 verify failure from genuine offline and never unlocks on auth errors', async () => {
    const cloud = createWorkerCloud();
    const dev = await createDevice('r3-p2-2-errors', DEFAULT_DATABASE_NAME);

    // Bind device to Alice
    let currentEmail: string | null = 'alice@example.com';
    await new CloudService(dev.repository, dev.backup, cloud.apiFor({ getEmail: () => currentEmail })).connect();
    await dev.repository.importProgram(benchProgram);
    await dev.repository.setActiveProgramId(benchProgram.programId);

    // 1) 401 expired session (no JWT) -> MUST lock workspace, NEVER treat as offline!
    currentEmail = null;
    const view401 = render(<App cloudApi={cloud.apiFor({ getEmail: () => currentEmail })} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: '需要重新登入 Cloudflare Access' })).toBeInTheDocument());
    expect(screen.queryByText('愛麗絲私密週期')).not.toBeInTheDocument();
    view401.unmount();

    // 2) 403 forbidden -> MUST lock workspace!
    const view403 = render(
      <App cloudApi={cloud.apiFor({ getEmail: () => 'alice@example.com', overrideIdentityStatus: () => 403 })} />,
    );
    await waitFor(() => expect(screen.getByRole('heading', { name: '需要重新登入 Cloudflare Access' })).toBeInTheDocument());
    expect(screen.queryByText('愛麗絲私密週期')).not.toBeInTheDocument();
    view403.unmount();

    // 3) 503 verification failure -> MUST lock workspace (not offline fallback)!
    const view503 = render(
      <App cloudApi={cloud.apiFor({ getEmail: () => 'alice@example.com', overrideIdentityStatus: () => 503 })} />,
    );
    await waitFor(() => expect(screen.getByRole('heading', { name: '雲端身分驗證暫時失敗' })).toBeInTheDocument());
    expect(screen.queryByText('愛麗絲私密週期')).not.toBeInTheDocument();
    view503.unmount();
  });

  it('preserves offline access for the bound owner and re-verifies identity when network recovers', async () => {
    const cloud = createWorkerCloud();
    const dev = await createDevice('r3-p2-2-offline', DEFAULT_DATABASE_NAME);

    // Bind device to Alice while online
    let currentEmail: string | null = 'alice@example.com';
    await new CloudService(dev.repository, dev.backup, cloud.apiFor({ getEmail: () => currentEmail })).connect();
    await dev.repository.importProgram(benchProgram);
    await dev.repository.setActiveProgramId(benchProgram.programId);

    // Go genuinely offline -> Alice can still open App and use her local workspace normally!
    setNavigatorOnline(false);
    const requests: string[] = [];
    const api = cloud.apiFor({
      getEmail: () => currentEmail,
      onRequest: (path, method) => requests.push(`${method} ${path}`),
    });
    render(<App cloudApi={api} />);

    await waitFor(() => expect(screen.getByRole('heading', { name: '當日課表' })).toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: '本機訓練工作區已鎖定' })).not.toBeInTheDocument();
    expect(requests).toEqual([]);

    // Now network recovers while browser's Cloudflare Access account was switched to Bob -> immediate re-check locks workspace!
    currentEmail = 'bob@example.com';
    setNavigatorOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: '本機訓練工作區已鎖定' })).toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: '當日課表' })).not.toBeInTheDocument();
    expect(requests).toEqual(['GET /api/me']);
  });

  it('never auto-binds or auto-uploads unbound local data on startup identity check', async () => {
    const cloud = createWorkerCloud();
    const dev = await createDevice('r3-p2-2-unbound', DEFAULT_DATABASE_NAME);

    // Unbound local device has offline program + custom exercise
    await dev.repository.importProgram(benchProgram);
    await dev.repository.setActiveProgramId(benchProgram.programId);
    await dev.repository.createCustomExercise({ name: '離線未綁定動作', primaryMuscle: 'back' });
    expect(await dev.repository.getLocalOwnerUserId()).toBeNull();

    const requests: string[] = [];
    const api = cloud.apiFor({
      getEmail: () => 'alice@example.com',
      onRequest: (path, method) => requests.push(`${method} ${path}`),
    });

    render(<App cloudApi={api} />);

    // App loads unbound local workspace cleanly without locking
    await waitFor(() => expect(screen.getByRole('heading', { name: '當日課表' })).toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: '本機訓練工作區已鎖定' })).not.toBeInTheDocument();

    // Still unbound locally, and ZERO PUT/snapshot calls were made to cloud (only lightweight GET /api/me)!
    expect(await dev.repository.getLocalOwnerUserId()).toBeNull();
    expect(requests.every((r) => r === 'GET /api/me')).toBe(true);
    expect(requests.some((r) => r.startsWith('PUT ') || r.includes('/snapshot'))).toBe(false);
    const aliceCloudSnap = await cloud.apiFor({ getEmail: () => 'alice@example.com' }).snapshot();
    expect(aliceCloudSnap.programs).toEqual([]);
    expect(aliceCloudSnap.exercises).toEqual([]);
  });
});
