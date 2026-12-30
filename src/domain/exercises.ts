import { BUILTIN_EXERCISE_MAP, BUILTIN_STRENGTH_EXERCISES } from '../data/builtinExercises';
import type { ExerciseDefinition, MuscleGroup } from './types';

export const EXERCISE_LIBRARY_EXPORT_SCHEMA_VERSION = 1 as const;

export type ExerciseLibraryExportItem = Readonly<{
  exerciseKey: string;
  name: string;
  englishName?: string;
  primaryMuscle: MuscleGroup;
  secondaryMuscles?: readonly MuscleGroup[];
  equipment?: string;
  aliases: readonly string[];
}>;

export type ExerciseLibraryExportData = Readonly<{
  schemaVersion: 1;
  exportedAt: string;
  exercises: readonly ExerciseLibraryExportItem[];
}>;

/**
 * Strip trailing training cues such as "（每側）", "（負重待填）", "（每側30–45秒）", "(per side)"
 * without modifying the underlying exercise identity.
 */
export function stripTrainingCues(name: string): string {
  return name
    .replace(/[（(][^）)]*(?:每側|單側|負重待填|待填|秒|次|組|per side|each side)[^）)]*[）)]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeExerciseSearchText(value: string): string {
  return stripTrainingCues(value)
    .toLowerCase()
    .replace(/[\s_\-–—()（）,，、.。]/g, '');
}

/** Generate a stable custom exercise key so users never need to type English keys manually. */
export function generateCustomExerciseKey(): string {
  return `custom_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function isValidExerciseKeyFormat(key: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{1,63}$/i.test(key.trim());
}

/** Merge built-in catalog with user-defined custom exercises and overrides (by exerciseKey). */
export function mergeExerciseLibrary(userExercises: readonly ExerciseDefinition[]): readonly ExerciseDefinition[] {
  const byKey = new Map<string, ExerciseDefinition>();
  for (const builtin of BUILTIN_STRENGTH_EXERCISES) {
    byKey.set(builtin.exerciseKey, builtin);
  }
  for (const custom of userExercises) {
    byKey.set(custom.exerciseKey, custom);
  }
  return Array.from(byKey.values());
}

export function isBuiltinExerciseKey(exerciseKey: string): boolean {
  return BUILTIN_EXERCISE_MAP.has(exerciseKey);
}

/** Search exercises by Chinese name, English name, exerciseKey, aliases, and optional primary muscle filter. */
export function searchExercises(
  library: readonly ExerciseDefinition[],
  options: Readonly<{
    query?: string;
    muscle?: MuscleGroup | 'all';
    includeInactive?: boolean;
    recentKeys?: readonly string[];
  }> = {},
): readonly ExerciseDefinition[] {
  const { query = '', muscle = 'all', includeInactive = false, recentKeys = [] } = options;
  const trimmed = query.trim().toLowerCase();
  const normalizedQuery = normalizeExerciseSearchText(trimmed);
  const recentRank = new Map(recentKeys.map((key, idx) => [key, idx]));

  const filtered = library.filter((item) => {
    if (!includeInactive && !item.isActive) return false;
    if (muscle !== 'all' && item.primaryMuscle !== muscle) return false;
    if (!trimmed) return true;

    const haystacks = [
      item.name,
      item.englishName ?? '',
      item.exerciseKey,
      ...item.aliases,
    ];
    return haystacks.some((h) => {
      const lower = h.toLowerCase();
      if (lower.includes(trimmed)) return true;
      if (normalizedQuery && normalizeExerciseSearchText(h).includes(normalizedQuery)) return true;
      return false;
    });
  });

  return [...filtered].sort((a, b) => {
    if (trimmed) {
      const aExact = isExactMatch(a, trimmed, normalizedQuery) ? 0 : 1;
      const bExact = isExactMatch(b, trimmed, normalizedQuery) ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
    }
    const aRecent = recentRank.has(a.exerciseKey) ? recentRank.get(a.exerciseKey)! : Number.MAX_SAFE_INTEGER;
    const bRecent = recentRank.has(b.exerciseKey) ? recentRank.get(b.exerciseKey)! : Number.MAX_SAFE_INTEGER;
    if (aRecent !== bRecent) return aRecent - bRecent;
    return a.name.localeCompare(b.name, 'zh-Hant');
  });
}

function isExactMatch(item: ExerciseDefinition, rawLower: string, normalized: string): boolean {
  if (item.exerciseKey.toLowerCase() === rawLower) return true;
  if (normalizeExerciseSearchText(item.name) === normalized) return true;
  if (item.englishName && normalizeExerciseSearchText(item.englishName) === normalized) return true;
  return item.aliases.some((alias) => normalizeExerciseSearchText(alias) === normalized);
}

/** Find existing exercises with exact or similar names / aliases (used to warn on custom creation and import resolution). */
export function findSimilarExercises(
  library: readonly ExerciseDefinition[],
  name: string,
  excludeKey?: string,
): readonly Readonly<{ exercise: ExerciseDefinition; matchKind: 'exact_name' | 'alias' | 'similar' }>[] {
  const norm = normalizeExerciseSearchText(name);
  if (!norm) return [];
  const results: { exercise: ExerciseDefinition; matchKind: 'exact_name' | 'alias' | 'similar' }[] = [];

  for (const exercise of library) {
    if (excludeKey && exercise.exerciseKey === excludeKey) continue;
    const exNameNorm = normalizeExerciseSearchText(exercise.name);
    const exEnNorm = exercise.englishName ? normalizeExerciseSearchText(exercise.englishName) : '';
    const aliasNorms = exercise.aliases.map(normalizeExerciseSearchText).filter(Boolean);

    if (exNameNorm === norm || (exEnNorm && exEnNorm === norm)) {
      results.push({ exercise, matchKind: 'exact_name' });
      continue;
    }
    if (aliasNorms.includes(norm)) {
      results.push({ exercise, matchKind: 'alias' });
      continue;
    }
    // Substring similarity for non-trivial names (>= 2 chars)
    if (norm.length >= 2) {
      const candidates = [exNameNorm, exEnNorm, ...aliasNorms].filter((c) => c.length >= 2);
      if (candidates.some((c) => c.includes(norm) || norm.includes(c))) {
        results.push({ exercise, matchKind: 'similar' });
      }
    }
  }

  const order = { exact_name: 0, alias: 1, similar: 2 } as const;
  return results.sort((a, b) => order[a.matchKind] - order[b.matchKind]);
}

/** Build AI-ready Exercise Library JSON export (active built-in + custom exercises only; zero PII/private logs). */
export function buildExerciseLibraryExport(
  library: readonly ExerciseDefinition[],
  now = new Date(),
): ExerciseLibraryExportData {
  const active = library
    .filter((item) => item.isActive)
    .sort((a, b) => a.exerciseKey.localeCompare(b.exerciseKey));

  return {
    schemaVersion: EXERCISE_LIBRARY_EXPORT_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    exercises: active.map((item) => ({
      exerciseKey: item.exerciseKey,
      name: item.name,
      ...(item.englishName ? { englishName: item.englishName } : {}),
      primaryMuscle: item.primaryMuscle,
      ...(item.secondaryMuscles?.length ? { secondaryMuscles: [...item.secondaryMuscles] } : {}),
      ...(item.equipment ? { equipment: item.equipment } : {}),
      aliases: [...item.aliases],
    })),
  };
}
