import type { AddressInfo } from 'node:net';
import { pino } from 'pino';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse } from 'graphql';
import { createApp, MAX_REQUEST_BODY_BYTES, type App } from '../src/server.js';
import { parseEnv } from '../src/config/env.js';
import { logger, REDACT_PATHS } from '../src/lib/logger.js';
import { maskError } from '../src/lib/mask-error.js';
import { closePool } from '../src/lib/pool.js';
import { configureRateLimits, consumeOrgCreateRateLimit } from '../src/lib/rate-limit.js';
import { validateQueryLimits } from '../src/lib/graphql-security.js';
import { unauthenticated } from '../src/lib/errors.js';
import { createUsers, resetDatabase, testDatabases } from './helpers/db.js';

interface GraphQLBody {
  data?: Record<string, unknown> | null;
  errors?: Array<{ message: string; extensions?: { code?: string; retryAfterMs?: number } }>;
}

let appUrl: string;
let ownerUrl: string;
let userId: string;

beforeAll(async () => {
  ({ appUrl, ownerUrl } = testDatabases());
  await resetDatabase(ownerUrl);
  const createdIds = await createUsers(ownerUrl, ['hardening@example.com']);
  userId = createdIds[0]!;
});

afterAll(async () => {
  await closePool();
});

/** Boots the real HTTP server on an ephemeral port so tests exercise the production pipeline. */
async function startApp(overrides: Record<string, string> = {}): Promise<{
  app: App;
  baseUrl: string;
}> {
  const env = parseEnv({
    ...process.env,
    DATABASE_URL: appUrl,
    NODE_ENV: 'test',
    ...overrides,
  });
  const app = createApp(env);
  await new Promise<void>((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = app.server.address() as AddressInfo;
  return { app, baseUrl: `http://127.0.0.1:${port}` };
}

async function stopApp(app: App): Promise<void> {
  // Destroy keep-alive sockets first; otherwise server.close() waits on idle fetch connections.
  app.server.closeAllConnections();
  await new Promise<void>((resolve) => app.server.close(() => resolve()));
}

async function signToken(subject: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  return new SignJWT({ orgIds: [] })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(process.env.JWT_ISSUER!)
    .setAudience(process.env.JWT_AUDIENCE!)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secret);
}

async function postGraphQL(
  baseUrl: string,
  query: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Headers; body: GraphQLBody }> {
  const response = await fetch(`${baseUrl}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ query }),
  });
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json()) as GraphQLBody,
  };
}

describe('introspection control', () => {
  const introspection = '{ __schema { queryType { name } } }';

  it('rejects introspection in production', async () => {
    const { app, baseUrl } = await startApp({ NODE_ENV: 'production' });
    try {
      const token = await signToken(userId);
      const { body } = await postGraphQL(baseUrl, introspection, {
        authorization: `Bearer ${token}`,
      });
      expect(body.errors?.[0]?.message).toContain('introspection is not allowed');
    } finally {
      await stopApp(app);
    }
  });

  it('allows introspection outside production', async () => {
    const { app, baseUrl } = await startApp();
    try {
      const token = await signToken(userId);
      const { body } = await postGraphQL(baseUrl, introspection, {
        authorization: `Bearer ${token}`,
      });
      const schema = body.data?.__schema as { queryType?: { name?: string } } | undefined;
      expect(schema?.queryType?.name).toBe('Query');
    } finally {
      await stopApp(app);
    }
  });
});

describe('rate limiting', () => {
  it('returns RATE_LIMITED with retryAfterMs once the per-IP budget is spent', async () => {
    const { app, baseUrl } = await startApp({ RATE_LIMIT_IP_POINTS: '1' });
    try {
      const first = await postGraphQL(baseUrl, '{ me { id } }');
      expect(first.body.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');

      const second = await postGraphQL(baseUrl, '{ me { id } }');
      expect(second.body.errors?.[0]?.extensions?.code).toBe('RATE_LIMITED');
      expect(second.body.errors?.[0]?.extensions?.retryAfterMs).toBeGreaterThan(0);
    } finally {
      await stopApp(app);
    }
  });

  it('limits an authenticated user separately from the IP budget', async () => {
    const { app, baseUrl } = await startApp({
      RATE_LIMIT_IP_POINTS: '100',
      RATE_LIMIT_USER_POINTS: '1',
    });
    try {
      const token = await signToken(userId);
      const first = await postGraphQL(baseUrl, '{ me { id } }', {
        authorization: `Bearer ${token}`,
      });
      expect((first.body.data?.me as { id?: string } | undefined)?.id).toBe(userId);

      const second = await postGraphQL(baseUrl, '{ me { id } }', {
        authorization: `Bearer ${token}`,
      });
      expect(second.body.errors?.[0]?.extensions?.code).toBe('RATE_LIMITED');
    } finally {
      await stopApp(app);
    }
  });

  it('applies an hourly createOrganization budget', async () => {
    configureRateLimits({
      RATE_LIMIT_IP_POINTS: 1000,
      RATE_LIMIT_USER_POINTS: 1000,
      RATE_LIMIT_ORG_CREATE_POINTS: 1,
    });
    await expect(consumeOrgCreateRateLimit('user-1')).resolves.toBeUndefined();
    await expect(consumeOrgCreateRateLimit('user-1')).rejects.toMatchObject({
      extensions: { code: 'RATE_LIMITED', retryAfterMs: expect.any(Number) },
    });
  });
});

describe('body size limit', () => {
  it('rejects JSON bodies larger than 100kb with HTTP 413', async () => {
    const { app, baseUrl } = await startApp();
    try {
      const response = await fetch(`${baseUrl}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: '{ me { id } }',
          variables: { padding: 'x'.repeat(MAX_REQUEST_BODY_BYTES) },
        }),
      });
      expect(response.status).toBe(413);
    } finally {
      await stopApp(app);
    }
  });
});

describe('security headers and CORS', () => {
  it('sets nosniff, referrer policy and cross-origin resource policy', async () => {
    const { app, baseUrl } = await startApp();
    try {
      const { headers } = await postGraphQL(baseUrl, '{ me { id } }');
      expect(headers.get('x-content-type-options')).toBe('nosniff');
      expect(headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
      expect(headers.get('cross-origin-resource-policy')).toBe('same-origin');
    } finally {
      await stopApp(app);
    }
  });

  it('allows the configured origin and rejects any other origin', async () => {
    const allowed = 'http://localhost:5173';
    const { app, baseUrl } = await startApp({ WEB_ORIGIN: allowed });
    try {
      const ok = await fetch(`${baseUrl}/graphql`, {
        method: 'OPTIONS',
        headers: {
          origin: allowed,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });
      expect(ok.headers.get('access-control-allow-origin')).toBe(allowed);

      const denied = await fetch(`${baseUrl}/graphql`, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://evil.example',
          'access-control-request-method': 'POST',
        },
      });
      expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await stopApp(app);
    }
  });
});

describe('error masking', () => {
  it('replaces unknown errors with a generic INTERNAL error and no stack', () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    try {
      const masked = maskError(new Error('connection failed: password=hunter2'));
      expect(masked.message).toBe('Internal server error');
      expect((masked as { extensions?: { code?: string } }).extensions?.code).toBe('INTERNAL');
      expect(JSON.stringify(masked)).not.toContain('hunter2');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('preserves intentional typed errors and their code', () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const masked = maskError(unauthenticated('Authentication required'));
      expect(masked.message).toBe('Authentication required');
      expect((masked as { extensions?: { code?: string } }).extensions?.code).toBe(
        'UNAUTHENTICATED',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('logger redaction', () => {
  it('redacts authorization, cookie and token fields', () => {
    const lines: string[] = [];
    const output = pino(
      { level: 'info', redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' } },
      { write: (line: string) => lines.push(line) },
    );

    output.info({
      req: {
        headers: {
          authorization: 'Bearer super-secret-jwt',
          cookie: 'pm_dev_token=super-secret-cookie',
        },
      },
      token: 'super-secret-token',
      nested: { password: 'super-secret-password' },
    });

    const logged = lines.join('\n');
    expect(logged).toContain('[REDACTED]');
    expect(logged).not.toContain('super-secret');
  });
});

describe('query cost and database timeouts', () => {
  it('honours the configurable cost limit', () => {
    const document = parse('{ organizations { nodes { id } } }');
    expect(() => validateQueryLimits(document, { maxCost: 1 })).toThrow(/complexity exceeds/);
  });

  it('applies statement and idle-in-transaction timeouts to pooled connections', async () => {
    const { app } = await startApp();
    const statement = await app.pool.query<{ statement_timeout: string }>('SHOW statement_timeout');
    const idle = await app.pool.query<{ idle_in_transaction_session_timeout: string }>(
      'SHOW idle_in_transaction_session_timeout',
    );
    expect(statement.rows[0]?.statement_timeout).toBe('5s');
    expect(idle.rows[0]?.idle_in_transaction_session_timeout).toBe('10s');
  });
});
