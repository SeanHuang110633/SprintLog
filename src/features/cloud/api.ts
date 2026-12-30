import type { DailyRecord, ExerciseDefinition, ExerciseKeyMapping, Program } from '../../domain/types';
import type { CloudItem, CloudSnapshot } from './protocol';

export class CloudApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init });
  } catch {
    throw new CloudApiError('無法連接雲端，請檢查網路後重試', 0);
  }
  if (!response.ok) {
    const messages: Record<number, string> = {
      400: '雲端拒絕資料格式，請先下載本機備份',
      401: '請先通過 Cloudflare Access 登入',
      403: '目前帳號沒有存取權限',
      404: '雲端資料不存在',
      409: '雲端資料已由其他裝置更新，請預覽並處理衝突',
      413: '資料超過雲端單筆大小限制',
      429: '雲端免費額度或請求上限已達，稍後再試',
    };
    throw new CloudApiError(messages[response.status] ?? '雲端暫時無法處理，稍後再試', response.status);
  }
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new CloudApiError('雲端 API 尚未就緒，或 Cloudflare Access 需要重新登入', 401);
  }
  try { return await response.json() as T; }
  catch { throw new CloudApiError('雲端回應格式不正確，請稍後重試', 502); }
}

function putHeaders(expectedUserId?: string): Record<string, string> {
  return expectedUserId
    ? { 'Content-Type': 'application/json', 'X-Expected-User': expectedUserId }
    : { 'Content-Type': 'application/json' };
}

export type CloudIdentity = Readonly<{
  authenticated: true;
  userId: string;
}>;

export class CloudApi {
  identity(): Promise<CloudIdentity> { return request('/api/me'); }

  snapshot(): Promise<CloudSnapshot> { return request('/api/snapshot'); }

  putProgram(program: Program, expectedRevision: number | null, expectedUserId?: string): Promise<CloudItem<Program>> {
    return request(`/api/programs/${encodeURIComponent(program.programId)}`, {
      method: 'PUT', headers: putHeaders(expectedUserId),
      body: JSON.stringify({ expectedRevision, data: program }),
    });
  }

  putRecord(record: DailyRecord, expectedRevision: number | null, expectedUserId?: string): Promise<CloudItem<DailyRecord>> {
    return request(`/api/records/${encodeURIComponent(record.programId)}/${encodeURIComponent(record.date)}`, {
      method: 'PUT', headers: putHeaders(expectedUserId),
      body: JSON.stringify({ expectedRevision, data: record }),
    });
  }

  putExercise(exercise: ExerciseDefinition, expectedRevision: number | null, expectedUserId?: string): Promise<CloudItem<ExerciseDefinition>> {
    return request(`/api/exercises/${encodeURIComponent(exercise.exerciseKey)}`, {
      method: 'PUT', headers: putHeaders(expectedUserId),
      body: JSON.stringify({ expectedRevision, data: exercise }),
    });
  }

  putMapping(mapping: ExerciseKeyMapping, expectedRevision: number | null, expectedUserId?: string): Promise<CloudItem<ExerciseKeyMapping>> {
    return request(`/api/mappings/${encodeURIComponent(mapping.sourceKey)}`, {
      method: 'PUT', headers: putHeaders(expectedUserId),
      body: JSON.stringify({ expectedRevision, data: mapping }),
    });
  }
}
