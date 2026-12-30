import {
  findSimilarExercises,
  generateCustomExerciseKey,
  isValidExerciseKeyFormat,
  normalizeExerciseSearchText,
  stripTrainingCues,
} from './exercises';
import { MUSCLE_GROUPS } from './types';
import type { ExerciseDefinition, ExerciseKeyMapping, MuscleGroup } from './types';

export type ResolutionReason =
  | 'exact_match'
  | 'saved_mapping'
  | 'new_exercise'
  | 'missing_key'
  | 'key_name_mismatch'
  | 'key_muscle_conflict'
  | 'name_match_diff_key'
  | 'similar_name'
  | 'inactive_exercise';

export type ExerciseResolutionItem = Readonly<{
  groupId: string;
  sourceKey: string;
  sourceName: string;
  normalizedName: string;
  primaryMuscle: MuscleGroup | null;
  occurrences: number;
  status: 'existing' | 'new' | 'needs_confirmation';
  reason: ResolutionReason;
  recommendedExerciseKey?: string;
  candidates: readonly ExerciseDefinition[];
  existingByKey?: ExerciseDefinition;
  message: string;
}>;

export type ExerciseResolutionPlan = Readonly<{
  totalUnique: number;
  existingCount: number;
  newCount: number;
  pendingCount: number;
  items: readonly ExerciseResolutionItem[];
  rawInput: Record<string, unknown>;
}>;

export type ExerciseResolutionDecision =
  | Readonly<{ action: 'use_existing'; targetExerciseKey: string; saveMapping?: boolean; reactivate?: boolean }>
  | Readonly<{ action: 'create_new'; exerciseKey?: string; name?: string; primaryMuscle?: MuscleGroup }>;

export type AppliedResolutionOutput = Readonly<{
  resolvedRawProgram: Record<string, unknown>;
  newExercises: readonly ExerciseDefinition[];
  reactivatedKeys: readonly string[];
  newMappings: readonly ExerciseKeyMapping[];
}>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMuscleGroup(value: unknown): value is MuscleGroup {
  return typeof value === 'string' && (MUSCLE_GROUPS as readonly string[]).includes(value);
}

function isKnownNameForDefinition(sourceName: string, def: ExerciseDefinition): boolean {
  const srcNorm = normalizeExerciseSearchText(sourceName);
  if (!srcNorm) return false;
  if (normalizeExerciseSearchText(def.name) === srcNorm) return true;
  if (def.englishName && normalizeExerciseSearchText(def.englishName) === srcNorm) return true;
  return def.aliases.some((alias) => normalizeExerciseSearchText(alias) === srcNorm);
}

function groupKeyOf(sourceKey: string, sourceName: string, muscle: MuscleGroup | null): string {
  return JSON.stringify([sourceKey.trim(), normalizeExerciseSearchText(sourceName), muscle ?? '']);
}

/**
 * Inspect raw strength JSON before strict schema validation to build a deduplicated
 * Exercise Resolution plan (handles missing exerciseKey, saved mappings, similar names,
 * key/muscle conflicts, and deactivated exercises).
 */
export function buildExerciseResolutionPlan(
  rawInput: unknown,
  library: readonly ExerciseDefinition[],
  mappings: readonly ExerciseKeyMapping[],
): ExerciseResolutionPlan | null {
  if (!isPlainRecord(rawInput) || !Array.isArray(rawInput.sessions)) return null;

  // Only run strength exercise resolution on non-running inputs
  if (rawInput.trainingType === 'running' || 'missingPlanDates' in rawInput || 'fieldNotes' in rawInput) {
    return null;
  }
  const hasRunningPhase = rawInput.sessions.some(
    (s) => isPlainRecord(s) && Array.isArray(s.exercises) && s.exercises.some((e) => isPlainRecord(e) && 'phase' in e),
  );
  if (hasRunningPhase) return null;

  const byKey = new Map(library.map((item) => [item.exerciseKey, item]));
  const mappingBySource = new Map(mappings.map((item) => [item.sourceKey, item]));

  const uniqueMap = new Map<string, {
    groupId: string;
    sourceKey: string;
    sourceName: string;
    primaryMuscle: MuscleGroup | null;
    occurrences: number;
  }>();

  for (const session of rawInput.sessions) {
    if (!isPlainRecord(session) || !Array.isArray(session.exercises)) continue;
    for (const exercise of session.exercises) {
      if (!isPlainRecord(exercise)) continue;
      const sourceKey = typeof exercise.exerciseKey === 'string' ? exercise.exerciseKey.trim() : '';
      const sourceName = typeof exercise.name === 'string' ? exercise.name.trim() : '';
      const primaryMuscle = isMuscleGroup(exercise.primaryMuscle) ? exercise.primaryMuscle : null;
      if (!sourceName && !sourceKey) continue;
      const gid = groupKeyOf(sourceKey, sourceName, primaryMuscle);
      const existing = uniqueMap.get(gid);
      if (existing) {
        existing.occurrences += 1;
      } else {
        uniqueMap.set(gid, {
          groupId: gid,
          sourceKey,
          sourceName,
          primaryMuscle,
          occurrences: 1,
        });
      }
    }
  }

  const items: ExerciseResolutionItem[] = [];

  for (const entry of uniqueMap.values()) {
    const cleanName = stripTrainingCues(entry.sourceName) || entry.sourceName;
    const similar = findSimilarExercises(library, entry.sourceName);
    const activeCandidates = similar.filter((s) => s.exercise.isActive).map((s) => s.exercise);
    const exactNameMatch = similar.find((s) => s.matchKind === 'exact_name' || s.matchKind === 'alias');

    // Rule 6: Missing exerciseKey
    if (!entry.sourceKey) {
      items.push({
        groupId: entry.groupId,
        sourceKey: '',
        sourceName: entry.sourceName,
        normalizedName: cleanName,
        primaryMuscle: entry.primaryMuscle,
        occurrences: entry.occurrences,
        status: 'needs_confirmation',
        reason: 'missing_key',
        recommendedExerciseKey: exactNameMatch?.exercise.isActive ? exactNameMatch.exercise.exerciseKey : undefined,
        candidates: activeCandidates,
        message: exactNameMatch?.exercise.isActive
          ? `缺少 exerciseKey，建議對應既有動作「${exactNameMatch.exercise.name}」或建立新動作`
          : '缺少 exerciseKey，請選擇既有動作或建立新自訂動作',
      });
      continue;
    }

    // Check saved source key mapping first (if sourceKey is not itself a canonical key)
    const directDef = byKey.get(entry.sourceKey);
    const savedMapping = !directDef ? mappingBySource.get(entry.sourceKey) : undefined;
    if (savedMapping) {
      const targetDef = byKey.get(savedMapping.targetExerciseKey);
      if (targetDef) {
        if (!targetDef.isActive) {
          items.push({
            groupId: entry.groupId,
            sourceKey: entry.sourceKey,
            sourceName: entry.sourceName,
            normalizedName: cleanName,
            primaryMuscle: entry.primaryMuscle,
            occurrences: entry.occurrences,
            status: 'needs_confirmation',
            reason: 'inactive_exercise',
            recommendedExerciseKey: targetDef.exerciseKey,
            candidates: [targetDef, ...activeCandidates],
            existingByKey: targetDef,
            message: `已保存對應至停用動作「${targetDef.name}」，請選擇重新啟用或改用其他動作`,
          });
        } else {
          items.push({
            groupId: entry.groupId,
            sourceKey: entry.sourceKey,
            sourceName: entry.sourceName,
            normalizedName: cleanName,
            primaryMuscle: entry.primaryMuscle,
            occurrences: entry.occurrences,
            status: 'existing',
            reason: 'saved_mapping',
            recommendedExerciseKey: targetDef.exerciseKey,
            candidates: [targetDef],
            existingByKey: targetDef,
            message: `依已保存對應關係套用「${targetDef.name}」（${targetDef.exerciseKey}）`,
          });
        }
        continue;
      }
    }

    // Rules 1, 2, 7, 8: exerciseKey exists in library
    if (directDef) {
      // Rule 8: deactivated exercise
      if (!directDef.isActive) {
        items.push({
          groupId: entry.groupId,
          sourceKey: entry.sourceKey,
          sourceName: entry.sourceName,
          normalizedName: cleanName,
          primaryMuscle: entry.primaryMuscle,
          occurrences: entry.occurrences,
          status: 'needs_confirmation',
          reason: 'inactive_exercise',
          recommendedExerciseKey: directDef.exerciseKey,
          candidates: [directDef, ...activeCandidates],
          existingByKey: directDef,
          message: `動作「${directDef.name}」（${directDef.exerciseKey}）已停用，請選擇重新啟用或改用其他動作`,
        });
        continue;
      }

      // Rule 7: same key but different primaryMuscle
      if (entry.primaryMuscle && entry.primaryMuscle !== directDef.primaryMuscle) {
        items.push({
          groupId: entry.groupId,
          sourceKey: entry.sourceKey,
          sourceName: entry.sourceName,
          normalizedName: cleanName,
          primaryMuscle: entry.primaryMuscle,
          occurrences: entry.occurrences,
          status: 'needs_confirmation',
          reason: 'key_muscle_conflict',
          recommendedExerciseKey: directDef.exerciseKey,
          candidates: [directDef, ...activeCandidates.filter((c) => c.exerciseKey !== directDef.exerciseKey)],
          existingByKey: directDef,
          message: `Key「${entry.sourceKey}」已存在且主肌群為 ${directDef.primaryMuscle}，與課表 ${entry.primaryMuscle} 衝突，請確認對應或建立新動作`,
        });
        continue;
      }

      // Rule 1 & Rule 2 (known name / cue-only difference / alias -> auto reuse)
      if (isKnownNameForDefinition(entry.sourceName, directDef)) {
        items.push({
          groupId: entry.groupId,
          sourceKey: entry.sourceKey,
          sourceName: entry.sourceName,
          normalizedName: cleanName,
          primaryMuscle: entry.primaryMuscle,
          occurrences: entry.occurrences,
          status: 'existing',
          reason: 'exact_match',
          recommendedExerciseKey: directDef.exerciseKey,
          candidates: [directDef],
          existingByKey: directDef,
          message: `沿用既有動作「${directDef.name}」（${directDef.exerciseKey}）`,
        });
        continue;
      }

      // Rule 2: same key, different non-alias name -> needs confirmation (never silently overwrite!)
      items.push({
        groupId: entry.groupId,
        sourceKey: entry.sourceKey,
        sourceName: entry.sourceName,
        normalizedName: cleanName,
        primaryMuscle: entry.primaryMuscle,
        occurrences: entry.occurrences,
        status: 'needs_confirmation',
        reason: 'key_name_mismatch',
        recommendedExerciseKey: directDef.exerciseKey,
        candidates: [directDef, ...activeCandidates.filter((c) => c.exerciseKey !== directDef.exerciseKey)],
        existingByKey: directDef,
        message: `Key「${entry.sourceKey}」已對應「${directDef.name}」，但課表名稱為「${entry.sourceName}」，請確認沿用既有動作或建立新動作`,
      });
      continue;
    }

    // Rule 3: different key, exact same name or alias -> recommend existing, await confirmation
    if (exactNameMatch) {
      items.push({
        groupId: entry.groupId,
        sourceKey: entry.sourceKey,
        sourceName: entry.sourceName,
        normalizedName: cleanName,
        primaryMuscle: entry.primaryMuscle,
        occurrences: entry.occurrences,
        status: 'needs_confirmation',
        reason: 'name_match_diff_key',
        recommendedExerciseKey: exactNameMatch.exercise.exerciseKey,
        candidates: [exactNameMatch.exercise, ...activeCandidates.filter((c) => c.exerciseKey !== exactNameMatch.exercise.exerciseKey)],
        message: `名稱與既有動作「${exactNameMatch.exercise.name}」（${exactNameMatch.exercise.exerciseKey}）相同，建議對應或建立新動作`,
      });
      continue;
    }

    // Rule 4: different key, similar name -> offer candidates or create new
    if (activeCandidates.length > 0) {
      items.push({
        groupId: entry.groupId,
        sourceKey: entry.sourceKey,
        sourceName: entry.sourceName,
        normalizedName: cleanName,
        primaryMuscle: entry.primaryMuscle,
        occurrences: entry.occurrences,
        status: 'needs_confirmation',
        reason: 'similar_name',
        recommendedExerciseKey: activeCandidates[0].exerciseKey,
        candidates: activeCandidates,
        message: `與既有動作「${activeCandidates[0].name}」名稱相近，請確認對應既有動作或建立新動作`,
      });
      continue;
    }

    // Rule 5: brand new exerciseKey and name -> auto-queue for addition on confirm
    items.push({
      groupId: entry.groupId,
      sourceKey: entry.sourceKey,
      sourceName: entry.sourceName,
      normalizedName: cleanName,
      primaryMuscle: entry.primaryMuscle,
      occurrences: entry.occurrences,
      status: 'new',
      reason: 'new_exercise',
      candidates: [],
      message: `全新動作，確認匯入後將新增至動作資料庫（${entry.sourceKey}）`,
    });
  }

  return {
    totalUnique: items.length,
    existingCount: items.filter((item) => item.status === 'existing').length,
    newCount: items.filter((item) => item.status === 'new').length,
    pendingCount: items.filter((item) => item.status === 'needs_confirmation').length,
    items,
    rawInput: structuredClone(rawInput),
  };
}

/**
 * Apply confirmed ExerciseResolutionDecisions to the raw program JSON and collect new exercises,
 * reactivations, and source-key mappings to persist atomically with the program import.
 */
export function applyExerciseResolutions(
  plan: ExerciseResolutionPlan,
  decisions: ReadonlyMap<string, ExerciseResolutionDecision>,
  library: readonly ExerciseDefinition[],
  now = new Date(),
): AppliedResolutionOutput {
  const nowIso = now.toISOString();
  const byKey = new Map(library.map((item) => [item.exerciseKey, item]));
  const resolvedByGroup = new Map<string, { exerciseKey: string; primaryMuscle?: MuscleGroup }>();
  const newExercises: ExerciseDefinition[] = [];
  const createdKeys = new Set<string>();
  const reactivatedKeys = new Set<string>();
  const newMappings: ExerciseKeyMapping[] = [];

  for (const item of plan.items) {
    const decision = decisions.get(item.groupId);

    if (item.status === 'existing' && !decision) {
      const key = item.recommendedExerciseKey ?? item.sourceKey;
      resolvedByGroup.set(item.groupId, { exerciseKey: key });
      continue;
    }

    if (item.status === 'new' && !decision) {
      const key = isValidExerciseKeyFormat(item.sourceKey) && !byKey.has(item.sourceKey) && !createdKeys.has(item.sourceKey)
        ? item.sourceKey
        : generateCustomExerciseKey();
      if (!item.primaryMuscle) {
        throw new Error(`新動作「${item.sourceName}」缺少有效的主要肌群`);
      }
      createdKeys.add(key);
      const aliases = item.sourceName !== item.normalizedName ? [item.sourceName] : [];
      newExercises.push({
        exerciseKey: key,
        name: item.normalizedName || item.sourceName,
        primaryMuscle: item.primaryMuscle,
        aliases,
        isCustom: true,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
        revision: 1,
      });
      resolvedByGroup.set(item.groupId, { exerciseKey: key });
      continue;
    }

    if (!decision) {
      throw new Error(`請先確認待處理動作：「${item.sourceName || item.sourceKey}」`);
    }

    if (decision.action === 'use_existing') {
      const target = byKey.get(decision.targetExerciseKey);
      if (!target) {
        throw new Error(`找不到指定的既有動作：${decision.targetExerciseKey}`);
      }
      if (!target.isActive) {
        if (!decision.reactivate) {
          throw new Error(`動作「${target.name}」目前為停用狀態，請選擇重新啟用或改選其他動作`);
        }
        reactivatedKeys.add(target.exerciseKey);
      }
      resolvedByGroup.set(item.groupId, {
        exerciseKey: target.exerciseKey,
        primaryMuscle: target.primaryMuscle,
      });
      // Save source key mapping only when sourceKey is non-empty, differs from target,
      // and does NOT redirect an already-used canonical key in the library!
      if (
        decision.saveMapping !== false
        && item.sourceKey
        && item.sourceKey !== target.exerciseKey
        && !byKey.has(item.sourceKey)
      ) {
        newMappings.push({
          sourceKey: item.sourceKey,
          targetExerciseKey: target.exerciseKey,
          sourceName: item.sourceName,
          createdAt: nowIso,
          updatedAt: nowIso,
          revision: 1,
        });
      }
      continue;
    }

    // decision.action === 'create_new'
    const desiredName = (decision.name ?? item.normalizedName ?? item.sourceName).trim();
    const desiredMuscle = decision.primaryMuscle ?? item.primaryMuscle;
    if (!desiredName) throw new Error('新動作名稱不可空白');
    if (!desiredMuscle) throw new Error(`新動作「${desiredName}」必須指定主要肌群`);
    let newKey = (decision.exerciseKey ?? '').trim();
    if (!newKey) {
      newKey = item.sourceKey && isValidExerciseKeyFormat(item.sourceKey) && !byKey.has(item.sourceKey) && !createdKeys.has(item.sourceKey)
        ? item.sourceKey
        : generateCustomExerciseKey();
    } else if (byKey.has(newKey) || createdKeys.has(newKey)) {
      newKey = generateCustomExerciseKey();
    }
    createdKeys.add(newKey);
    const aliases = item.sourceName && item.sourceName !== desiredName ? [item.sourceName] : [];
    newExercises.push({
      exerciseKey: newKey,
      name: desiredName,
      primaryMuscle: desiredMuscle,
      aliases,
      isCustom: true,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
      revision: 1,
    });
    resolvedByGroup.set(item.groupId, { exerciseKey: newKey, primaryMuscle: desiredMuscle });
  }

  // Rewrite raw program exercises to canonical resolved exerciseKey
  const cloned = structuredClone(plan.rawInput);
  if (Array.isArray(cloned.sessions)) {
    for (const session of cloned.sessions) {
      if (!isPlainRecord(session) || !Array.isArray(session.exercises)) continue;
      for (const exercise of session.exercises) {
        if (!isPlainRecord(exercise)) continue;
        const sourceKey = typeof exercise.exerciseKey === 'string' ? exercise.exerciseKey.trim() : '';
        const sourceName = typeof exercise.name === 'string' ? exercise.name.trim() : '';
        const primaryMuscle = isMuscleGroup(exercise.primaryMuscle) ? exercise.primaryMuscle : null;
        const gid = groupKeyOf(sourceKey, sourceName, primaryMuscle);
        const resolved = resolvedByGroup.get(gid);
        if (resolved) {
          exercise.exerciseKey = resolved.exerciseKey;
          if (resolved.primaryMuscle) {
            exercise.primaryMuscle = resolved.primaryMuscle;
          }
        }
      }
    }
  }

  return {
    resolvedRawProgram: cloned,
    newExercises,
    reactivatedKeys: Array.from(reactivatedKeys),
    newMappings,
  };
}
