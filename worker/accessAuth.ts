import {
  createRemoteJWKSet,
  customFetch,
  errors,
  jwtVerify,
  type FetchImplementation,
  type RemoteJWKSet,
  type RemoteJWKSetOptions,
} from 'jose';

export const ACCESS_JWT_HEADER = 'Cf-Access-Jwt-Assertion';
export const ALLOWED_JWT_ALGORITHMS = ['RS256'] as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_JWKS_TIMEOUT_MS = 5_000;
const DEFAULT_JWKS_COOLDOWN_MS = 30_000;
const DEFAULT_JWKS_CACHE_MAX_AGE_MS = 600_000;

export type AccessAuthEnv = {
  TEAM_DOMAIN?: string;
  POLICY_AUD?: string;
};

export type AccessAuthResult =
  | { ok: true; email: string }
  | { ok: false; status: 401 | 500 | 503; error: string };

export type AccessVerifierOptions = {
  fetchImpl?: FetchImplementation;
  timeoutDuration?: number;
  cooldownDuration?: number;
  cacheMaxAge?: number;
};

const sharedJwksCache = new Map<string, RemoteJWKSet>();

export function normalizeTeamDomain(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '/') return null;
  return parsed.origin;
}

export function jwksUrlForTeamDomain(teamDomain: string): URL {
  return new URL('/cdn-cgi/access/certs', teamDomain);
}

function getJwksResolver(
  jwksUrl: URL,
  cache: Map<string, RemoteJWKSet>,
  options?: AccessVerifierOptions,
): RemoteJWKSet {
  const key = jwksUrl.href;
  const existing = cache.get(key);
  if (existing) return existing;

  const jwksOptions: RemoteJWKSetOptions = {
    timeoutDuration: options?.timeoutDuration ?? DEFAULT_JWKS_TIMEOUT_MS,
    cooldownDuration: options?.cooldownDuration ?? DEFAULT_JWKS_COOLDOWN_MS,
    cacheMaxAge: options?.cacheMaxAge ?? DEFAULT_JWKS_CACHE_MAX_AGE_MS,
  };
  if (options?.fetchImpl) {
    jwksOptions[customFetch] = options.fetchImpl;
  }

  const resolver = createRemoteJWKSet(jwksUrl, jwksOptions);
  cache.set(key, resolver);
  return resolver;
}

function isJwksServiceError(error: unknown): boolean {
  if (error instanceof errors.JOSEError) {
    if (error.code === 'ERR_JWKS_TIMEOUT' || error.code === 'ERR_JWKS_INVALID') {
      return true;
    }
    if (error.code === 'ERR_JOSE_GENERIC' && error.message.includes('JSON Web Key Set')) {
      return true;
    }
    return false;
  }
  // Network failures from fetch are not JOSEError instances.
  return error instanceof Error;
}

export function createAccessVerifier(options?: AccessVerifierOptions) {
  const cache = options?.fetchImpl ? new Map<string, RemoteJWKSet>() : sharedJwksCache;

  return async function verifyAccessRequest(
    request: Request,
    env: AccessAuthEnv,
  ): Promise<AccessAuthResult> {
    const teamDomain = normalizeTeamDomain(env.TEAM_DOMAIN);
    const policyAud = env.POLICY_AUD?.trim();
    if (!teamDomain || !policyAud) {
      return { ok: false, status: 500, error: 'Access 驗證設定不完整' };
    }

    const token = request.headers.get(ACCESS_JWT_HEADER)?.trim();
    if (!token) {
      return { ok: false, status: 401, error: '缺少 Cloudflare Access 登入憑證' };
    }

    const jwks = getJwksResolver(jwksUrlForTeamDomain(teamDomain), cache, options);

    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: teamDomain,
        audience: policyAud,
        algorithms: [...ALLOWED_JWT_ALGORITHMS],
        requiredClaims: ['exp'],
      });

      if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
        return { ok: false, status: 401, error: '登入憑證缺少有效期限' };
      }

      const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
      if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
        return { ok: false, status: 401, error: '無法確認登入身分' };
      }

      return { ok: true, email };
    } catch (error) {
      if (isJwksServiceError(error)) {
        return { ok: false, status: 503, error: '無法取得 Access 驗證金鑰，請稍後再試' };
      }
      if (error instanceof errors.JWTExpired) {
        return { ok: false, status: 401, error: '登入憑證已過期，請重新登入' };
      }
      return { ok: false, status: 401, error: '無法確認登入身分' };
    }
  };
}

export const verifyAccessRequest = createAccessVerifier();
