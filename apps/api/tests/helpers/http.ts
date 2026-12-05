import type { AddressInfo } from 'node:net';
import { SignJWT } from 'jose';
import { parseEnv } from '../../src/config/env.js';
import { createApp, type App } from '../../src/server.js';
import { testDatabases } from './db.js';

export interface GraphQLErrorShape {
  message: string;
  extensions?: { code?: string; retryAfterMs?: number };
}

export interface GraphQLBody {
  data?: Record<string, unknown> | null;
  errors?: GraphQLErrorShape[];
}

export interface StartedApp {
  app: App;
  baseUrl: string;
}

/**
 * Boots the real hardened HTTP pipeline on an ephemeral port. All new Phase 4 tests use
 * this rather than calling resolvers directly, so auth, rate limiting, validation and
 * error masking are exercised exactly as in production.
 *
 * Rate limits default high here because a test file issues many requests from one IP;
 * tests that need a small budget pass an override.
 */
export async function startApp(overrides: Record<string, string> = {}): Promise<StartedApp> {
  const { appUrl } = testDatabases();
  const env = parseEnv({
    ...process.env,
    DATABASE_URL: appUrl,
    NODE_ENV: 'test',
    RATE_LIMIT_IP_POINTS: '10000',
    RATE_LIMIT_USER_POINTS: '10000',
    RATE_LIMIT_ORG_CREATE_POINTS: '1000',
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

/** Destroys keep-alive sockets first; server.close() otherwise waits on idle fetch connections. */
export async function stopApp(app: App): Promise<void> {
  app.server.closeAllConnections();
  await new Promise<void>((resolve) => app.server.close(() => resolve()));
}

export interface TokenOptions {
  /** Override the signing secret (bad-signature tests). */
  secret?: string;
  issuer?: string;
  audience?: string;
  /** Sign an already-expired token. */
  expired?: boolean;
  orgIds?: string[];
}

export async function signToken(subject: string, options: TokenOptions = {}): Promise<string> {
  const secret = new TextEncoder().encode(options.secret ?? process.env.JWT_SECRET!);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ orgIds: options.orgIds ?? [] })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(options.issuer ?? process.env.JWT_ISSUER!)
    .setAudience(options.audience ?? process.env.JWT_AUDIENCE!)
    .setSubject(subject)
    .setIssuedAt(now)
    .setExpirationTime(options.expired ? now - 60 : now + 3600)
    .sign(secret);
}

export interface PostOptions {
  variables?: Record<string, unknown>;
  headers?: Record<string, string>;
  token?: string;
}

export async function postGraphQL(
  baseUrl: string,
  query: string,
  options: PostOptions = {},
): Promise<{ status: number; headers: Headers; body: GraphQLBody }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...options.headers,
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;

  const response = await fetch(`${baseUrl}/graphql`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables: options.variables ?? {} }),
  });
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json()) as GraphQLBody,
  };
}

/** First GraphQL error code, for concise assertions. */
export function errorCode(body: GraphQLBody): string | undefined {
  return body.errors?.[0]?.extensions?.code;
}
