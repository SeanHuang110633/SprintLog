export type GoogleApiErrorKind = 'unauthorized' | 'forbidden' | 'missing' | 'rate-limited' | 'server' | 'network' | 'other';

export class GoogleApiError extends Error {
  constructor(readonly kind: GoogleApiErrorKind, readonly status?: number) {
    super({
      unauthorized: 'Google 授權已失效，請重新連線',
      forbidden: '無法存取試算表：請確認檔案權限或 Google API 配額',
      missing: '找不到已連接的試算表，或目前帳號無權存取；請檢查原檔案',
      'rate-limited': 'Google API 暫時繁忙，請稍後重試',
      server: 'Google 服務暫時無法使用，請稍後重試',
      network: '無法連接 Google，請檢查網路',
      other: 'Google API 呼叫失敗',
    }[kind]);
  }
}

function kindForStatus(status: number): GoogleApiErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'missing';
  if (status === 429) return 'rate-limited';
  if (status >= 500) return 'server';
  return 'other';
}

export class GoogleSheetsApi {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private async request(url: string, token: string, init: RequestInit = {}): Promise<{ spreadsheetId: string; properties?: { title?: string } }> {
    let response: Response;
    try {
      // Native browser fetch requires the global receiver, not this adapter.
      response = await this.fetcher.call(globalThis, url, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      });
    } catch { throw new GoogleApiError('network'); }
    if (!response.ok) throw new GoogleApiError(kindForStatus(response.status), response.status);
    try {
      const data: unknown = await response.json();
      if (typeof data !== 'object' || data === null || !('spreadsheetId' in data) || typeof data.spreadsheetId !== 'string' || !data.spreadsheetId) throw new Error('invalid response');
      return data as { spreadsheetId: string; properties?: { title?: string } };
    } catch { throw new GoogleApiError('other', response.status); }
  }

  createPrivateSpreadsheet(token: string): Promise<{ spreadsheetId: string; properties?: { title?: string } }> {
    return this.request('https://sheets.googleapis.com/v4/spreadsheets?fields=spreadsheetId,properties.title', token, {
      method: 'POST', body: JSON.stringify({ properties: { title: '重練訓練紀錄' } }),
    });
  }

  getSpreadsheet(token: string, id: string): Promise<{ spreadsheetId: string; properties?: { title?: string } }> {
    return this.request(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?fields=spreadsheetId,properties.title`, token);
  }
}
