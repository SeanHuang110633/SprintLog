import { expect, it, vi } from 'vitest';
import { SheetsClient } from './sheets';

it('uses Sheets v4 paths, RAW values, and the stable hidden columns', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    if (url.includes(':batchUpdate')) return new Response(JSON.stringify({ replies: [{ addSheet: { properties: { sheetId: 7, title: '週期' } } }] }));
    if (url.includes('/values/') && init?.method !== 'PUT') return new Response(JSON.stringify({ values: [['日期', '__record_json', '__record_updated_at', '__record_version']] }));
    if (url.includes('/values/')) return new Response(JSON.stringify({ updatedCells: 4 }));
    return new Response(JSON.stringify({ sheets: [{ properties: { sheetId: 1, title: 'Sheet1' } }] }));
  });
  const client = new SheetsClient('book', 'test-token', fetcher);
  expect(await client.sheets()).toEqual([{ sheetId: 1, title: 'Sheet1' }]);
  await client.createProgramSheet('週期', [{ sheetId: 1, title: 'Sheet1' }]);
  await client.ensureHeaders('週期', ['squat']);
  const values = calls.filter((call) => call.init.method === 'PUT');
  expect(values).toHaveLength(2);
  expect(values.every((call) => call.url.includes('valueInputOption=RAW'))).toBe(true);
  expect(values[1].url).toContain('!E1%3AH1');
  expect(JSON.parse(String(values[1].init.body)).values[0]).toHaveLength(4);
  const batches = calls.filter((call) => call.url.includes(':batchUpdate'));
  expect(JSON.parse(String(batches[1].init.body)).requests[0].updateDimensionProperties.range)
    .toMatchObject({ sheetId: 7, startIndex: 1, endIndex: 4 });
  expect(calls.every((call) => (call.init.headers as Record<string, string>).Authorization === 'Bearer test-token')).toBe(true);
});
