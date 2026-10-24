export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

type TokenResponse = { access_token?: string; expires_in?: number; scope?: string; error?: string };
type TokenClient = { requestAccessToken: (options?: { prompt?: string }) => void };
type OAuthApi = {
  initTokenClient: (options: {
    client_id: string;
    scope: string;
    callback: (response: TokenResponse) => void;
    error_callback: (error: { type: string }) => void;
  }) => TokenClient;
  hasGrantedAllScopes: (response: TokenResponse, scope: string) => boolean;
};

declare global {
  interface Window { google?: { accounts: { oauth2: OAuthApi } } }
}

let scriptPromise: Promise<void> | undefined;
export function loadGoogleIdentity(): Promise<void> {
  if (window.google?.accounts.oauth2) return Promise.resolve();
  if (!scriptPromise) scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = () => {
      if (window.google?.accounts.oauth2) resolve();
      else { scriptPromise = undefined; reject(new Error('Google 授權程式無法載入')); }
    };
    script.onerror = () => { scriptPromise = undefined; reject(new Error('Google 授權程式無法載入，請檢查網路')); };
    document.head.append(script);
  });
  return scriptPromise;
}

export class GoogleAuth {
  private token: string | null = null;
  private expiresAt = 0;
  private client: TokenClient | null = null;
  private pending: { resolve: (token: string) => void; reject: (error: Error) => void } | null = null;

  constructor(private readonly clientId: string, private readonly now = () => Date.now()) {}

  initialize(oauth: OAuthApi = window.google!.accounts.oauth2): void {
    if (this.client) return;
    this.client = oauth.initTokenClient({
      client_id: this.clientId,
      scope: DRIVE_FILE_SCOPE,
      callback: (response) => {
        const pending = this.pending;
        this.pending = null;
        if (!pending) return;
        if (response.error || !response.access_token || !oauth.hasGrantedAllScopes(response, DRIVE_FILE_SCOPE)) {
          pending.reject(new Error(response.error === 'access_denied' ? '已取消 Google 授權' : '未取得 Google Drive 檔案權限'));
          return;
        }
        this.token = response.access_token;
        this.expiresAt = this.now() + Math.max(0, (response.expires_in ?? 0) * 1000 - 30_000);
        pending.resolve(this.token);
      },
      error_callback: (error) => {
        const pending = this.pending;
        this.pending = null;
        pending?.reject(new Error(error.type === 'popup_closed' ? '已關閉 Google 授權視窗' : 'Google 授權失敗，請重試'));
      },
    });
  }

  /** Call directly from a click handler; GIS needs a user gesture for its dialog. */
  authorizeFromClick(): Promise<string> {
    if (!this.client) return Promise.reject(new Error('Google 授權尚未就緒'));
    if (this.pending) return Promise.reject(new Error('Google 授權進行中'));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.client!.requestAccessToken({ prompt: this.token ? '' : 'consent' });
    });
  }

  getToken(): string | null {
    if (!this.token || this.now() >= this.expiresAt) {
      this.clearToken();
      return null;
    }
    return this.token;
  }

  clearToken(): void { this.token = null; this.expiresAt = 0; }
}
