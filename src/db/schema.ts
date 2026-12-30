import type { DBSchema } from 'idb';
import type { DailyRecord, ExerciseDefinition, ExerciseKeyMapping, Program } from '../domain/types';

export const DEFAULT_LOCAL_USER_ID = 'local';

export type StoredProgram = Readonly<{
  programId: string;
  program: Program;
  programHash: string;
  importedAt: string;
  metadataSyncStatus?: 'dirty' | 'synced';
}>;

export type StoredExerciseDefinition = Readonly<{
  userId: string;
  exerciseKey: string;
  definition: ExerciseDefinition;
  syncStatus?: 'dirty' | 'synced';
}>;

export type StoredExerciseMapping = Readonly<{
  userId: string;
  sourceKey: string;
  mapping: ExerciseKeyMapping;
  syncStatus?: 'dirty' | 'synced';
}>;

export type SyncMetadata = Readonly<{
  programId: string;
  spreadsheetId?: string;
  sheetId?: number;
  syncedRevision?: number;
  cloudHash?: string;
  lastSyncedAt?: string;
}>;

export type SyncBaseline = Readonly<{
  spreadsheetId: string;
  programId: string;
  date: string;
  raw: string;
  syncedAt: string;
}>;

export type Setting =
  | Readonly<{ key: 'activeProgramId'; value: string }>
  | Readonly<{ key: 'activeCycleId'; value: string }>
  | Readonly<{ key: 'activeUserId'; value: string }>
  | Readonly<{ key: 'localOwnerUserId'; value: string }>
  | Readonly<{ key: 'spreadsheetId'; value: string }>
  | Readonly<{ key: 'uiPreferences'; value: Record<string, boolean> }>;

export type BackupSnapshot = Readonly<{
  backupId: string;
  createdAt: string;
  json: string;
}>;

export type CloudVersion = Readonly<{
  userId: string;
  kind: 'program' | 'record' | 'exercise' | 'mapping';
  programId: string;
  date: string;
  revision: number;
  fingerprint: string;
}>;

export interface SprintLogDb extends DBSchema {
  programs: { key: string; value: StoredProgram };
  dailyRecords: {
    key: [string, string];
    value: DailyRecord;
    indexes: { 'by-program': string; 'by-sync-status': string };
  };
  syncMetadata: { key: string; value: SyncMetadata };
  syncBaselines: { key: [string, string, string]; value: SyncBaseline };
  settings: { key: string; value: Setting };
  backupSnapshots: { key: string; value: BackupSnapshot };
  cloudVersions: { key: [string, string, string, string]; value: CloudVersion };
  exerciseLibrary: {
    key: [string, string];
    value: StoredExerciseDefinition;
    indexes: { 'by-user': string };
  };
  exerciseMappings: {
    key: [string, string];
    value: StoredExerciseMapping;
    indexes: { 'by-user': string };
  };
}
