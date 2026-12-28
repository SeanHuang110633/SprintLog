import type { DBSchema } from 'idb';
import type { DailyRecord, Program } from '../domain/types';

export type StoredProgram = Readonly<{
  programId: string;
  program: Program;
  programHash: string;
  importedAt: string;
  metadataSyncStatus?: 'dirty' | 'synced';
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
  | Readonly<{ key: 'spreadsheetId'; value: string }>
  | Readonly<{ key: 'uiPreferences'; value: Record<string, boolean> }>;

export type BackupSnapshot = Readonly<{
  backupId: string;
  createdAt: string;
  json: string;
}>;

export type CloudVersion = Readonly<{
  userId: string;
  kind: 'program' | 'record';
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
}
