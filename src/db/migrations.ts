import type { OpenDBCallbacks } from 'idb';
import type { SprintLogDb } from './schema';

export const DATABASE_VERSION = 6;

/** Each version only adds schema. Existing rows are never cleared or rewritten. */
export const upgradeSchema: NonNullable<OpenDBCallbacks<SprintLogDb>['upgrade']> = (
  database,
  oldVersion,
  _newVersion,
  transaction,
) => {
  if (oldVersion < 1) {
    database.createObjectStore('programs', { keyPath: 'programId' });
    database.createObjectStore('dailyRecords', { keyPath: ['programId', 'date'] });
    database.createObjectStore('settings', { keyPath: 'key' });
  }
  if (oldVersion < 2) {
    database.createObjectStore('syncMetadata', { keyPath: 'programId' });
    const records = transaction.objectStore('dailyRecords');
    records.createIndex('by-program', 'programId');
    records.createIndex('by-sync-status', 'syncStatus');
  }
  if (oldVersion < 3) {
    database.createObjectStore('backupSnapshots', { keyPath: 'backupId' });
  }
  if (oldVersion < 4) {
    database.createObjectStore('syncBaselines', { keyPath: ['spreadsheetId', 'programId', 'date'] });
  }
  if (oldVersion < 5) {
    database.createObjectStore('cloudVersions', { keyPath: ['userId', 'kind', 'programId', 'date'] });
  }
  if (oldVersion < 6) {
    const library = database.createObjectStore('exerciseLibrary', { keyPath: ['userId', 'exerciseKey'] });
    library.createIndex('by-user', 'userId');
    const mappings = database.createObjectStore('exerciseMappings', { keyPath: ['userId', 'sourceKey'] });
    mappings.createIndex('by-user', 'userId');
  }
};
