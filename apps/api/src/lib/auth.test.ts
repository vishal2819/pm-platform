import { describe, it, expect, vi, beforeEach } from 'vitest';
import { verifyToken, extractBearerToken } from './auth.js';
import { SignJWT } from 'jose';

const encoder = new TextEncoder();
const SECRET = encoder.encode('test-secret-at-least-32-chars-long');
const ISSUER = 'test-issuer';
const AUDIENCE = 'test-audience';

async function createToken(
  payload: Record<string, unknown>,
  options: { secret?: Uint8Array; issuer?: string; audience?: string; expired?: boolean } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const exp = options.expired ? now - 60 : now + 3600;

  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUDIENCE)
    .setSubject(payload.sub as string)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(options.secret ?? SECRET);
}

describe('extractBearerToken', () => {
  it('returns token from valid Bearer header', () => {
    const token = extractBearerToken('Bearer abc123');
    expect(token).toBe('abc123');
  });

  it('returns null for missing header', () => {
    expect(extractBearerToken(undefined)).toBeNull();
  });

  it('returns null for non-Bearer scheme', () => {
    expect(extractBearerToken('Basic abc123')).toBeNull();
  });

  it('returns null for malformed header', () => {
    expect(extractBearerToken('Bearer')).toBeNull();
    expect(extractBearerToken('Bearer a b c')).toBeNull();
  });
});

describe('verifyToken', () => {
  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', 'test-secret-at-least-32-chars-long');
    vi.stubEnv('JWT_ISSUER', ISSUER);
    vi.stubEnv('JWT_AUDIENCE', AUDIENCE);
  });

  it('accepts valid token with sub and orgIds', async () => {
    const token = await createToken({ sub: 'user-123', orgIds: ['org-1', 'org-2'] });
    const ctx = await verifyToken(token);

    expect(ctx.userId).toBe('user-123');
    expect(ctx.orgIds).toEqual(['org-1', 'org-2']);
    expect(ctx.claims.sub).toBe('user-123');
  });

  it('accepts valid token without orgIds (defaults to empty array)', async () => {
    const token = await createToken({ sub: 'user-456' });
    const ctx = await verifyToken(token);

    expect(ctx.userId).toBe('user-456');
    expect(ctx.orgIds).toEqual([]);
  });

  it('rejects expired token', async () => {
    const token = await createToken({ sub: 'user-123' }, { expired: true });

    await expect(verifyToken(token)).rejects.toThrow('Invalid or expired token');
  });

  it('rejects invalid signature', async () => {
    const token = await createToken(
      { sub: 'user-123' },
      {
        secret: encoder.encode('wrong-secret-at-least-32-chars-long'),
      },
    );

    await expect(verifyToken(token)).rejects.toThrow('Invalid or expired token');
  });

  it('rejects wrong issuer', async () => {
    const token = await createToken({ sub: 'user-123' }, { issuer: 'wrong-issuer' });

    await expect(verifyToken(token)).rejects.toThrow('Invalid or expired token');
  });

  it('rejects wrong audience', async () => {
    const token = await createToken({ sub: 'user-123' }, { audience: 'wrong-audience' });

    await expect(verifyToken(token)).rejects.toThrow('Invalid or expired token');
  });

  it('rejects token without sub claim', async () => {
    const token = await createToken({ orgIds: ['org-1'] });

    await expect(verifyToken(token)).rejects.toThrow('Invalid token: missing sub claim');
  });

  it('rejects token with non-array orgIds', async () => {
    const token = await createToken({ sub: 'user-123', orgIds: 'not-an-array' });

    await expect(verifyToken(token)).rejects.toThrow('Invalid token: orgIds must be an array');
  });

  it('rejects completely invalid token', async () => {
    await expect(verifyToken('not.a.valid.token')).rejects.toThrow('Invalid or expired token');
  });
});
