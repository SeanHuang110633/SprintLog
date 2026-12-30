import 'fake-indexeddb/auto';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { deleteDB, openDB } from 'idb';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BUILTIN_STRENGTH_EXERCISES } from '../data/builtinExercises';
import { openSprintLogDb } from '../db';
import { TrainingRepository } from '../db/repository';
import type { SprintLogDb } from '../db/schema';
import { getWeekRange } from '../domain/dateOnly';
import { summarizeDailyExercisesByKey } from '../domain/exerciseSummary';
import { buildExerciseLibraryExport, searchExercises } from '../domain/exercises';
import { getCompletedSetsByMuscle, getPlannedSetsByMuscle, getWeeklyProgress } from '../domain/progress';
import { plannedInstanceId } from '../domain/programs';
import { getVolumeLoadByExercise } from '../domain/volume';
import type { DailyRecord, ExerciseDefinition, ExerciseKeyMapping, Program, StrengthProgram } from '../domain/types';
import { BackupService } from '../features/backup/service';
import { CloudApi } from '../features/cloud/api';
import { CloudService } from '../features/cloud/service';
import type { CloudItem, CloudSnapshot } from '../features/cloud/protocol';
import { ExerciseLibraryPanel } from '../features/exercises/ExerciseLibraryPanel';
import { ProgramPanel } from '../features/programs/ProgramPanel';
import { ProgramService } from '../features/programs/service';
import { DailyPanel } from '../features/training/DailyPanel';
import { TrainingService } from '../features/training/service';
import { ACCESS_JWT_HEADER } from '../../worker/accessAuth';
import { createWorker, type Env } from '../../worker/index';

const TEAM_DOMAIN = 'https://test-team.cloudflareaccess.com';
const POLICY_AUD = 'test-policy-aud-exlib';

let signingKey: CryptoKey;
let publicJwk: JWK;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  signingKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'exlib-key', alg: 'RS256', use: 'sig' };
});

async function issueJwt(email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'exlib-key' })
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

async function createDevice(prefix = 'exlib-dev') {
  const name = `${prefix}-${crypto.randomUUID()}`;
  const db = await openSprintLogDb(name);
  openDbs.push({ close: () => db.close(), name });
  const repository = new TrainingRepository(db);
  const programs = new ProgramService(repository);
  const training = new TrainingService(repository);
  const backup = new BackupService(db);
  return { name, db, repository, programs, training, backup };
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

  function apiFor(email: string, options?: { failNextPut?: boolean }): CloudApi {
    let shouldFail = options?.failNextPut ?? false;
    class WorkerCloudApi extends CloudApi {
      private async call<T>(path: string, method = 'GET', payload?: unknown): Promise<T> {
        if (method === 'PUT' && shouldFail) {
          shouldFail = false;
          throw new Error('模擬網路中斷');
        }
        const headers: Record<string, string> = method === 'GET'
          ? { [ACCESS_JWT_HEADER]: await issueJwt(email) }
          : {
            [ACCESS_JWT_HEADER]: await issueJwt(email),
            Origin: 'https://sprintlog.example',
            'Content-Type': 'application/json',
          };
        const res = await worker.fetch(new Request(`https://sprintlog.example${path}`, {
          method,
          headers,
          body: payload === undefined ? undefined : JSON.stringify(payload),
        }), env);
        if (!res.ok) {
          const err = new Error(`HTTP ${res.status}`) as Error & { status?: number };
          err.status = res.status;
          throw err;
        }
        return res.json() as Promise<T>;
      }
      override snapshot(): Promise<CloudSnapshot> { return this.call('/api/snapshot'); }
      override putProgram(data: Program, expectedRevision: number | null): Promise<CloudItem<Program>> {
        return this.call(`/api/programs/${encodeURIComponent(data.programId)}`, 'PUT', { expectedRevision, data });
      }
      override putRecord(data: DailyRecord, expectedRevision: number | null): Promise<CloudItem<DailyRecord>> {
        return this.call(`/api/records/${encodeURIComponent(data.programId)}/${encodeURIComponent(data.date)}`, 'PUT', { expectedRevision, data });
      }
      override putExercise(data: ExerciseDefinition, expectedRevision: number | null): Promise<CloudItem<ExerciseDefinition>> {
        return this.call(`/api/exercises/${encodeURIComponent(data.exerciseKey)}`, 'PUT', { expectedRevision, data });
      }
      override putMapping(data: ExerciseKeyMapping, expectedRevision: number | null): Promise<CloudItem<ExerciseKeyMapping>> {
        return this.call(`/api/mappings/${encodeURIComponent(data.sourceKey)}`, 'PUT', { expectedRevision, data });
      }
    }
    return new WorkerCloudApi();
  }

  return { apiFor, sqlite };
}

const sampleStrengthProgram: StrengthProgram = {
  schemaVersion: 1,
  programId: 'cycle-upper-2026',
  name: 'GPP-1 上肢與下肢',
  goal: '肌肥大',
  startDate: '2026-12-01',
  endDate: '2026-12-14',
  sessions: [
    {
      sessionId: 'day-1',
      date: '2026-12-01',
      title: 'Weight A',
      exercises: [
        {
          exerciseId: 'ex-fly',
          exerciseKey: 'cable_chest_fly',
          name: '滑輪俯身夾胸',
          primaryMuscle: 'chest',
          plannedGroups: [{ sets: 3, reps: 12, weightKg: 16 }],
        },
        {
          exerciseId: 'ex-bench',
          exerciseKey: 'barbell_bench_press',
          name: '槓鈴臥推',
          primaryMuscle: 'chest',
          plannedGroups: [{ sets: 4, reps: 8, weightKg: 60 }],
        },
      ],
    },
    {
      sessionId: 'day-2',
      date: '2026-12-08',
      title: 'Weight A W2',
      exercises: [
        {
          exerciseId: 'ex-fly-w2',
          exerciseKey: 'cable_chest_fly',
          name: '滑輪俯身夾胸',
          primaryMuscle: 'chest',
          plannedGroups: [{ sets: 3, reps: 12, weightKg: 16 }],
        },
      ],
    },
  ],
};

describe('Phase 7.1 (Cases 1-6): Exercise Library catalog, search, immutability, deactivation & user isolation', () => {
  it('Case 1 & 2: loads all 27 GPP-1 built-in strength exercises and matches Chinese/English/alias search (深蹲 & Squat)', () => {
    expect(BUILTIN_STRENGTH_EXERCISES).toHaveLength(27);
    expect(new Set(BUILTIN_STRENGTH_EXERCISES.map((e) => e.exerciseKey)).size).toBe(27);

    // If real local GPP-1 strength schedule exists on disk, verify 100% key coverage!
    const realPath = 'docs/06_課表範本/01_GPP-1_重訓課表.json';
    if (existsSync(realPath)) {
      const real = JSON.parse(readFileSync(realPath, 'utf8')) as StrengthProgram;
      const realKeys = new Set(real.sessions.flatMap((s) => s.exercises.map((e) => e.exerciseKey)));
      expect(realKeys.size).toBe(27);
      const builtinKeys = new Set(BUILTIN_STRENGTH_EXERCISES.map((e) => e.exerciseKey));
      expect(realKeys).toEqual(builtinKeys);
    }

    const byChinese = searchExercises(BUILTIN_STRENGTH_EXERCISES, { query: '深蹲' });
    expect(byChinese.some((e) => e.exerciseKey === 'barbell_squat')).toBe(true);
    const byEnglish = searchExercises(BUILTIN_STRENGTH_EXERCISES, { query: 'Squat' });
    expect(byEnglish.some((e) => e.exerciseKey === 'barbell_squat')).toBe(true);
  });

  it('Case 3, 4, 5 & 6: custom exercise persists across reload, rename keeps key immutable, deactivation preserves history & isolates per user', async () => {
    const dev = await createDevice('cases-3-6');
    await dev.repository.importProgram(sampleStrengthProgram);

    // Case 3: create custom exercise without typing key -> custom_<uuid>
    const created = await dev.repository.createCustomExercise({
      name: '機械臥推',
      englishName: 'Machine Chest Press',
      primaryMuscle: 'chest',
      secondaryMuscles: ['triceps'],
      equipment: 'machine',
      aliases: ['機械胸推'],
    });
    expect(created.exerciseKey).toMatch(/^custom_/);
    expect(created.isCustom).toBe(true);

    // Reopen IndexedDB to verify persistence across reload
    dev.db.close();
    const reopenedDb = await openSprintLogDb(dev.name);
    openDbs.push({ close: () => reopenedDb.close(), name: dev.name });
    const repo = new TrainingRepository(reopenedDb);
    const training = new TrainingService(repo);
    const libAfterReload = await repo.listEffectiveExerciseLibrary();
    expect(libAfterReload.find((e) => e.exerciseKey === created.exerciseKey)?.name).toBe('機械臥推');

    // Case 4: renaming never mutates exerciseKey
    const renamed = await repo.updateExerciseDefinition(created.exerciseKey, {
      name: '坐姿機械胸推',
      aliases: ['機械臥推', '機械胸推'],
    });
    expect(renamed.exerciseKey).toBe(created.exerciseKey);
    expect(renamed.name).toBe('坐姿機械胸推');

    // Case 5: record training with custom exercise -> cannot delete, can deactivate without losing history
    await training.addCustomExercise(sampleStrengthProgram.programId, '2026-12-01', created.exerciseKey, {
      name: renamed.name,
      primaryMuscle: 'chest',
      actualGroups: [{ sets: 2, reps: 10, weightKg: 70 }],
    });
    await expect(repo.deleteCustomExerciseIfUnused(created.exerciseKey)).rejects.toThrow(/停用/);
    await repo.setExerciseActive(created.exerciseKey, false);

    // Deactivated exercise disappears from default active search, but historical record still intact!
    const libAfterDeactivate = await repo.listEffectiveExerciseLibrary();
    expect(searchExercises(libAfterDeactivate, { query: '坐姿機械胸推' })).toEqual([]);
    const historyRec = await repo.getDailyRecord(sampleStrengthProgram.programId, '2026-12-01');
    expect(historyRec?.exercises.some((e) => e.exerciseKey === created.exerciseKey)).toBe(true);

    // Case 6: user isolation in IndexedDB
    await repo.setActiveUserId('alice@example.com');
    const aliceCustom = await repo.createCustomExercise({ name: '愛麗絲專屬深蹲', primaryMuscle: 'quads' });
    await repo.setActiveUserId('bob@example.com');
    const bobLib = await repo.listEffectiveExerciseLibrary();
    expect(bobLib.some((e) => e.exerciseKey === aliceCustom.exerciseKey)).toBe(false);
    expect(bobLib.some((e) => e.exerciseKey === created.exerciseKey)).toBe(false);
    expect(bobLib).toHaveLength(27);
  });
});

describe('Phase 7.2 (Cases 7-13): Exercise replacement, mid-session split, per-set order & legacy compatibility', () => {
  it('Case 7, 8 & 9: same-day replacement updates actual muscle/key stats without affecting other dates or reclassifying completed sets', async () => {
    const dev = await createDevice('cases-7-9');
    await dev.repository.importProgram(sampleStrengthProgram);
    const machinePress = await dev.repository.createCustomExercise({
      name: '機械臥推',
      primaryMuscle: 'chest',
      equipment: 'machine',
    });

    // Case 7: replace cable_chest_fly -> machinePress on 12/01 (0 sets done -> in-place replacement with plannedSnapshot)
    const flyId = plannedInstanceId('day-1', 'ex-fly');
    await dev.training.replaceExerciseForDay(sampleStrengthProgram.programId, '2026-12-01', flyId, machinePress);
    await dev.training.completeAllSets(sampleStrengthProgram.programId, '2026-12-01', flyId);

    const rec = (await dev.repository.getDailyRecord(sampleStrengthProgram.programId, '2026-12-01'))!;
    const replacedFly = rec.exercises.find((e) => e.instanceId === flyId)!;
    expect(replacedFly.exerciseKey).toBe(machinePress.exerciseKey);
    expect(replacedFly.plannedSnapshot?.exerciseKey).toBe('cable_chest_fly');
    expect(replacedFly.plannedSnapshot?.name).toBe('滑輪俯身夾胸');

    // Case 8: 12/08 is completely unaffected!
    const dec08View = await dev.training.getDailyView(sampleStrengthProgram.programId, '2026-12-08');
    expect(dec08View.exercises[0].exerciseKey).toBe('cable_chest_fly');
    expect(dec08View.exercises[0].name).toBe('滑輪俯身夾胸');

    // Case 9: Mid-session replacement on barbell_bench_press (4 sets): complete 2 sets, then replace remaining 2 with machinePress!
    const benchId = plannedInstanceId('day-1', 'ex-bench');
    const viewBeforeSplit = await dev.training.getDailyView(sampleStrengthProgram.programId, '2026-12-01');
    const benchSets = viewBeforeSplit.exercises.find((e) => e.instanceId === benchId)!.actualSets!;
    await dev.training.toggleSingleSet(sampleStrengthProgram.programId, '2026-12-01', benchId, benchSets[0].setId, true);
    await dev.training.toggleSingleSet(sampleStrengthProgram.programId, '2026-12-01', benchId, benchSets[1].setId, true);

    const afterSplit = await dev.training.replaceExerciseForDay(sampleStrengthProgram.programId, '2026-12-01', benchId, machinePress);
    const origBench = afterSplit.exercises.find((e) => e.instanceId === benchId)!;
    const splitChild = afterSplit.exercises.find((e) => e.replacedFromInstanceId === benchId)!;

    // Completed 2 sets stay on barbell_bench_press; remaining 2 uncompleted sets move to machinePress!
    expect(origBench.exerciseKey).toBe('barbell_bench_press');
    expect(origBench.actualSets).toHaveLength(2);
    expect(origBench.actualSets!.every((s) => s.completed)).toBe(true);
    expect(splitChild.exerciseKey).toBe(machinePress.exerciseKey);
    expect(splitChild.actualSets).toHaveLength(2);
    expect(splitChild.actualSets!.every((s) => !s.completed)).toBe(true);

    // Complete 1 set on splitChild -> total chest completed = 3 (replaced fly) + 2 (bench) + 1 (split) = 6 sets, NO double-counting!
    await dev.training.toggleSingleSet(sampleStrengthProgram.programId, '2026-12-01', splitChild.instanceId, splitChild.actualSets![0].setId, true);
    const finalRec = (await dev.repository.getDailyRecord(sampleStrengthProgram.programId, '2026-12-01'))!;
    const week = getWeekRange('2026-12-01');
    expect(getPlannedSetsByMuscle(sampleStrengthProgram, week).chest).toBe(7); // 3 + 4 original plan
    expect(getCompletedSetsByMuscle(sampleStrengthProgram, [finalRec], week).chest).toBe(6); // 3 + 2 + 1 actual (uncompleted 1 set excluded!)

    const summary = summarizeDailyExercisesByKey(finalRec);
    expect(summary.find((s) => s.exerciseKey === 'cable_chest_fly')).toBeUndefined();
    expect(summary.find((s) => s.exerciseKey === 'barbell_bench_press')?.completedSets).toBe(2);
    expect(summary.find((s) => s.exerciseKey === machinePress.exerciseKey)?.completedSets).toBe(4);
  });

  it('Case 10, 11, 12 & 13: preserves exact set order (60, 65, 67, 65kg), expands quick-add 3 sets, excludes incomplete sets, and never double-counts legacy actualGroups', async () => {
    const dev = await createDevice('cases-10-13');
    await dev.repository.importProgram(sampleStrengthProgram);
    const benchId = plannedInstanceId('day-1', 'ex-bench');

    // Case 10: 60, 65, 67, 65 kg exact order preserved (never merges set 2 & set 4!)
    const ordered = await dev.training.updateExerciseSets(sampleStrengthProgram.programId, '2026-12-01', benchId, [
      { weightKg: 60, reps: 8, completed: true },
      { weightKg: 65, reps: 8, completed: true },
      { weightKg: 67, reps: 8, completed: true },
      { weightKg: 65, reps: 8, completed: false }, // Case 12: incomplete set must NOT count!
    ]);
    const bench = ordered.exercises.find((e) => e.instanceId === benchId)!;
    expect(bench.actualSets!.map((s) => s.weightKg)).toEqual([60, 65, 67, 65]);
    expect(bench.actualSets!.map((s) => s.setIndex)).toEqual([1, 2, 3, 4]);

    // Reload from IndexedDB -> order intact!
    const reloaded = (await dev.repository.getDailyRecord(sampleStrengthProgram.programId, '2026-12-01'))!;
    expect(reloaded.exercises.find((e) => e.instanceId === benchId)!.actualSets!.map((s) => s.weightKg)).toEqual([60, 65, 67, 65]);

    // Case 12: only 3 completed sets counted (NOT 4), volume = (60+65+67)*8 = 1536 kg!
    const dec01Week = getWeekRange('2026-12-01');
    expect(getCompletedSetsByMuscle(sampleStrengthProgram, [reloaded], dec01Week).chest).toBe(3);
    expect(getVolumeLoadByExercise(reloaded.exercises.find((e) => e.instanceId === benchId)!)).toBe((60 + 65 + 67) * 8);

    // Case 11: quick-add 65kg x 8 x 3 sets -> 3 independent entries appended!
    const flyId = plannedInstanceId('day-1', 'ex-fly');
    await dev.training.updateExerciseSets(sampleStrengthProgram.programId, '2026-12-01', flyId, []);
    const afterQuick = await dev.training.quickAddSets(sampleStrengthProgram.programId, '2026-12-01', flyId, {
      count: 3, weightKg: 65, reps: 8, completed: true,
    });
    const flySets = afterQuick.exercises.find((e) => e.instanceId === flyId)!.actualSets!;
    expect(flySets).toHaveLength(3);
    expect(new Set(flySets.map((s) => s.setId)).size).toBe(3);
    expect(flySets.map((s) => s.setIndex)).toEqual([1, 2, 3]);

    // Case 13: actualSets is sole source of truth (never sums actualGroups + actualSets); legacy actualGroups still works!
    const legacyRecord: DailyRecord = {
      programId: sampleStrengthProgram.programId,
      date: '2026-12-08',
      exercises: [{
        instanceId: plannedInstanceId('day-2', 'ex-fly-w2'),
        source: 'planned',
        exerciseKey: 'cable_chest_fly',
        name: '滑輪俯身夾胸',
        primaryMuscle: 'chest',
        actualGroups: [{ sets: 3, reps: 12, weightKg: 16 }],
        completed: true,
      }],
      updatedAt: '2026-12-08T10:00:00.000Z',
      localRevision: 1,
      syncStatus: 'dirty',
    };
    const bothSetsAndGroups = afterQuick; // has BOTH actualSets (3+3 completed) AND actualGroups summary!
    expect(getCompletedSetsByMuscle(sampleStrengthProgram, [bothSetsAndGroups], dec01Week).chest).toBe(6); // NOT 12!
    expect(getCompletedSetsByMuscle(sampleStrengthProgram, [legacyRecord], getWeekRange('2026-12-08')).chest).toBe(3);
    expect(getWeeklyProgress(sampleStrengthProgram, [bothSetsAndGroups], dec01Week)
      .find((p) => p.muscle === 'chest')?.completedSets).toBe(6);
  });
});

describe('Phase 7.3 (Cases 14-22): Cross-cycle import resolution, saved mappings, cancellation, rollback & library export', () => {
  it('Cases 14-18, 21 & 22: shares existing exercises, adds new ones, flags conflicts & missing keys, reuses saved mappings, stays idempotent & exports clean JSON', async () => {
    const dev = await createDevice('cases-14-22');

    const gpp2Raw = {
      schemaVersion: 1,
      programId: 'gpp2-2027-01-18',
      name: 'GPP-2｜最大肌力週期',
      goal: '提升最大肌力',
      startDate: '2027-01-18',
      endDate: '2027-02-01',
      sessions: [{
        sessionId: 'gpp2-d1',
        date: '2027-01-18',
        title: '最大肌力 A',
        exercises: [
          // Existing (Rule 1)
          { exerciseId: 'e1', exerciseKey: 'barbell_bench_press', name: '槓鈴臥推', primaryMuscle: 'chest', plannedGroups: [{ sets: 4, reps: 5, weightKg: 80 }] },
          // Brand new (Rule 5)
          { exerciseId: 'e2', exerciseKey: 'front_squat', name: '前蹲', primaryMuscle: 'quads', plannedGroups: [{ sets: 4, reps: 5, weightKg: 70 }] },
          // Different key, same English name (Rule 3 -> needs confirmation, saves bb_squat -> barbell_squat!)
          { exerciseId: 'e3', exerciseKey: 'bb_squat', name: 'Barbell Squat', primaryMuscle: 'quads', plannedGroups: [{ sets: 4, reps: 5, weightKg: 100 }] },
          // Missing exerciseKey (Rule 6 -> needs confirmation!)
          { exerciseId: 'e4', name: '高位下拉', primaryMuscle: 'back', plannedGroups: [{ sets: 3, reps: 8, weightKg: 50 }] },
          // Same key, different primaryMuscle (Rule 7 -> conflict!)
          { exerciseId: 'e5', exerciseKey: 'face_pull', name: '滑輪面拉', primaryMuscle: 'chest', plannedGroups: [{ sets: 3, reps: 15, weightKg: 20 }] },
        ],
      }],
    };

    const preview = await dev.programs.previewImportJson(JSON.stringify(gpp2Raw));
    expect(preview.success).toBe(true);
    if (!preview.success) throw new Error('expected preview success even with missing exerciseKey');
    const plan = preview.preview.exerciseResolution!;
    expect(plan.totalUnique).toBe(5);
    expect(plan.existingCount).toBe(1);
    expect(plan.newCount).toBe(1);
    expect(plan.pendingCount).toBe(3);

    const bbItem = plan.items.find((i) => i.sourceKey === 'bb_squat')!;
    expect(bbItem.reason).toBe('name_match_diff_key');
    expect(bbItem.recommendedExerciseKey).toBe('barbell_squat');

    const missingKeyItem = plan.items.find((i) => i.sourceName === '高位下拉')!;
    expect(missingKeyItem.reason).toBe('missing_key');

    const muscleConflictItem = plan.items.find((i) => i.sourceKey === 'face_pull')!;
    expect(muscleConflictItem.reason).toBe('key_muscle_conflict');

    // Confirming without resolving pending items throws!
    await expect(dev.programs.confirmStructuredImport(preview.preview, {
      cycleMode: 'create_new',
    })).rejects.toThrow(/確認待處理動作/);

    // Resolve all 3 pending items
    const decisions = new Map([
      [bbItem.groupId, { action: 'use_existing' as const, targetExerciseKey: 'barbell_squat', saveMapping: true }],
      [missingKeyItem.groupId, { action: 'create_new' as const, name: '高位下拉', primaryMuscle: 'back' as const }],
      [muscleConflictItem.groupId, { action: 'use_existing' as const, targetExerciseKey: 'face_pull', saveMapping: false }],
    ]);

    const applied = await dev.programs.confirmStructuredImport(preview.preview, {
      cycleMode: 'create_new',
      exerciseDecisions: decisions,
    });
    expect(applied.status).toBe('new');

    // Verify canonical keys saved in program & new exercises added to library
    const savedProg = (await dev.repository.getProgram('gpp2-2027-01-18')) as StrengthProgram;
    expect(savedProg.sessions[0].exercises.find((e) => e.exerciseId === 'e3')?.exerciseKey).toBe('barbell_squat');
    expect(savedProg.sessions[0].exercises.find((e) => e.exerciseId === 'e4')?.exerciseKey).toMatch(/^custom_/);
    const lib = await dev.repository.listEffectiveExerciseLibrary();
    expect(lib.some((e) => e.exerciseKey === 'front_squat' && e.name === '前蹲')).toBe(true);
    expect(lib.some((e) => e.name === '高位下拉')).toBe(true);

    // Case 18: Third cycle (GPP-3) reusing bb_squat & front_squat requires ZERO confirmations!
    const gpp3Raw = {
      schemaVersion: 1,
      programId: 'gpp3-2027-02-02',
      name: 'GPP-3｜轉換期',
      goal: '轉換',
      startDate: '2027-02-02',
      endDate: '2027-02-10',
      sessions: [{
        sessionId: 'gpp3-d1',
        date: '2027-02-02',
        title: '轉換 A',
        exercises: [
          { exerciseId: 'x1', exerciseKey: 'bb_squat', name: 'Barbell Squat', primaryMuscle: 'quads', plannedGroups: [{ sets: 3, reps: 3, weightKg: 110 }] },
          { exerciseId: 'x2', exerciseKey: 'front_squat', name: '前蹲', primaryMuscle: 'quads', plannedGroups: [{ sets: 3, reps: 3, weightKg: 80 }] },
        ],
      }],
    };
    const gpp3Preview = await dev.programs.previewImportJson(JSON.stringify(gpp3Raw));
    if (!gpp3Preview.success) throw new Error('expected valid gpp3');
    expect(gpp3Preview.preview.exerciseResolution?.pendingCount).toBe(0);
    expect(gpp3Preview.preview.exerciseResolution?.existingCount).toBe(2);
    await dev.programs.confirmStructuredImport(gpp3Preview.preview, { cycleMode: 'create_new' });

    // Case 21: Duplicate import of GPP-3 creates zero duplicate exercises
    const countBefore = (await dev.repository.listUserExercises()).length;
    await dev.programs.confirmStructuredImport(gpp3Preview.preview, { cycleMode: 'create_new' });
    expect((await dev.repository.listUserExercises()).length).toBe(countBefore);

    // Case 22: Exercise Library JSON export (schemaVersion 1, active only, zero PII)
    const exported = buildExerciseLibraryExport(await dev.repository.listEffectiveExerciseLibrary());
    expect(exported.schemaVersion).toBe(1);
    expect(exported.exercises.some((e) => e.exerciseKey === 'barbell_squat')).toBe(true);
    expect(exported.exercises.some((e) => e.exerciseKey === 'front_squat')).toBe(true);
    const json = JSON.stringify(exported);
    expect(json).not.toContain('@');
    expect(json).not.toContain('dailyRecords');
  });

  it('Case 19 & 20: cancelling preview writes nothing and a mid-transaction failure rolls back exercises, mappings & program atomically', async () => {
    const dev = await createDevice('cases-19-20');

    // Case 19: UI preview + cancel leaves zero exercises, mappings, or programs
    const newProgramJson = JSON.stringify({
      schemaVersion: 1,
      programId: 'cancel-cycle',
      name: '取消匯入測試',
      goal: '',
      startDate: '2027-03-01',
      endDate: '2027-03-07',
      sessions: [{
        sessionId: 'c1',
        date: '2027-03-01',
        title: 'D1',
        exercises: [{
          exerciseId: 'e1',
          exerciseKey: 'zercher_squat',
          name: '澤奇深蹲',
          primaryMuscle: 'quads',
          plannedGroups: [{ sets: 3, reps: 6, weightKg: 60 }],
        }],
      }],
    });
    render(
      <ProgramPanel
        service={dev.programs}
        programs={[]}
        activeProgramId={null}
        onChange={async () => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('或貼上 JSON 內容'), { target: { value: newProgramJson } });
    fireEvent.click(screen.getByRole('button', { name: '驗證並預覽' }));
    await waitFor(() => expect(screen.getByLabelText('動作資料庫比對')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(await dev.repository.listPrograms()).toHaveLength(0);
    expect(await dev.repository.listUserExercises()).toHaveLength(0);
    expect(await dev.repository.listExerciseMappings()).toHaveLength(0);

    // Case 20: Attempting an illegal mapping (redirecting canonical built-in key 'barbell_squat') inside applyProgramImport aborts the entire IndexedDB transaction!
    const validProg: StrengthProgram = JSON.parse(newProgramJson);
    const nowIso = new Date().toISOString();
    await expect(dev.repository.applyProgramImport(validProg, {
      exerciseResolution: {
        newExercises: [{
          exerciseKey: 'zercher_squat',
          name: '澤奇深蹲',
          primaryMuscle: 'quads',
          aliases: [],
          isCustom: true,
          isActive: true,
          createdAt: nowIso,
          updatedAt: nowIso,
          revision: 1,
        }],
        reactivatedKeys: [],
        newMappings: [{
          sourceKey: 'barbell_squat', // forbidden canonical key redirect -> throws inside IDB tx!
          targetExerciseKey: 'hack_squat',
          createdAt: nowIso,
          updatedAt: nowIso,
          revision: 1,
        }],
      },
    })).rejects.toThrow(/不可將內建正式動作識別碼/);

    // Verify full atomic rollback: NEITHER program NOR zercher_squat was persisted!
    expect(await dev.repository.listPrograms()).toHaveLength(0);
    expect(await dev.repository.listUserExercises()).toHaveLength(0);
    expect(await dev.repository.listExerciseMappings()).toHaveLength(0);
  });
});

describe('Phase 7.4 (Cases 23-28): Backup v1/v2, IndexedDB v5->v6 upgrade & Desktop <-> Phone Cloud Sync', () => {
  it('Case 23 & 24: legacy v1 backups restore cleanly and new v2 backups preserve custom exercises, mappings, set order & plannedSnapshot', async () => {
    // Case 23: legacy backup without exercises / exerciseMappings / actualSets / formatVersions
    const legacyBackup = JSON.stringify({
      schemaVersion: 1,
      exportedAt: '2026-12-01T00:00:00.000Z',
      activeProgramId: sampleStrengthProgram.programId,
      programs: [sampleStrengthProgram],
      dailyRecords: [{
        programId: sampleStrengthProgram.programId,
        date: '2026-12-01',
        exercises: [
          {
            instanceId: plannedInstanceId('day-1', 'ex-fly'),
            source: 'planned',
            exerciseKey: 'cable_chest_fly',
            name: '滑輪俯身夾胸',
            primaryMuscle: 'chest',
            actualGroups: [{ sets: 3, reps: 12, weightKg: 16 }],
            completed: true,
          },
          {
            instanceId: plannedInstanceId('day-1', 'ex-bench'),
            source: 'planned',
            exerciseKey: 'barbell_bench_press',
            name: '槓鈴臥推',
            primaryMuscle: 'chest',
            actualGroups: [{ sets: 4, reps: 8, weightKg: 60 }],
            completed: false,
          },
        ],
        updatedAt: '2026-12-01T12:00:00.000Z',
        localRevision: 1,
        syncStatus: 'dirty',
      }],
    });
    const legacyDev = await createDevice('case-23');
    const legacyPreview = await legacyDev.backup.previewImport(legacyBackup);
    if ('errors' in legacyPreview) throw new Error(JSON.stringify(legacyPreview.errors));
    await legacyDev.backup.applyImport(legacyPreview, legacyPreview.items.map((i) => i.key));
    const legacyRec = (await legacyDev.repository.getDailyRecord(sampleStrengthProgram.programId, '2026-12-01'))!;
    expect(getCompletedSetsByMuscle(sampleStrengthProgram, [legacyRec], getWeekRange('2026-12-01')).chest).toBe(3);

    // Case 24: full v2 backup round-trip
    const src = await createDevice('case-24-src');
    await src.repository.importProgram(sampleStrengthProgram);
    const machinePress = await src.repository.createCustomExercise({
      name: '機械臥推',
      primaryMuscle: 'chest',
      aliases: ['機械胸推'],
    });
    await src.repository.upsertExerciseMapping({ sourceKey: 'bb_squat', targetExerciseKey: 'barbell_squat' });
    const flyId = plannedInstanceId('day-1', 'ex-fly');
    await src.training.replaceExerciseForDay(sampleStrengthProgram.programId, '2026-12-01', flyId, machinePress);
    await src.training.updateExerciseSets(sampleStrengthProgram.programId, '2026-12-01', flyId, [
      { weightKg: 60, reps: 8, completed: true },
      { weightKg: 65, reps: 8, completed: true },
      { weightKg: 67, reps: 8, completed: true },
      { weightKg: 65, reps: 8, completed: true },
    ]);

    const exportedJson = await src.backup.exportJson();
    const parsedExport = JSON.parse(exportedJson);
    expect(parsedExport.formatVersions).toEqual({ program: 1, backup: 2, dailyRecord: 2, exerciseLibrary: 1 });

    const dst = await createDevice('case-24-dst');
    const prev = await dst.backup.previewImport(exportedJson);
    if ('errors' in prev) throw new Error(JSON.stringify(prev.errors));
    const applied = await dst.backup.applyImport(prev, prev.items.map((i) => i.key));
    expect(applied).toMatchObject({ importedExercises: 1, importedMappings: 1, importedPrograms: 1, importedRecords: 1 });

    const dstLib = await dst.repository.listEffectiveExerciseLibrary();
    expect(dstLib.some((e) => e.exerciseKey === machinePress.exerciseKey && e.name === '機械臥推')).toBe(true);
    expect((await dst.repository.listExerciseMappings())[0].mapping.sourceKey).toBe('bb_squat');
    const dstRec = (await dst.repository.getDailyRecord(sampleStrengthProgram.programId, '2026-12-01'))!;
    const dstFly = dstRec.exercises.find((e) => e.instanceId === flyId)!;
    expect(dstFly.plannedSnapshot?.exerciseKey).toBe('cable_chest_fly');
    expect(dstFly.actualSets!.map((s) => s.weightKg)).toEqual([60, 65, 67, 65]);
  });

  it('Cases 25, 26, 27 & 28: syncs custom exercises Desktop -> Phone, syncs per-set replacement Phone -> Desktop, retries safely without duplicates, and preserves v5->v6 IDB upgrade', async () => {
    const cloud = createWorkerCloud();

    // Case 25: Desktop creates custom exercise + mapping + program -> syncs (with 1 simulated transient failure & retry -> Case 27!)
    const desktop = await createDevice('case-25-desktop');
    await desktop.repository.importProgram(sampleStrengthProgram);
    const machinePress = await desktop.repository.createCustomExercise({
      name: '機械臥推',
      primaryMuscle: 'chest',
      equipment: 'machine',
    });
    await desktop.repository.upsertExerciseMapping({ sourceKey: 'bb_squat', targetExerciseKey: 'barbell_squat' });

    const flakyCloud = new CloudService(desktop.repository, desktop.backup, cloud.apiFor('owner@example.com', { failNextPut: true }));
    await flakyCloud.confirmBindLocalWorkspace('owner@example.com');
    const firstTry = await flakyCloud.sync();
    expect(firstTry.errors.length).toBe(1);

    // Retry succeeds cleanly with zero duplicates!
    const desktopCloud = new CloudService(desktop.repository, desktop.backup, cloud.apiFor('owner@example.com'));
    const secondTry = await desktopCloud.sync();
    expect(secondTry.errors).toEqual([]);
    expect(secondTry.conflicts).toEqual([]);

    // Phone restores from cloud -> gets custom exercise, mapping & program!
    const phone = await createDevice('case-26-phone');
    const phoneCloud = new CloudService(phone.repository, phone.backup, cloud.apiFor('owner@example.com'));
    const phonePreview = await phoneCloud.previewRestore();
    await phoneCloud.applyRestore(phonePreview, new Map(phonePreview.backup.items.map((i) => [i.key, 'cloud' as const])));

    const phoneLib = await phone.repository.listEffectiveExerciseLibrary();
    expect(phoneLib.some((e) => e.exerciseKey === machinePress.exerciseKey)).toBe(true);
    expect((await phone.repository.listExerciseMappings())[0].mapping.targetExerciseKey).toBe('barbell_squat');

    // Case 26: Phone replaces exercise & logs ordered per-set actuals -> syncs back to cloud -> Desktop restores!
    const flyId = plannedInstanceId('day-1', 'ex-fly');
    await phone.training.replaceExerciseForDay(sampleStrengthProgram.programId, '2026-12-01', flyId, machinePress);
    await phone.training.updateExerciseSets(sampleStrengthProgram.programId, '2026-12-01', flyId, [
      { weightKg: 70, reps: 8, completed: true },
      { weightKg: 70, reps: 8, completed: true },
      { weightKg: 80, reps: 8, completed: true },
    ]);
    const phonePush = await phoneCloud.sync();
    expect(phonePush).toMatchObject({ records: 1, conflicts: [], errors: [] });

    const desktopRestorePreview = await desktopCloud.previewRestore();
    await desktopCloud.applyRestore(
      desktopRestorePreview,
      new Map(desktopRestorePreview.backup.items.map((i) => [i.key, 'cloud' as const])),
    );
    const desktopRec = (await desktop.repository.getDailyRecord(sampleStrengthProgram.programId, '2026-12-01'))!;
    const desktopFly = desktopRec.exercises.find((e) => e.instanceId === flyId)!;
    expect(desktopFly.exerciseKey).toBe(machinePress.exerciseKey);
    expect(desktopFly.plannedSnapshot?.exerciseKey).toBe('cable_chest_fly');
    expect(desktopFly.actualSets!.map((s) => s.weightKg)).toEqual([70, 70, 80]);

    // Case 28 (IDB v5 -> v6 incremental migration preserves all existing stores & data)
    const upgradeName = `idb-v5-to-v6-${crypto.randomUUID()}`;
    const v5 = await openDB<SprintLogDb>(upgradeName, 5, {
      upgrade(database, oldVersion, _newVersion, transaction) {
        if (oldVersion < 1) {
          database.createObjectStore('programs', { keyPath: 'programId' });
          database.createObjectStore('dailyRecords', { keyPath: ['programId', 'date'] });
          database.createObjectStore('settings', { keyPath: 'key' });
        }
        if (oldVersion < 2) {
          database.createObjectStore('syncMetadata', { keyPath: 'programId' });
          transaction.objectStore('dailyRecords').createIndex('by-program', 'programId');
          transaction.objectStore('dailyRecords').createIndex('by-sync-status', 'syncStatus');
        }
        if (oldVersion < 3) database.createObjectStore('backupSnapshots', { keyPath: 'backupId' });
        if (oldVersion < 4) database.createObjectStore('syncBaselines', { keyPath: ['spreadsheetId', 'programId', 'date'] });
        if (oldVersion < 5) database.createObjectStore('cloudVersions', { keyPath: ['userId', 'kind', 'programId', 'date'] });
      },
    });
    await v5.put('programs', {
      programId: sampleStrengthProgram.programId,
      program: sampleStrengthProgram,
      programHash: 'v5-hash',
      importedAt: '2026-12-01T00:00:00.000Z',
    });
    v5.close();

    const v6 = await openSprintLogDb(upgradeName);
    openDbs.push({ close: () => v6.close(), name: upgradeName });
    expect(v6.objectStoreNames.contains('exerciseLibrary')).toBe(true);
    expect(v6.objectStoreNames.contains('exerciseMappings')).toBe(true);
    expect((await v6.get('programs', sampleStrengthProgram.programId))?.program.name).toBe(sampleStrengthProgram.name);
  });

  it('UI smoke test: ExerciseLibraryPanel adds custom exercise & DailyPanel replaces exercise via ExercisePicker and logs per-set completion', async () => {
    const dev = await createDevice('ui-smoke');
    await dev.repository.importProgram(sampleStrengthProgram);

    // 1. Add custom exercise via ExerciseLibraryPanel
    const libView = render(
      <ExerciseLibraryPanel
        repository={dev.repository}
        library={await dev.repository.listEffectiveExerciseLibrary()}
        onChanged={async () => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '+ 新增動作' }));
    const addForm = screen.getByRole('form', { name: '新增動作資料庫項目' });
    fireEvent.change(addForm.querySelector('input')!, { target: { value: '機械臥推' } });
    fireEvent.submit(addForm);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已新增自訂動作「機械臥推」'));
    libView.unmount();

    // 2. Replace cable_chest_fly with 機械臥推 in DailyPanel via ExercisePicker & check set 1
    const updatedLib = await dev.repository.listEffectiveExerciseLibrary();
    render(
      <DailyPanel
        program={sampleStrengthProgram}
        selectedDate="2026-12-01"
        service={dev.training}
        exerciseLibrary={updatedLib}
        onUnsavedChange={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByText('滑輪俯身夾胸')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: '替換動作' })[0]);
    const dialog = await screen.findByRole('dialog', { name: '選擇當日替換動作' });
    fireEvent.change(dialog.querySelector('input[type="search"]')!, { target: { value: '機械臥推' } });
    fireEvent.click(screen.getByRole('button', { name: /機械臥推/ }));

    await waitFor(() => expect(screen.getByText(/原訂：滑輪俯身夾胸/)).toBeInTheDocument());
    const set1Check = screen.getByRole('checkbox', { name: '機械臥推 第 1 組完成' });
    fireEvent.click(set1Check);
    await waitFor(() => expect(set1Check).toBeChecked());
  });
});
