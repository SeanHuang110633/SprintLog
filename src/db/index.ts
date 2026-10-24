import { openDB } from 'idb';
import { DATABASE_VERSION, upgradeSchema } from './migrations';
import type { SprintLogDb } from './schema';

export const DEFAULT_DATABASE_NAME = 'sprint-training-log';

export function openSprintLogDb(name = DEFAULT_DATABASE_NAME) {
  return openDB<SprintLogDb>(name, DATABASE_VERSION, { upgrade: upgradeSchema });
}
