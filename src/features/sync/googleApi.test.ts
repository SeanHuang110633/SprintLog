import 'fake-indexeddb/auto';
import { deleteDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSprintLogDb } from '../../db';
import { TrainingRepository } from '../../db/repository';
import { GoogleApiError, GoogleSheetsApi } from './googleApi';

let name: string;
let db: Awaited<ReturnType<typeof openSprintLogDb>>;
let repository: TrainingRepository;
beforeEach(async () => {
  name = `google-api-${crypto.randomUUID()}`;
  db = await openSprintLogDb(name);
  repository = new TrainingRepository(db);
});

it('creates a private spreadsheet, persists only its ID, and never sends local data', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ spreadsheetId: 'new-sheet', properties: { title: '重練訓練紀錄' } }), { status: 200 }));
  const api = new GoogleSheetsApi(fetcher);
  const result = await api.createPrivateSpreadsheet('temporary-token');
  await repository.setSpreadsheetId(result.spreadsheetId);
  expect(await repository.getSpreadsheetId()).toBe('new-sheet');
  expect(fetcher).toHaveBeenCalledWith('https://sheets.googleapis.com/v4/spreadsheets?fields=spreadsheetId,properties.title', {
    method: 'POST', body: JSON.stringify({ properties: { title: '重練訓練紀錄' } }),
    headers: { Authorization: 'Bearer temporary-token', 'Content-Type': 'application/json' },
  });
  expect(JSON.stringify(await db.getAll('settings'))).not.toContain('temporary-token');
});

it.each([[401, 'unauthorized'], [403, 'forbidden'], [404, 'missing']])('classifies %i and leaves local records unchanged', async (status, kind) => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response('', { status }));
  const api = new GoogleSheetsApi(fetcher);
  await repository.setSpreadsheetId('existing-sheet');
  await expect(api.getSpreadsheet('temporary-token', 'existing-sheet')).rejects.toMatchObject({ kind, status });
  expect(await repository.getSpreadsheetId()).toBe('existing-sheet');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]?.[0]).toContain('existing-sheet');
});

it('calls fetch with the browser global receiver', async () => {
  const fetcher = vi.fn<typeof fetch>(async function (this: unknown) {
    if (this !== globalThis) throw new TypeError('Illegal invocation');
    return new Response(JSON.stringify({ spreadsheetId: 'new-sheet' }));
  });
  await expect(new GoogleSheetsApi(fetcher).createPrivateSpreadsheet('temporary-token'))
    .resolves.toMatchObject({ spreadsheetId: 'new-sheet' });
});

it('does not leak Google error bodies or access tokens into user-facing errors', async () => {
  const api = new GoogleSheetsApi(async () => new Response('temporary-token and private data', { status: 403 }));
  await expect(api.getSpreadsheet('temporary-token', 'id')).rejects.toEqual(new GoogleApiError('forbidden', 403));
});

afterEach(async () => { db.close(); await deleteDB(name); });
