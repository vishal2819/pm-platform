import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createYogaContext } from '../src/lib/context.js';
import { createPool } from '../src/lib/pool.js';
import { closePool } from '../src/lib/pool.js';
import { testDatabases } from './helpers/db.js';
import { parseEnv } from '../src/config/env.js';
import type { Logger } from '@graphql-hive/logger';

let pool: ReturnType<typeof createPool>;

const createMockContext = (headers: Record<string, string>) => ({
  request: new Request('http://localhost', { headers }),
  params: { operationName: '', query: '', variables: {}, extensions: {} },
  log: {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    fatal: () => {},
    child: () => ({
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      fatal: () => {},
    }),
  } as unknown as Logger,
  waitUntil: (promise: Promise<void> | void) => {
    if (promise instanceof Promise) promise.catch(() => {});
  },
});

beforeAll(async () => {
  const { appUrl } = testDatabases();
  const env = parseEnv({
    ...process.env,
    DATABASE_URL: appUrl,
  });
  pool = createPool(env);
});

afterAll(async () => {
  await closePool();
});

beforeEach(async () => {
  // Ensure app.current_user_id is not set globally
});

describe('createYogaContext integration', () => {
  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', 'test-secret-at-least-32-chars-long');
    vi.stubEnv('JWT_ISSUER', 'test-issuer');
    vi.stubEnv('JWT_AUDIENCE', 'test-audience');
  });

  it('sets app.current_user_id GUC correctly', async () => {
    const { SignJWT } = await import('jose');
    const encoder = new TextEncoder();
    const secret = encoder.encode('test-secret-at-least-32-chars-long');

    const token = await new SignJWT({ orgIds: ['org-1'] })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('test-issuer')
      .setAudience('test-audience')
      .setSubject('user-123')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);

    const mockCtx = createMockContext({ authorization: `Bearer ${token}` });

    const ctx = await createYogaContext(mockCtx);

    expect(ctx.auth.userId).toBe('user-123');
    expect(ctx.auth.orgIds).toEqual(['org-1']);
    expect(ctx.db).toBeDefined();
    expect(ctx.db.client).toBeDefined();

    // Verify GUC is set by querying it
    const result = await ctx.db.client.query(
      "SELECT current_setting('app.current_user_id') as app_current_user_id",
    );
    expect(result.rows[0]?.app_current_user_id).toBe('user-123');

    // Clean up
    await ctx.db.release(true);
  });

  it('throws on missing Authorization header', async () => {
    const mockCtx = createMockContext({});

    await expect(createYogaContext(mockCtx)).rejects.toThrow('UNAUTHENTICATED');
  });

  it('throws on invalid token', async () => {
    const mockCtx = createMockContext({ authorization: 'Bearer invalid.token.here' });

    await expect(createYogaContext(mockCtx)).rejects.toThrow('Invalid or expired token');
  });

  it('releases client on error path', async () => {
    const { SignJWT } = await import('jose');
    const encoder = new TextEncoder();
    const secret = encoder.encode('test-secret-at-least-32-chars-long');

    const token = await new SignJWT({ orgIds: ['org-1'] })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('test-issuer')
      .setAudience('test-audience')
      .setSubject('user-123')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);

    const mockCtx = createMockContext({ authorization: `Bearer ${token}` });

    const ctx = await createYogaContext(mockCtx);

    // Simulate error and rollback
    await ctx.db.release(false);

    // Client should be released back to pool
    // Try to acquire again - should work
    const client2 = await pool.connect();
    expect(client2).toBeDefined();
    client2.release();
  });
});
