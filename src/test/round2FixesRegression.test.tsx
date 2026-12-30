import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { openSprintLogDb } from '../db';
import { TrainingRepository } from '../db/repository';
import { getWeekRange } from '../domain/dateOnly';
import { summarizeDailyExercisesByKey } from '../domain/exerciseSummary';
import { getCompletedSetsByMuscle, getPlannedSetsByMuscle } from '../domain/progress';
import { plannedInstanceId } from '../domain/programs';
import { isLegacyGroupsExercise } from '../domain/strength';
import { getVolumeLoadByExercise } from '../domain/volume';
import type { DailyRecord, ExerciseDefinition, ExerciseKeyMapping, Program, StrengthProgram } from '../domain/types';
import { BackupPanel } from '../features/backup/BackupPanel';
import { BackupService } from '../features/backup/service';
import { CloudApi, CloudApiError } from '../features/cloud/api';
import { CloudPanel } from '../features/cloud/CloudPanel';
import { CloudService } from '../features/cloud/service';
import type { CloudItem, CloudSnapshot } from '../features/cloud/protocol';
import { DailyPanel } from '../features/training/DailyPanel';
import { TrainingService } from '../features/training/service';
import { ACCESS_JWT_HEADER } from '../../worker/accessAuth';
import { createWorker, type Env } from '../../worker/index';

const TEAM_DOMAIN = 'https://test-team.cloudflareaccess.com';
const POLICY_AUD = 'test-policy-aud-round2';

let signingKey: CryptoKey;
let publicJwk: JWK;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  signingKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'round2-key', alg: 'RS256', use: 'sig' };
});

async function issueJwt(email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'round2-key' })
    .setIssuedAt()
    .setIssuer(TEAM_DOMAIN)
    .setAudience(POLICY_AUD)
    .setExpirationTime('10m')
    .sign(signingKey);
}

const openDbs: { close(): void; name: string }[] = [];
afterEach(async () => {
  cleanup();
  const entries = openDbs.splice(0);
  for (const db of entries) db.close();
  for (const name of new Set(entries.map((e) => e.name))) {
    await deleteDB(name);
  }
});

async function createDevice(prefix = 'r2-dev') {
  const name = `${prefix}-${crypto.randomUUID()}`;
  const db = await openSprintLogDb(name);
  openDbs.push({ close: () => db.close(), name });
  const repository = new TrainingRepository(db);
  const training = new TrainingService(repository);
  const backup = new BackupService(db);
  return { name, db, repository, training, backup };
}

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

  function apiFor(
    getEmail: () => string,
    hooks?: { failPathPrefix?: string; beforePut?: (path: string) => Promise<void> },
  ): CloudApi {
    class SwitchableWorkerApi extends CloudApi {
      private async call<T>(path: string, method = 'GET', payload?: unknown, expectedUserId?: string): Promise<T> {
        if (method === 'PUT') {
          await hooks?.beforePut?.(path);
          if (hooks?.failPathPrefix && path.startsWith(hooks.failPathPrefix)) {
            throw new CloudApiError('模擬動作同步失敗', 503);
          }
        }
        const headers: Record<string, string> = method === 'GET'
          ? { [ACCESS_JWT_HEADER]: await issueJwt(getEmail()) }
          : {
            [ACCESS_JWT_HEADER]: await issueJwt(getEmail()),
            Origin: 'https://sprintlog.example',
            'Content-Type': 'application/json',
            ...(expectedUserId ? { 'X-Expected-User': expectedUserId } : {}),
          };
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
    return new SwitchableWorkerApi();
  }

  return { apiFor, sqlite };
}

const gppProgram: StrengthProgram = {
  schemaVersion: 1,
  programId: 'gpp1-r2-test',
  name: 'GPP-1｜肌肥大與基礎力量',
  goal: '提升肌肉量',
  startDate: '2026-12-01',
  endDate: '2026-12-14',
  sessions: [
    {
      sessionId: 'w1-a',
      date: '2026-12-01',
      title: 'Weight A｜胸與下肢',
      exercises: [
        {
          exerciseId: 'bench-1',
          exerciseKey: 'barbell_bench_press',
          name: '槓鈴臥推',
          primaryMuscle: 'chest',
          plannedGroups: [
            { sets: 2, reps: 8, weightKg: 60 },
            { sets: 2, reps: 6, weightKg: 70 },
          ],
        },
      ],
    },
    {
      sessionId: 'w1-b',
      date: '2026-12-04',
      title: 'Weight B｜上肢',
      exercises: [
        {
          exerciseId: 'bench-2',
          exerciseKey: 'barbell_bench_press',
          name: '槓鈴臥推',
          primaryMuscle: 'chest',
          plannedGroups: [{ sets: 4, reps: 8, weightKg: 65 }],
        },
      ],
    },
    {
      sessionId: 'w1-c',
      date: '2026-12-05',
      title: 'Weight C｜下肢',
      exercises: [
        {
          exerciseId: 'squat-1',
          exerciseKey: 'barbell_squat',
          name: '槓鈴深蹲',
          primaryMuscle: 'quads',
          plannedGroups: [{ sets: 3, reps: 8, weightKg: 80 }],
        },
      ],
    },
  ],
};

describe('P1-1: Deterministic setId on unpersisted days (no prior DailyRecord)', () => {
  it('succeeds when directly checking Set 1, deleting Set 1, or editing weight/reps then checking on a brand-new day with ZERO prior DailyRecord', async () => {
    const dev = await createDevice('p1-1-fresh');
    await dev.repository.importProgram(gppProgram);

    // 1. Viewing a fresh day must NOT create any DailyRecord
    const viewA = await dev.training.getDailyView(gppProgram.programId, '2026-12-01');
    expect(viewA.record).toBeNull();
    expect(await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-01')).toBeNull();

    // Verify deterministic setIds across repeated views
    const viewA2 = await dev.training.getDailyView(gppProgram.programId, '2026-12-01');
    expect(viewA.exercises[0].actualSets!.map((s) => s.setId)).toEqual(
      viewA2.exercises[0].actualSets!.map((s) => s.setId),
    );

    // 2. Fresh day 12/01 in DailyPanel UI -> directly check Set 1 (NO prior writes!)
    const ui1 = render(
      <DailyPanel program={gppProgram} selectedDate="2026-12-01" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    const set1Check = await screen.findByRole('checkbox', { name: '槓鈴臥推 第 1 組完成' });
    fireEvent.click(set1Check);
    await waitFor(() => expect(set1Check).toBeChecked());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const saved1 = (await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-01'))!;
    expect(saved1.exercises[0].actualSets![0].completed).toBe(true);
    const persistedIdsBeforeMidDelete = saved1.exercises[0].actualSets!.map((s) => s.setId);

    // Delete middle set (Set 2) -> remaining sets keep exact original setIds and remain operable!
    fireEvent.click(screen.getByRole('button', { name: '刪除 槓鈴臥推 第 2 組' }));
    await waitFor(async () => {
      const rec = await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-01');
      expect(rec?.exercises[0].actualSets).toHaveLength(3);
    });
    const afterMidDelete = (await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-01'))!;
    expect(afterMidDelete.exercises[0].actualSets!.map((s) => s.setId)).toEqual([
      persistedIdsBeforeMidDelete[0],
      persistedIdsBeforeMidDelete[2],
      persistedIdsBeforeMidDelete[3],
    ]);
    // Operate on newly reindexed Set 2 (formerly Set 3)
    const nextSet2Check = screen.getByRole('checkbox', { name: '槓鈴臥推 第 2 組完成' });
    fireEvent.click(nextSet2Check);
    await waitFor(() => expect(nextSet2Check).toBeChecked());
    ui1.unmount();

    // 3. Fresh day 12/04 (ZERO prior DailyRecord!) -> directly DELETE Set 1!
    expect(await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-04')).toBeNull();
    const ui2 = render(
      <DailyPanel program={gppProgram} selectedDate="2026-12-04" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    const delSet1 = await screen.findByRole('button', { name: '刪除 槓鈴臥推 第 1 組' });
    fireEvent.click(delSet1);
    await waitFor(async () => {
      const rec = await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-04');
      expect(rec?.exercises[0].actualSets).toHaveLength(3);
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    ui2.unmount();

    // 4. Fresh day 12/05 (ZERO prior DailyRecord!) -> edit weight & reps then immediately check Set 1!
    expect(await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-05')).toBeNull();
    const ui3 = render(
      <DailyPanel program={gppProgram} selectedDate="2026-12-05" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    const w1 = await screen.findByLabelText('槓鈴深蹲 第 1 組重量');
    const r1 = screen.getByLabelText('槓鈴深蹲 第 1 組次數');
    fireEvent.change(w1, { target: { value: '92.5' } });
    fireEvent.change(r1, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('checkbox', { name: '槓鈴深蹲 第 1 組完成' }));
    await waitFor(async () => {
      const rec = await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-05');
      expect(rec?.exercises[0].actualSets?.[0]).toMatchObject({ weightKg: 92.5, reps: 5, completed: true });
    });
    ui3.unmount();

    // 5. Reload & backup restore preserve exact setIds and order!
    const backupJson = await dev.backup.exportJson();
    const restored = await createDevice('p1-1-restored');
    const prev = await restored.backup.previewImport(backupJson);
    if ('errors' in prev) throw new Error(JSON.stringify(prev.errors));
    await restored.backup.applyImport(prev, prev.items.map((i) => i.key));
    const recRestored = (await restored.repository.getDailyRecord(gppProgram.programId, '2026-12-01'))!;
    expect(recRestored.exercises[0].actualSets!.map((s) => s.setId)).toEqual(
      afterMidDelete.exercises[0].actualSets!.map((s) => s.setId),
    );
  });
});

describe('P1-2 & P3: Real Cloudflare Access identity binding, account switch isolation, mid-sync abort & 4-type cloud UI status', () => {
  it('blocks uploading unbound local data until confirmed, isolates A vs B via real login/sync UI, preserves A on switch-back, and supports offline -> online sync', async () => {
    const cloud = createWorkerCloud();
    const dev = await createDevice('p1-2-device');
    let currentJwtEmail = 'alice@example.com';
    const api = cloud.apiFor(() => currentJwtEmail);
    const cloudSvc = new CloudService(dev.repository, dev.backup, api);

    // Offline before ever signing in: create program + custom exercise + mapping under DEFAULT_LOCAL_USER_ID
    await dev.repository.importProgram(gppProgram);
    const localEx = await dev.repository.createCustomExercise({ name: '愛麗絲飛鳥', primaryMuscle: 'chest' });
    await dev.repository.upsertExerciseMapping({ sourceKey: 'alice_fly', targetExerciseKey: localEx.exerciseKey });

    // Direct sync MUST reject unbound local data!
    await expect(cloudSvc.sync()).rejects.toThrow(/未綁定帳戶/);

    // Render CloudPanel as Alice -> clicking 檢查雲端連接 shows explicit first-bind confirmation (never silently uploads!)
    let refreshCalls = 0;
    const panel = render(
      <CloudPanel
        repository={dev.repository}
        backup={dev.backup}
        api={api}
        onAccountChanged={async () => { refreshCalls += 1; }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '檢查雲端連接' }));
    await waitFor(() => expect(screen.getByRole('region', { name: '首次帳戶綁定確認' })).toBeInTheDocument());

    // Confirm bind to Alice -> migrates 'local' custom exercise & mapping into alice@example.com
    fireEvent.click(screen.getByRole('button', { name: '確認綁定至 alice@example.com' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已將本機資料綁定至 alice@example.com'));
    expect(refreshCalls).toBeGreaterThan(0);

    // P3: Pending count reflects ALL 4 types (1 program, 0 records, 1 custom exercise, 1 mapping = 3 items)!
    await waitFor(() => expect(screen.getByText(/本機待同步：3 項/)).toBeInTheDocument());
    expect(screen.getByText(/課表 1 · 每日紀錄 0 · 自訂動作 1 · 動作對應 1/)).toBeInTheDocument();

    // Sync as Alice -> succeeds and shows all 4 type counts, pending count drops to 0!
    fireEvent.click(screen.getByRole('button', { name: '同步訓練紀錄' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(
      '已確認寫入：1 個課表、0 筆每日紀錄、1 個自訂動作、1 筆動作對應；0 筆待處理。',
    ));
    await waitFor(() => expect(screen.getByText(/本機待同步：0 項（已全部同步）/)).toBeInTheDocument());

    // Switch Cloudflare Access session to Account B (bob@example.com) in the SAME browser!
    currentJwtEmail = 'bob@example.com';
    fireEvent.click(screen.getByRole('button', { name: '檢查雲端連接' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/不一致/));

    // Bob MUST NOT see Alice's custom exercise or mapping in effective library!
    const bobLibrary = await dev.repository.listEffectiveExerciseLibrary();
    expect(bobLibrary.some((e) => e.exerciseKey === localEx.exerciseKey)).toBe(false);
    expect(await dev.repository.listExerciseMappings()).toHaveLength(0);

    // Bob CANNOT sync Alice's data to Bob's cloud account!
    await expect(cloudSvc.sync()).rejects.toThrow(/不一致/);
    const bobCloudSnap = await api.snapshot();
    expect(bobCloudSnap.userId).toBe('bob@example.com');
    expect(bobCloudSnap.programs).toEqual([]);
    expect(bobCloudSnap.exercises).toEqual([]);

    // Switch back to Alice -> Alice's custom exercise, mapping & workspace are completely intact!
    currentJwtEmail = 'alice@example.com';
    fireEvent.click(screen.getByRole('button', { name: '檢查雲端連接' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已連接私人雲端資料庫（alice@example.com）'));
    const aliceLibraryAfterReturn = await dev.repository.listEffectiveExerciseLibrary();
    expect(aliceLibraryAfterReturn.some((e) => e.exerciseKey === localEx.exerciseKey)).toBe(true);

    // Offline edit as bound Alice -> add 1 more custom exercise -> back online -> pending = 1 (自訂動作 1) -> syncs cleanly!
    await dev.repository.createCustomExercise({ name: '愛麗絲離線新增動作', primaryMuscle: 'back' });
    const pendingBeforeOnlineSync = await cloudSvc.getPendingSyncSummary('alice@example.com');
    expect(pendingBeforeOnlineSync).toEqual({ exercises: 1, mappings: 0, programs: 0, records: 0, total: 1 });
    const onlineSync = await cloudSvc.sync();
    expect(onlineSync).toMatchObject({ userId: 'alice@example.com', exercises: 1, mappings: 0, programs: 0, records: 0, conflicts: [], errors: [] });
    expect((await cloudSvc.getPendingSyncSummary('alice@example.com')).total).toBe(0);
    panel.unmount();
  });

  it('aborts mid-sync when Cloudflare Access JWT switches account, blocks dependent uploads when exercise sync fails, and labels all 4 kinds cleanly in restore/backup previews', async () => {
    const cloud = createWorkerCloud();
    const dev = await createDevice('p1-2-midsync');
    let currentJwtEmail = 'alice@example.com';
    const baseApi = cloud.apiFor(() => currentJwtEmail);
    const baseCloud = new CloudService(dev.repository, dev.backup, baseApi);

    // Bind fresh empty device to Alice first
    await baseCloud.connect();
    const ex = await dev.repository.createCustomExercise({ name: '中途測試動作', primaryMuscle: 'chest' });
    await dev.repository.upsertExerciseMapping({ sourceKey: 'mid_src', targetExerciseKey: ex.exerciseKey });
    await dev.repository.importProgram({
      ...gppProgram,
      sessions: [{
        sessionId: 's-dep',
        date: '2026-12-01',
        title: '相依測試',
        exercises: [{
          exerciseId: 'dep-1',
          exerciseKey: ex.exerciseKey,
          name: ex.name,
          primaryMuscle: 'chest',
          plannedGroups: [{ sets: 2, reps: 8, weightKg: 40 }],
        }],
      }],
    });

    // Extra Check #5: If uploading the custom exercise fails, dependent mapping & program MUST NOT be uploaded!
    const failingExApi = cloud.apiFor(() => currentJwtEmail, { failPathPrefix: '/api/exercises/' });
    const failingCloud = new CloudService(dev.repository, dev.backup, failingExApi);
    const depResult = await failingCloud.sync();
    expect(depResult.exercises).toBe(0);
    expect(depResult.mappings).toBe(0);
    expect(depResult.programs).toBe(0);
    expect(depResult.errors.some((e) => e.startsWith('自訂動作：'))).toBe(true);
    expect(depResult.errors.some((e) => e.includes('動作對應：'))).toBe(true);
    expect(depResult.errors.some((e) => e.includes('課表：'))).toBe(true);
    // Pending count still reflects unsynced items!
    expect((await baseCloud.getPendingSyncSummary('alice@example.com')).total).toBe(3);

    // Mid-sync account switch: JWT flips from alice -> bob right before PUT /api/exercises/!
    // Worker rejects with 409 via X-Expected-User, Bob's D1 stays empty, Alice's local exercise stays dirty!
    const switchingApi = cloud.apiFor(() => currentJwtEmail, {
      beforePut: async () => { currentJwtEmail = 'bob@example.com'; },
    });
    const switchingCloud = new CloudService(dev.repository, dev.backup, switchingApi);
    const midSwitchRes = await switchingCloud.sync();
    expect(midSwitchRes.exercises).toBe(0);
    expect(midSwitchRes.conflicts.length + midSwitchRes.errors.length).toBeGreaterThan(0);

    // Verify Bob's cloud has ZERO data from Alice
    currentJwtEmail = 'bob@example.com';
    const bobSnap = await baseApi.snapshot();
    expect(bobSnap.exercises).toEqual([]);
    expect(bobSnap.programs).toEqual([]);

    // Switch back to Alice and sync cleanly so we can verify P3 Restore Preview & BackupPanel labels!
    currentJwtEmail = 'alice@example.com';
    const okRes = await baseCloud.sync();
    expect(okRes).toMatchObject({ exercises: 1, mappings: 1, programs: 1, records: 0, conflicts: [], errors: [] });

    // Fresh phone device previews restore -> must show 自訂動作 / 動作對應 / 課表 (NEVER 日期 for exercises or mappings!)
    const phone = await createDevice('p3-phone-preview');
    const phonePanel = render(
      <CloudPanel repository={phone.repository} backup={phone.backup} api={baseApi} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '預覽雲端還原' }));
    await waitFor(() => expect(screen.getByText('雲端還原預覽')).toBeInTheDocument());
    expect(screen.getByText(/自訂動作：中途測試動作/)).toBeInTheDocument();
    expect(screen.getByText(/動作對應：mid_src →/)).toBeInTheDocument();
    expect(screen.getByText(/課表：GPP-1｜肌肥大與基礎力量/)).toBeInTheDocument();
    expect(screen.queryByText(/日期：.*中途測試動作/)).not.toBeInTheDocument();
    phonePanel.unmount();

    // BackupPanel preview also distinguishes all 4 item kinds cleanly
    const backupJson = await dev.backup.exportJson();
    const backupTarget = await createDevice('p3-backup-ui');
    render(<BackupPanel service={backupTarget.backup} onImported={async () => undefined} />);
    fireEvent.change(screen.getByLabelText('或貼上備份 JSON'), { target: { value: backupJson } });
    fireEvent.click(screen.getByRole('button', { name: '驗證並比較備份' }));
    await waitFor(() => expect(screen.getByLabelText('備份差異預覽')).toBeInTheDocument());
    expect(screen.getByText(/自訂動作：中途測試動作/)).toBeInTheDocument();
    expect(screen.getByText(/動作對應：mid_src →/)).toBeInTheDocument();
    expect(screen.getByText(/課表：GPP-1｜肌肥大與基礎力量/)).toBeInTheDocument();
  });
});

describe('P2-1: Chained mid-session exercise replacements (DB + Stats + UI + custom exercise)', () => {
  it('supports Bench (1 set) -> Machine Press (1 set) -> Dumbbell Press (2 sets), renders all 3 in order, counts planned=4 & actual=4, and handles custom mid-session split & legacy multi-hop chains', async () => {
    const dev = await createDevice('p2-1-chained');
    await dev.repository.importProgram(gppProgram);
    const machinePress = await dev.repository.createCustomExercise({ name: '機械臥推', primaryMuscle: 'chest' });
    const dumbbellPress = await dev.repository.createCustomExercise({ name: '啞鈴臥推', primaryMuscle: 'chest' });

    const benchId = plannedInstanceId('w1-b', 'bench-2'); // 4 planned sets on 2026-12-04

    // Step 1: Complete 1 set of Barbell Bench Press (directly from unpersisted day!)
    const initialView = await dev.training.getDailyView(gppProgram.programId, '2026-12-04');
    await dev.training.toggleSingleSet(gppProgram.programId, '2026-12-04', benchId, initialView.exercises[0].actualSets![0].setId, true);

    // Step 2: Replace remaining 3 sets -> Machine Press, complete 1 set
    const afterFirstReplace = await dev.training.replaceExerciseForDay(gppProgram.programId, '2026-12-04', benchId, machinePress);
    const machineInst = afterFirstReplace.exercises.find((e) => e.exerciseKey === machinePress.exerciseKey)!;
    expect(machineInst.replacedFromInstanceId).toBe(benchId);
    expect(machineInst.actualSets).toHaveLength(3);
    await dev.training.toggleSingleSet(gppProgram.programId, '2026-12-04', machineInst.instanceId, machineInst.actualSets![0].setId, true);

    // Step 3: Replace Machine Press's remaining 2 sets -> Dumbbell Press, complete both sets!
    const afterSecondReplace = await dev.training.replaceExerciseForDay(gppProgram.programId, '2026-12-04', machineInst.instanceId, dumbbellPress);
    const dumbbellInst = afterSecondReplace.exercises.find((e) => e.exerciseKey === dumbbellPress.exerciseKey)!;
    // Points cleanly to root original benchId & preserves original plannedSnapshot!
    expect(dumbbellInst.replacedFromInstanceId).toBe(benchId);
    expect(dumbbellInst.plannedSnapshot?.exerciseKey).toBe('barbell_bench_press');
    expect(dumbbellInst.actualSets).toHaveLength(2);

    await dev.training.completeAllSets(gppProgram.programId, '2026-12-04', dumbbellInst.instanceId);

    const finalRec = (await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-04'))!;
    expect(finalRec.exercises).toHaveLength(3);

    // Stats: planned=8 (4 on 12/01 + 4 on 12/04), completed on 12/04 = 1 + 1 + 2 = 4!
    const week = getWeekRange('2026-12-04');
    expect(getPlannedSetsByMuscle(gppProgram, week).chest).toBe(8);
    expect(getCompletedSetsByMuscle(gppProgram, [finalRec], week).chest).toBe(4);
    const byKey = summarizeDailyExercisesByKey(finalRec);
    expect(byKey.find((k) => k.exerciseKey === 'barbell_bench_press')?.completedSets).toBe(1);
    expect(byKey.find((k) => k.exerciseKey === machinePress.exerciseKey)?.completedSets).toBe(1);
    expect(byKey.find((k) => k.exerciseKey === dumbbellPress.exerciseKey)?.completedSets).toBe(2);

    // Also test mid-session replacement of a custom exercise on the same day -> both must render!
    const addedCustomRec = await dev.training.addCustomExercise(gppProgram.programId, '2026-12-04', 'cable_chest_fly', {
      name: '滑輪夾胸',
      primaryMuscle: 'chest',
      actualGroups: [{ sets: 2, reps: 12, weightKg: 15 }],
    });
    const customEx = addedCustomRec.exercises.find((e) => e.exerciseKey === 'cable_chest_fly')!;
    await dev.training.toggleSingleSet(gppProgram.programId, '2026-12-04', customEx.instanceId, customEx.actualSets![0].setId, true);
    await dev.training.replaceExerciseForDay(gppProgram.programId, '2026-12-04', customEx.instanceId, {
      exerciseKey: 'incline_machine_press',
      name: '機械上斜臥推',
      primaryMuscle: 'chest',
    });

    // UI verification: ALL 3 planned-chain cards AND both custom-chain cards render in order!
    const view = render(
      <DailyPanel
        program={gppProgram}
        selectedDate="2026-12-04"
        service={dev.training}
        exerciseLibrary={await dev.repository.listEffectiveExerciseLibrary()}
        onUnsavedChange={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByText('啞鈴臥推')).toBeInTheDocument());
    expect(screen.getByText('槓鈴臥推')).toBeInTheDocument();
    expect(screen.getByText('機械臥推')).toBeInTheDocument();
    expect(screen.getByText('滑輪夾胸')).toBeInTheDocument();
    expect(screen.getByText('機械上斜臥推')).toBeInTheDocument();

    // Verify execution order in DOM: 槓鈴臥推 -> 機械臥推 -> 啞鈴臥推
    const headings = Array.from(view.container.querySelectorAll('.exercise-title strong')).map((el) => el.textContent);
    expect(headings.slice(0, 3)).toEqual(['槓鈴臥推', '機械臥推', '啞鈴臥推']);
    view.unmount();

    // Legacy multi-hop chain (C.replacedFromInstanceId = B.instanceId, B.replacedFromInstanceId = A.instanceId) STILL renders all 3!
    await dev.repository.updateDailyRecord(gppProgram.programId, '2026-12-04', (list) => list.map((item) => (
      item.instanceId === dumbbellInst.instanceId ? { ...item, replacedFromInstanceId: machineInst.instanceId } : item
    )));
    const legacyChainView = render(
      <DailyPanel program={gppProgram} selectedDate="2026-12-04" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    await waitFor(() => expect(screen.getByText('啞鈴臥推')).toBeInTheDocument());
    const legacyHeadings = Array.from(legacyChainView.container.querySelectorAll('.exercise-title strong')).map((el) => el.textContent);
    expect(legacyHeadings.slice(0, 3)).toEqual(['槓鈴臥推', '機械臥推', '啞鈴臥推']);
  });
});

describe('P2-2: Legacy actualGroups unknown-order flag persists until explicit user confirmation', () => {
  it('keeps legacyGroupsOrderUnknown across weight/rep/completion/reorder edits, supports reordering 65,65,60,67 -> 60,65,67,65, snapshots before history edits, and clears flag ONLY on confirm', async () => {
    const dev = await createDevice('p2-2-legacy-order');
    await dev.repository.importProgram(gppProgram);
    const benchId = plannedInstanceId('w1-b', 'bench-2');

    // Seed a legacy v1 record stored ONLY with actualGroups (no actualSets)
    await dev.db.put('dailyRecords', {
      programId: gppProgram.programId,
      date: '2026-12-04',
      exercises: [{
        instanceId: benchId,
        source: 'planned',
        exerciseKey: 'barbell_bench_press',
        name: '槓鈴臥推',
        primaryMuscle: 'chest',
        actualGroups: [
          { sets: 2, reps: 8, weightKg: 65 },
          { sets: 1, reps: 8, weightKg: 60 },
          { sets: 1, reps: 8, weightKg: 67 },
        ],
        completed: true,
      }],
      updatedAt: '2026-12-04T12:00:00.000Z',
      localRevision: 1,
      syncStatus: 'dirty',
    });

    // 1. Convert legacy actualGroups -> actualSets (creates checkpoint, sets legacyGroupsOrderUnknown: true)
    const converted = await dev.training.convertLegacyGroupsToSets(gppProgram.programId, '2026-12-04', benchId);
    expect(converted.checkpointId).toBeTruthy();
    let bench = converted.record.exercises[0];
    expect(bench.legacyGroupsOrderUnknown).toBe(true);
    expect(isLegacyGroupsExercise(bench)).toBe(true);
    expect(bench.actualSets!.map((s) => s.weightKg)).toEqual([65, 65, 60, 67]);

    // 2. Normal edits (toggle completion, edit weight/reps, add & delete a set) MUST NOT clear legacyGroupsOrderUnknown!
    await dev.training.toggleSingleSet(gppProgram.programId, '2026-12-04', benchId, bench.actualSets![0].setId, false);
    await dev.training.toggleSingleSet(gppProgram.programId, '2026-12-04', benchId, bench.actualSets![0].setId, true);
    const added = await dev.training.addSingleSet(gppProgram.programId, '2026-12-04', benchId, { weightKg: 50, reps: 8, completed: false });
    expect(added.exercises[0].legacyGroupsOrderUnknown).toBe(true);
    const afterDel = await dev.training.deleteSingleSet(gppProgram.programId, '2026-12-04', benchId, added.exercises[0].actualSets!.at(-1)!.setId);
    expect(afterDel.exercises[0].legacyGroupsOrderUnknown).toBe(true);

    // 3. Reorder [65, 65, 60, 67] -> [60, 65, 67, 65] via moveSingleSet (preserving setIds AND legacyGroupsOrderUnknown!)
    // Move 60 (index 2) up twice -> index 0: [60, 65, 65, 67]
    const id60 = afterDel.exercises[0].actualSets![2].setId;
    const id67 = afterDel.exercises[0].actualSets![3].setId;
    await dev.training.moveSingleSet(gppProgram.programId, '2026-12-04', benchId, id60, 'up');
    await dev.training.moveSingleSet(gppProgram.programId, '2026-12-04', benchId, id60, 'up');
    // Move 67 (index 3) up once -> index 2: [60, 65, 67, 65]
    const moved = await dev.training.moveSingleSet(gppProgram.programId, '2026-12-04', benchId, id67, 'up');
    expect(moved.checkpointId).toBeTruthy();
    bench = moved.record.exercises[0];
    expect(bench.actualSets!.map((s) => s.weightKg)).toEqual([60, 65, 67, 65]);
    expect(bench.actualSets![0].setId).toBe(id60);
    expect(bench.actualSets![2].setId).toBe(id67);
    expect(bench.legacyGroupsOrderUnknown).toBe(true);
    // Stats work cleanly even while order is unconfirmed!
    expect(getVolumeLoadByExercise(bench)).toBe((60 + 65 + 67 + 65) * 8);

    // 4. Backup round-trip preserves legacyGroupsOrderUnknown: true!
    const backupJson = await dev.backup.exportJson();
    const copyDev = await createDevice('p2-2-backup-copy');
    const bPrev = await copyDev.backup.previewImport(backupJson);
    if ('errors' in bPrev) throw new Error(JSON.stringify(bPrev.errors));
    await copyDev.backup.applyImport(bPrev, bPrev.items.map((i) => i.key));
    const copiedBench = (await copyDev.repository.getDailyRecord(gppProgram.programId, '2026-12-04'))!.exercises[0];
    expect(copiedBench.legacyGroupsOrderUnknown).toBe(true);
    expect(copiedBench.actualSets!.map((s) => s.weightKg)).toEqual([60, 65, 67, 65]);

    // 5. UI shows badge + reorder arrows + 「確認組序」; clicking 「確認組序」 clears legacyGroupsOrderUnknown!
    render(
      <DailyPanel program={gppProgram} selectedDate="2026-12-04" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    await waitFor(() => expect(screen.getByText('舊版分組（組序未知）')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '上移 槓鈴臥推 第 2 組' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '確認組序' }));
    await waitFor(() => expect(screen.queryByText('舊版分組（組序未知）')).not.toBeInTheDocument());

    const confirmedRec = (await dev.repository.getDailyRecord(gppProgram.programId, '2026-12-04'))!;
    expect(confirmedRec.exercises[0].legacyGroupsOrderUnknown).toBeUndefined();
    expect(isLegacyGroupsExercise(confirmedRec.exercises[0])).toBe(false);
    expect(confirmedRec.exercises[0].actualSets!.map((s) => s.weightKg)).toEqual([60, 65, 67, 65]);
  });
});

describe('Round 2 Final Adjustments: strict daily edit isolation & local workspace lock on account mismatch', () => {
  it('Adjustment 1: forbids changing name/primaryMuscle/exerciseKey via general editExercise at both UI and Service layers', async () => {
    const dev = await createDevice('adj1-edit-guard');
    await dev.repository.importProgram(gppProgram);
    const benchId = plannedInstanceId('w1-a', 'bench-1');

    // Service layer strictly rejects name / primaryMuscle / exerciseKey in editExercise!
    expect(() => dev.training.editExercise(gppProgram.programId, '2026-12-01', benchId, {
      actualGroups: [{ sets: 3, reps: 8, weightKg: 60 }],
      name: '偷偷改名',
    } as unknown as Parameters<typeof dev.training.editExercise>[3])).toThrow();

    expect(() => dev.training.editExercise(gppProgram.programId, '2026-12-01', benchId, {
      actualGroups: [{ sets: 3, reps: 8, weightKg: 60 }],
      primaryMuscle: 'back',
    } as unknown as Parameters<typeof dev.training.editExercise>[3])).toThrow();

    // Actual-sets exercises also reject actualGroups replacement via general edit (P1 Round 3)
    await expect(
      dev.training.editExercise(gppProgram.programId, '2026-12-01', benchId, {
        actualGroups: [{ sets: 3, reps: 6, weightKg: 75 }],
      }),
    ).rejects.toThrow(/一般編輯僅允許修改備註/);

    // Valid general edit updates ONLY note while keeping exerciseKey/name/primaryMuscle & actualSets intact
    const saved = await dev.training.editExercise(gppProgram.programId, '2026-12-01', benchId, {
      note: '保持節奏',
    });
    expect(saved.exercises[0]).toMatchObject({
      exerciseKey: 'barbell_bench_press',
      name: '槓鈴臥推',
      primaryMuscle: 'chest',
      note: '保持節奏',
    });

    // UI general edit form exposes ONLY note + replace/reassign buttons (NO name/muscle/group inputs!)
    render(
      <DailyPanel program={gppProgram} selectedDate="2026-12-01" service={dev.training} onUnsavedChange={() => undefined} />,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: '編輯備註 槓鈴臥推' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '編輯備註 槓鈴臥推' }));
    const form = screen.getByRole('form', { name: '編輯備註 槓鈴臥推' });
    expect(form.querySelector('select')).toBeNull();
    expect(screen.queryByLabelText('動作名稱')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('主要肌群')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('組數')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新指定動作' })).toBeInTheDocument();
  });

  it('Adjustment 2: locks local programs, records, backup export, restore, and checkpoints when activeUserId != localOwnerUserId, while preserving owner offline access', async () => {
    const cloud = createWorkerCloud();
    const dev = await createDevice('adj2-workspace-lock');
    let currentJwtEmail = 'alice@example.com';
    const api = cloud.apiFor(() => currentJwtEmail);
    const cloudSvc = new CloudService(dev.repository, dev.backup, api);

    // Owner Alice binds device, imports program, logs record, and creates a checkpoint
    await cloudSvc.connect();
    await dev.repository.importProgram(gppProgram);
    const benchId = plannedInstanceId('w1-a', 'bench-1');
    await dev.training.setExerciseCompletion(gppProgram.programId, '2026-12-01', benchId, true);
    const cpId = await dev.repository.createBackupCheckpoint();
    expect((await dev.backup.listCheckpoints()).some((c) => c.backupId === cpId)).toBe(true);

    // Owner Alice works offline normally!
    expect(await dev.repository.isWorkspaceLocked()).toBe(false);
    expect(await dev.repository.listPrograms()).toHaveLength(1);
    const aliceBackupJson = await dev.backup.exportJson();
    expect(aliceBackupJson).toContain(gppProgram.programId);

    // Browser switches Cloudflare Access account to Bob -> connect() switches activeUserId to bob@example.com
    currentJwtEmail = 'bob@example.com';
    const bobConn = await cloudSvc.connect();
    expect(bobConn.status).toBe('account_mismatch');
    expect(await dev.repository.isWorkspaceLocked()).toBe(true);

    // Bob is strictly blocked from reading, modifying, exporting, restoring, or inspecting Alice's workspace & snapshots!
    await expect(dev.repository.listPrograms()).rejects.toThrow(/已鎖定/);
    await expect(dev.repository.getProgram(gppProgram.programId)).rejects.toThrow(/已鎖定/);
    await expect(dev.repository.getDailyRecord(gppProgram.programId, '2026-12-01')).rejects.toThrow(/已鎖定/);
    await expect(dev.repository.getDailyView(gppProgram.programId, '2026-12-01')).rejects.toThrow(/已鎖定/);
    await expect(dev.training.setExerciseCompletion(gppProgram.programId, '2026-12-01', benchId, false)).rejects.toThrow(/已鎖定/);
    await expect(dev.repository.createBackupCheckpoint()).rejects.toThrow(/已鎖定/);
    await expect(dev.backup.exportData()).rejects.toThrow(/已鎖定/);
    await expect(dev.backup.exportJson()).rejects.toThrow(/已鎖定/);
    await expect(dev.backup.listCheckpoints()).rejects.toThrow(/已鎖定/);
    await expect(dev.backup.getCheckpoint(cpId)).rejects.toThrow(/已鎖定/);
    await expect(dev.backup.previewImport(aliceBackupJson)).rejects.toThrow(/已鎖定/);

    // Bob CAN still manage Bob's own isolated custom exercise without touching Alice's data!
    const bobEx = await dev.repository.createCustomExercise({ name: '鮑伯專屬動作', primaryMuscle: 'back' });
    expect((await dev.repository.listEffectiveExerciseLibrary()).some((e) => e.exerciseKey === bobEx.exerciseKey)).toBe(true);

    // Switch back to Alice -> workspace immediately unlocks and all Alice's data & checkpoints are intact!
    currentJwtEmail = 'alice@example.com';
    const aliceBack = await cloudSvc.connect();
    expect(aliceBack.status).toBe('ready');
    expect(await dev.repository.isWorkspaceLocked()).toBe(false);
    expect(await dev.repository.listPrograms()).toHaveLength(1);
    expect((await dev.backup.listCheckpoints()).some((c) => c.backupId === cpId)).toBe(true);
    expect((await dev.repository.listEffectiveExerciseLibrary()).some((e) => e.exerciseKey === bobEx.exerciseKey)).toBe(false);
  });
});
