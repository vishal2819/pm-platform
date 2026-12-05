import { describe, it, expect, vi, beforeEach } from 'vitest';
import { verifyToken } from '../src/lib/auth.js';
import { SignJWT } from 'jose';

const encoder = new TextEncoder();
const SECRET = encoder.encode('test-secret-at-least-32-chars-long');
const ISSUER = 'test-issuer';
const AUDIENCE = 'test-audience';

describe('dev-token script', () => {
  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', 'test-secret-at-least-32-chars-long');
    vi.stubEnv('JWT_ISSUER', ISSUER);
    vi.stubEnv('JWT_AUDIENCE', AUDIENCE);
  });

  it('produces a token that verifyToken accepts', async () => {
    // Simulate what dev-token.ts does
    const userId = 'dev-user-123';
    const orgIds = ['org-1', 'org-2'];

    const token = await new SignJWT({ orgIds })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(SECRET);

    // Verify it works
    const ctx = await verifyToken(token);

    expect(ctx.userId).toBe(userId);
    expect(ctx.orgIds).toEqual(orgIds);
  });

  it('produces valid token without orgIds', async () => {
    const userId = 'dev-user-456';

    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(SECRET);

    const ctx = await verifyToken(token);

    expect(ctx.userId).toBe(userId);
    expect(ctx.orgIds).toEqual([]);
  });
});
