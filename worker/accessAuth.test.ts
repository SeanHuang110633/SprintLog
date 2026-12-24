import { exportJWK, generateKeyPair, generateSecret, SignJWT, type FetchImplementation, type JWK } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ACCESS_JWT_HEADER, createAccessVerifier } from './accessAuth';

const TEAM_DOMAIN = 'https://test-team.cloudflareaccess.com';
const POLICY_AUD = 'test-policy-aud-123456';
const ENV = { TEAM_DOMAIN, POLICY_AUD };

type KeyBundle = {
  privateKey: CryptoKey;
  publicJwk: JWK;
  kid: string;
};

let primaryKey: KeyBundle;
let rotatedKey: KeyBundle;
let attackerKey: KeyBundle;

async function makeKey(kid: string): Promise<KeyBundle> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  return {
    privateKey,
    kid,
    publicJwk: { ...jwk, kid, alg: 'RS256', use: 'sig' },
  };
}

function makeJwksFetch(getKeys: () => JWK[]): { fetchImpl: FetchImplementation; calls: ReturnType<typeof vi.fn> } {
  const calls = vi.fn();
  const fetchImpl: FetchImplementation = async (url) => {
    calls(url);
    return new Response(JSON.stringify({ keys: getKeys() }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { fetchImpl, calls };
}

async function signAccessJwt(
  key: KeyBundle,
  claims: Record<string, unknown> = {},
  options: {
    iss?: string;
    aud?: string;
    exp?: number | string | null;
    nbf?: number | string;
  } = {},
): Promise<string> {
  const jwt = new SignJWT({ email: 'Owner@Example.COM', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .setIssuedAt();

  if (options.iss !== undefined) {
    if (options.iss !== '') jwt.setIssuer(options.iss);
  } else {
    jwt.setIssuer(TEAM_DOMAIN);
  }

  if (options.aud !== undefined) {
    if (options.aud !== '') jwt.setAudience(options.aud);
  } else {
    jwt.setAudience(POLICY_AUD);
  }

  if (options.exp !== null) {
    jwt.setExpirationTime(options.exp ?? '10m');
  }

  if (options.nbf !== undefined) {
    jwt.setNotBefore(options.nbf);
  }

  return jwt.sign(key.privateKey);
}

function makeRequest(token?: string, extraHeaders: Record<string, string> = {}): Request {
  const headers = new Headers(extraHeaders);
  if (token !== undefined) headers.set(ACCESS_JWT_HEADER, token);
  return new Request('https://sprintlog.example/api/snapshot', { headers });
}

beforeAll(async () => {
  [primaryKey, rotatedKey, attackerKey] = await Promise.all([
    makeKey('key-1'),
    makeKey('key-2'),
    makeKey('key-1'),
  ]);
});

describe('Cloudflare Access JWT verification', () => {
  it('accepts a valid JWT, normalizes email to lowercase, and caches JWKS', async () => {
    const { fetchImpl, calls } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });
    const token = await signAccessJwt(primaryKey);

    const first = await verify(makeRequest(token), ENV);
    expect(first).toEqual({ ok: true, email: 'owner@example.com' });

    const second = await verify(makeRequest(token), ENV);
    expect(second).toEqual({ ok: true, email: 'owner@example.com' });
    expect(calls).toHaveBeenCalledTimes(1);
    expect(calls).toHaveBeenCalledWith(`${TEAM_DOMAIN}/cdn-cgi/access/certs`);
  });

  it('supports JWKS key rotation when a new kid is introduced', async () => {
    let activeKeys = [primaryKey.publicJwk];
    const { fetchImpl, calls } = makeJwksFetch(() => activeKeys);
    const verify = createAccessVerifier({ fetchImpl, cooldownDuration: 0 });

    const token1 = await signAccessJwt(primaryKey);
    expect(await verify(makeRequest(token1), ENV)).toEqual({ ok: true, email: 'owner@example.com' });
    expect(calls).toHaveBeenCalledTimes(1);

    activeKeys = [primaryKey.publicJwk, rotatedKey.publicJwk];
    const token2 = await signAccessJwt(rotatedKey);
    expect(await verify(makeRequest(token2), ENV)).toEqual({ ok: true, email: 'owner@example.com' });
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it('rejects missing JWT even when unverified email headers are present', async () => {
    const { fetchImpl } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });

    const result = await verify(
      makeRequest(undefined, { 'Cf-Access-Authenticated-User-Email': 'owner@example.com' }),
      ENV,
    );
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects an expired JWT', async () => {
    const { fetchImpl } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });
    const expired = await signAccessJwt(primaryKey, {}, { exp: Math.floor(Date.now() / 1000) - 60 });

    const result = await verify(makeRequest(expired), ENV);
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects a JWT whose nbf is in the future', async () => {
    const { fetchImpl } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });
    const futureNbf = await signAccessJwt(primaryKey, {}, { nbf: Math.floor(Date.now() / 1000) + 300 });

    const result = await verify(makeRequest(futureNbf), ENV);
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects a JWT with wrong issuer', async () => {
    const { fetchImpl } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });
    const token = await signAccessJwt(primaryKey, {}, { iss: 'https://other-team.cloudflareaccess.com' });

    const result = await verify(makeRequest(token), ENV);
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects a JWT with wrong audience', async () => {
    const { fetchImpl } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });
    const token = await signAccessJwt(primaryKey, {}, { aud: 'wrong-aud' });

    const result = await verify(makeRequest(token), ENV);
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects a JWT with an invalid signature or disallowed algorithm', async () => {
    const { fetchImpl } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });

    const forged = await signAccessJwt(attackerKey);
    expect(await verify(makeRequest(forged), ENV)).toMatchObject({ ok: false, status: 401 });

    const hs256Secret = await generateSecret('HS256');
    const hs256 = await new SignJWT({ email: 'owner@example.com' })
      .setProtectedHeader({ alg: 'HS256', kid: primaryKey.kid })
      .setIssuer(TEAM_DOMAIN)
      .setAudience(POLICY_AUD)
      .setExpirationTime('10m')
      .sign(hs256Secret);
    expect(await verify(makeRequest(hs256), ENV)).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects a JWT missing email or containing an invalid email', async () => {
    const { fetchImpl } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });

    const noEmail = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: primaryKey.kid })
      .setIssuer(TEAM_DOMAIN)
      .setAudience(POLICY_AUD)
      .setExpirationTime('10m')
      .sign(primaryKey.privateKey);
    expect(await verify(makeRequest(noEmail), ENV)).toMatchObject({ ok: false, status: 401 });

    const badEmail = await signAccessJwt(primaryKey, { email: 'not-an-email' });
    expect(await verify(makeRequest(badEmail), ENV)).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects a JWT missing exp claim', async () => {
    const { fetchImpl } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });
    const noExp = await signAccessJwt(primaryKey, {}, { exp: null });

    const result = await verify(makeRequest(noExp), ENV);
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it('denies access with 503 when JWKS endpoint fails or returns invalid data', async () => {
    const token = await signAccessJwt(primaryKey);

    const httpErrorVerify = createAccessVerifier({
      fetchImpl: async () => new Response('upstream unavailable', { status: 502 }),
    });
    expect(await httpErrorVerify(makeRequest(token), ENV)).toMatchObject({ ok: false, status: 503 });

    const networkErrorVerify = createAccessVerifier({
      fetchImpl: async () => {
        throw new TypeError('network down');
      },
    });
    expect(await networkErrorVerify(makeRequest(token), ENV)).toMatchObject({ ok: false, status: 503 });

    const invalidJsonVerify = createAccessVerifier({
      fetchImpl: async () => new Response('not-json', { status: 200 }),
    });
    expect(await invalidJsonVerify(makeRequest(token), ENV)).toMatchObject({ ok: false, status: 503 });
  });

  it('returns 500 when TEAM_DOMAIN or POLICY_AUD env config is missing or non-HTTPS', async () => {
    const { fetchImpl } = makeJwksFetch(() => [primaryKey.publicJwk]);
    const verify = createAccessVerifier({ fetchImpl });
    const token = await signAccessJwt(primaryKey);

    expect(await verify(makeRequest(token), {})).toMatchObject({ ok: false, status: 500 });
    expect(
      await verify(makeRequest(token), { TEAM_DOMAIN: 'http://insecure.cloudflareaccess.com', POLICY_AUD }),
    ).toMatchObject({ ok: false, status: 500 });
  });
});
