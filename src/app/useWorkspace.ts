import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BUILTIN_STRENGTH_EXERCISES } from '../data/builtinExercises';
import { openSprintLogDb } from '../db';
import { groupProgramsByCycle, TrainingRepository } from '../db/repository';
import type { CycleSummary } from '../db/repository';
import type { StoredProgram } from '../db/schema';
import { getCycleId, getTrainingType } from '../domain/types';
import type { ExerciseDefinition } from '../domain/types';
import { BackupService } from '../features/backup/service';
import { CloudApi, CloudApiError } from '../features/cloud/api';
import { ProgramService } from '../features/programs/service';
import { TrainingService } from '../features/training/service';

type Services = Readonly<{
  programs: ProgramService;
  training: TrainingService;
  backup: BackupService;
  repository: TrainingRepository;
}>;

export type WorkspaceAuthStatus =
  | 'checking'
  | 'local_unbound'
  | 'verified'
  | 'offline_owner'
  | 'network_fallback'
  | 'account_mismatch'
  | 'auth_required'
  | 'verify_failed';

const RECHECK_THROTTLE_MS = 15_000;

export function useWorkspace(externalCloudApi?: CloudApi) {
  const cloudApi = useMemo(() => externalCloudApi ?? new CloudApi(), [externalCloudApi]);
  const [services, setServices] = useState<Services | null>(null);
  const [programs, setPrograms] = useState<readonly StoredProgram[]>([]);
  const [activeProgramId, setActiveProgramId] = useState<string | null>(null);
  const [activeCycleId, setActiveCycleId] = useState<string | null>(null);
  const [exerciseLibrary, setExerciseLibrary] = useState<readonly ExerciseDefinition[]>(BUILTIN_STRENGTH_EXERCISES);
  const [recentExerciseKeys, setRecentExerciseKeys] = useState<readonly string[]>([]);
  const [activeUserId, setActiveUserId] = useState<string>('local');
  const [localOwnerUserId, setLocalOwnerUserId] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<WorkspaceAuthStatus>('checking');
  const [authMessage, setAuthMessage] = useState<string | null>(null);
  const [verifiedCloudUserId, setVerifiedCloudUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const identityInFlightRef = useRef(false);
  const lastIdentityCheckRef = useRef(0);
  const mountedRef = useRef(true);

  const loadWorkspaceState = useCallback(async (
    svc: Services,
    nextAuthStatus: WorkspaceAuthStatus,
    nextAuthMessage: string | null,
    nextVerifiedUser: string | null,
  ) => {
    const [currentUserId, ownerUserId] = await Promise.all([
      svc.repository.getActiveUserId(),
      svc.repository.getLocalOwnerUserId(),
    ]);
    const ownerMismatch = ownerUserId !== null && currentUserId !== ownerUserId;
    const locked = ownerMismatch
      || nextAuthStatus === 'checking'
      || nextAuthStatus === 'account_mismatch'
      || nextAuthStatus === 'auth_required'
      || nextAuthStatus === 'verify_failed';

    const library = await svc.repository.listEffectiveExerciseLibrary();
    const [all, selectedProgram, selectedCycle, recentKeys] = locked
      ? [[], null, null, []] as const
      : await Promise.all([
        svc.programs.listPrograms(),
        svc.programs.getActiveProgramId(),
        svc.programs.getActiveCycleId(),
        svc.repository.getRecentExerciseKeys(),
      ]);
    if (!mountedRef.current) return;

    const fallbackProgram = all.find((entry) => entry.programId === selectedProgram) ?? all[0] ?? null;
    const resolvedCycleId = selectedCycle && all.some((entry) => getCycleId(entry.program) === selectedCycle)
      ? selectedCycle
      : (fallbackProgram ? getCycleId(fallbackProgram.program) : null);

    setPrograms(all);
    setActiveProgramId(fallbackProgram?.programId ?? null);
    setActiveCycleId(resolvedCycleId);
    setExerciseLibrary(library);
    setRecentExerciseKeys(recentKeys);
    setActiveUserId(currentUserId);
    setLocalOwnerUserId(ownerUserId);
    setAuthStatus(ownerMismatch ? 'account_mismatch' : nextAuthStatus);
    setAuthMessage(nextAuthMessage);
    setVerifiedCloudUserId(nextVerifiedUser);
  }, []);

  /**
   * Lightweight Cloudflare Access identity verification (`GET /api/me`).
   * - Never uploads, downloads, or mutates training data.
   * - Never auto-binds unbound local data (leaves explicit user confirmation intact).
   * - Never treats 401/403, server verification failures, or account mismatch as offline!
   */
  const verifyIdentity = useCallback(async (
    svc: Services,
    options: Readonly<{ force?: boolean; silentIfThrottled?: boolean }> = {},
  ) => {
    const now = Date.now();
    if (identityInFlightRef.current) return;
    if (!options.force && options.silentIfThrottled && now - lastIdentityCheckRef.current < RECHECK_THROTTLE_MS) {
      return;
    }
    identityInFlightRef.current = true;
    lastIdentityCheckRef.current = now;
    try {
      const [currentUserId, ownerUserId] = await Promise.all([
        svc.repository.getActiveUserId(),
        svc.repository.getLocalOwnerUserId(),
      ]);

      // Case 1: Unbound local device -> never block local-first use, never auto-bind or auto-sync!
      if (ownerUserId === null) {
        let detectedUser: string | null = null;
        if (navigator.onLine) {
          try {
            const identity = await cloudApi.identity();
            detectedUser = identity.userId.trim().toLowerCase();
          } catch {
            // Unbound device has no protected cloud owner yet; stay in local-first mode.
          }
        }
        await loadWorkspaceState(svc, 'local_unbound', null, detectedUser);
        return;
      }

      // Case 2: Bound device & genuinely offline
      if (!navigator.onLine) {
        if (currentUserId === ownerUserId) {
          await loadWorkspaceState(
            svc,
            'offline_owner',
            '目前離線，已以原綁定帳戶離線模式開啟本機資料；恢復連線後將自動重新確認雲端身分。',
            null,
          );
        } else {
          await loadWorkspaceState(
            svc,
            'account_mismatch',
            '目前離線且本機作用帳戶與資料擁有者不一致，工作區維持鎖定。',
            null,
          );
        }
        return;
      }

      // Case 3: Bound device & online -> MUST verify via lightweight GET /api/me before exposing private data!
      try {
        const identity = await cloudApi.identity();
        const verified = identity.userId.trim().toLowerCase();
        if (verified === ownerUserId) {
          if (currentUserId !== verified) {
            await svc.repository.switchActiveUserContext(verified);
          }
          await loadWorkspaceState(svc, 'verified', null, verified);
        } else {
          // Account changed in Cloudflare Access -> immediately isolate exercise library & lock owner's workspace!
          await svc.repository.switchActiveUserContext(verified);
          await loadWorkspaceState(
            svc,
            'account_mismatch',
            `Cloudflare Access 目前登入為 ${verified}，與本機資料擁有者（${ownerUserId}）不一致，已立即鎖定原帳戶工作區。`,
            verified,
          );
        }
      } catch (reason) {
        const status = reason instanceof CloudApiError ? reason.status : 0;
        const msg = reason instanceof Error ? reason.message : '無法驗證雲端身分';

        if (status === 401 || status === 403) {
          // Auth expired or forbidden -> NEVER treat as offline; lock bound workspace!
          await loadWorkspaceState(
            svc,
            'auth_required',
            `${msg}（HTTP ${status}）。為保護原帳戶私人資料，已鎖定本機工作區；請重新通過 Cloudflare Access 登入後重新確認身分。`,
            null,
          );
        } else if (status === 0) {
          // Genuine network error (cannot reach endpoint)
          if (currentUserId === ownerUserId) {
            await loadWorkspaceState(
              svc,
              'network_fallback',
              '目前無法連線驗證雲端身分（網路錯誤），暫以本機原帳戶離線檢視；網路恢復後將自動重新確認。',
              null,
            );
          } else {
            await loadWorkspaceState(
              svc,
              'account_mismatch',
              '網路無法連線且目前作用帳戶與資料擁有者不一致，工作區維持鎖定。',
              null,
            );
          }
        } else {
          // Server / JWKS verification failure (5xx / 502 / 503) -> NEVER unlock as offline!
          await loadWorkspaceState(
            svc,
            'verify_failed',
            `雲端身分驗證暫時失敗（${msg}，HTTP ${status}），為確保隔離安全已暫時鎖定工作區，請稍後重試。`,
            null,
          );
        }
      }
    } finally {
      identityInFlightRef.current = false;
    }
  }, [cloudApi, loadWorkspaceState]);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    let close: (() => void) | undefined;
    void openSprintLogDb().then(async (db) => {
      if (!active) { db.close(); return; }
      close = () => db.close();
      const repository = new TrainingRepository(db);
      const svc: Services = {
        programs: new ProgramService(repository),
        training: new TrainingService(repository),
        backup: new BackupService(db),
        repository,
      };
      // Run identity check BEFORE exposing services/programs so there is ZERO flash of another account's data!
      await verifyIdentity(svc, { force: true });
      if (!active) return;
      setServices(svc);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : '無法開啟本機資料庫');
    });
    return () => {
      active = false;
      mountedRef.current = false;
      close?.();
    };
  }, [verifyIdentity]);

  // Re-verify identity when browser regains focus, tab becomes visible, or network comes back online.
  useEffect(() => {
    if (!services) return;
    const onFocus = () => { void verifyIdentity(services, { silentIfThrottled: true }); };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void verifyIdentity(services, { silentIfThrottled: true });
      }
    };
    const onOnline = () => { void verifyIdentity(services, { force: true }); };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [services, verifyIdentity]);

  const refresh = useCallback(async () => {
    if (!services) return;
    const [currentUserId, ownerUserId] = await Promise.all([
      services.repository.getActiveUserId(),
      services.repository.getLocalOwnerUserId(),
    ]);
    const nextStatus: WorkspaceAuthStatus = ownerUserId === null
      ? 'local_unbound'
      : (currentUserId !== ownerUserId
        ? 'account_mismatch'
        : (authStatus === 'auth_required' || authStatus === 'verify_failed'
          ? authStatus
          : (navigator.onLine ? 'verified' : 'offline_owner')));
    await loadWorkspaceState(services, nextStatus, authMessage, verifiedCloudUserId);
  }, [services, loadWorkspaceState, authStatus, authMessage, verifiedCloudUserId]);

  const recheckIdentity = useCallback(async () => {
    if (!services) return;
    await verifyIdentity(services, { force: true });
  }, [services, verifyIdentity]);

  const cycles: readonly CycleSummary[] = useMemo(() => groupProgramsByCycle(programs), [programs]);

  const activeCycle = useMemo(
    () => cycles.find((cycle) => cycle.cycleId === activeCycleId) ?? cycles[0] ?? null,
    [cycles, activeCycleId],
  );

  const activeCyclePrograms = useMemo(
    () => (activeCycle ? activeCycle.programs.map((entry) => entry.program) : []),
    [activeCycle],
  );

  const activeProgram = useMemo(() => {
    if (!activeCycle) return undefined;
    const strength = activeCycle.programs.find((entry) => getTrainingType(entry.program) === 'strength');
    return (strength ?? activeCycle.programs[0])?.program;
  }, [activeCycle]);

  const workspaceLocked = authStatus === 'checking'
    || authStatus === 'account_mismatch'
    || authStatus === 'auth_required'
    || authStatus === 'verify_failed'
    || Boolean(localOwnerUserId && activeUserId !== localOwnerUserId);

  return {
    services,
    cloudApi,
    programs,
    cycles,
    activeProgramId,
    activeCycleId: activeCycle?.cycleId ?? null,
    activeCycle,
    activeCyclePrograms,
    activeProgram,
    exerciseLibrary,
    recentExerciseKeys,
    activeUserId,
    localOwnerUserId,
    verifiedCloudUserId,
    authStatus,
    authMessage,
    workspaceLocked,
    error,
    refresh,
    recheckIdentity,
  };
}
