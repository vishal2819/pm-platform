import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { Client, type Pool } from 'pg';
import { parseEnv, type AppEnv } from './config/env.js';
import { schema, validateQueryLimits } from './graphql/schema.js';
import { extractBearerToken, extractCookieToken, issueDevToken, verifyToken } from './lib/auth.js';
import { createRequestContext, type RequestDbContext } from './lib/db-context.js';
import { unauthenticated } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { maskError } from './lib/mask-error.js';
import { createPool } from './lib/pool.js';
import { configureRateLimits, consumeIpRateLimit, consumeUserRateLimit } from './lib/rate-limit.js';
import { UserRepository } from './repositories/index.js';

/** Hard ceiling for every request body, GraphQL or dev-token. */
export const MAX_REQUEST_BODY_BYTES = 100 * 1024;

/** Request start timestamps so onResponse can report duration without mutating the request. */
const requestStartedAt = new WeakMap<Request, number>();

const users = new UserRepository();

export interface App {
  server: Server;
  pool: Pool;
}

/** Returns the user's DB row if the userId exists, null otherwise. Uses a fresh connection. */
async function findUserById(pool: Pool, userId: string): Promise<{ id: string } | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', ['app.current_user_id', userId]);
    const row = await users.findById(client, userId);
    await client.query('ROLLBACK');
    return row ? { id: row.id } : null;
  } finally {
    client.release();
  }
}

/**
 * Dev-only lookup by email. Before a session exists the app role cannot see `users` (RLS is
 * self/same-org only), so this uses the owner connection. The route that calls it 404s in
 * production; no other runtime path reads the owner URL.
 */
async function findUserIdByEmail(ownerUrl: string, email: string): Promise<string | null> {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const result = await client.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1 LIMIT 1',
      [email],
    );
    return result.rows[0]?.id ?? null;
  } finally {
    await client.end();
  }
}

function applySecurityHeaders(res: ServerResponse): void {
  // helmet-equivalent for a JSON API: no CSP (nothing renders HTML), but no sniffing,
  // no referrer leakage, and no cross-origin embedding of responses.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

/** Adds credentialed CORS headers only for the configured web origin. */
function applyCors(req: IncomingMessage, res: ServerResponse, webOrigin: string): void {
  const origin = req.headers.origin;
  if (origin === undefined) return;
  res.setHeader('Vary', 'Origin');
  if (origin === webOrigin) {
    res.setHeader('Access-Control-Allow-Origin', webOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
}

/** Reads a request body, rejecting as soon as it exceeds the shared body-size ceiling. */
async function readBoundedBody(req: IncomingMessage, res: ServerResponse): Promise<Buffer | null> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BODY_BYTES) {
    sendJson(res, 413, { error: 'Request body too large' });
    return null;
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_REQUEST_BODY_BYTES) {
      sendJson(res, 413, { error: 'Request body too large' });
      return null;
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * Builds the fully hardened app (Yoga + Node server) without listening. Exported so the
 * integration tests exercise the real pipeline rather than a parallel test-only setup.
 */
export function createApp(appEnv: AppEnv): App {
  configureRateLimits(appEnv);
  const pool = createPool(appEnv);

  const yoga = createYoga({
    schema,
    // Suppress Yoga's own per-request summary (duplicates the redacting pino log below).
    logging: 'warn',
    graphiql: appEnv.NODE_ENV !== 'production',
    // CORS is applied per-request in the Node handler so foreign origins get no allow header
    // at all; Yoga's static `origin` option echoes the configured origin unconditionally.
    cors: false,
    // Custom mask: typed errors keep their code/message, everything else becomes INTERNAL.
    maskedErrors: { maskError },
    // Body size is enforced while streaming, so chunked requests cannot bypass it.
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,

    context: async (initialCtx) => {
      const request = initialCtx.request;

      // Per-IP budget comes first: it must also cover malformed or unauthenticated traffic.
      const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
      await consumeIpRateLimit(ip);

      // Enforce depth + cost limits before we touch the DB.
      if (initialCtx.params.query) {
        validateQueryLimits(parse(initialCtx.params.query), {
          maxCost: appEnv.GRAPHQL_COST_LIMIT,
          allowIntrospection: appEnv.NODE_ENV !== 'production',
        });
      }

      // Auth: Bearer header first, then httpOnly cookie fallback.
      const authHeader = request.headers.get('authorization');
      const cookieHeader = request.headers.get('cookie');
      const token = extractBearerToken(authHeader) ?? extractCookieToken(cookieHeader);

      if (!token) {
        throw unauthenticated('Authentication required: provide a Bearer token or sign in');
      }

      const auth = await verifyToken(token);

      // Guard against valid JWT for a deleted/non-existent user.
      const existingUser = await findUserById(pool, auth.userId);
      if (!existingUser) {
        throw unauthenticated('User account not found');
      }

      await consumeUserRateLimit(auth.userId);

      const db = await createRequestContext(pool, auth);
      return { auth, db, req: request as unknown as IncomingMessage };
    },

    plugins: [
      {
        onRequest({ request }) {
          requestStartedAt.set(request, performance.now());
        },
        async onExecutionResult({ result, context }) {
          // why: Yoga has no automatic transaction teardown. Without this, every authenticated
          // request leaves an open transaction and the pool bleeds connections until the
          // idle-in-transaction timeout kills them. Any GraphQL error rolls the work back.
          const db = (context as { db?: RequestDbContext }).db;
          if (!db) return;
          const failed =
            result !== undefined &&
            !(Symbol.asyncIterator in result) &&
            Array.isArray(result.errors) &&
            result.errors.length > 0;
          await db.release(!failed);
        },
        async onResponse({ response, request, serverContext }) {
          // why: serverContext is undefined when the context factory short-circuits early
          const ctx = serverContext as
            { auth?: { userId?: string }; db?: RequestDbContext } | undefined;
          // Fallback teardown for paths where onExecutionResult never ran.
          await ctx?.db?.release(false);
          const startedAt = requestStartedAt.get(request);
          logger.info(
            {
              requestId: request.headers.get('x-request-id'),
              method: request.method,
              path: new URL(request.url, 'http://localhost').pathname,
              userId: ctx?.auth?.userId,
              durationMs:
                startedAt === undefined ? undefined : Math.round(performance.now() - startedAt),
              status: response.status,
            },
            'Request processed',
          );
        },
      },
    ],
  });

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    applySecurityHeaders(res);
    applyCors(req, res, appEnv.WEB_ORIGIN);

    // CORS pre-flight (GraphQL and dev-token): only the allowlisted origin gets headers.
    if (req.method === 'OPTIONS') {
      if (req.headers.origin === appEnv.WEB_ORIGIN) {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        res.setHeader('Access-Control-Max-Age', '600');
      }
      res.writeHead(204).end();
      return;
    }

    // Dev token endpoint: POST /auth/dev-token { email }
    if (req.method === 'POST' && req.url === '/auth/dev-token') {
      if (appEnv.NODE_ENV === 'production') {
        res.writeHead(404).end();
        return;
      }

      const body = await readBoundedBody(req, res);
      if (body === null) return;

      let email: string | undefined;
      try {
        const parsed = JSON.parse(body.toString('utf8')) as { email?: unknown };
        if (typeof parsed.email === 'string') email = parsed.email;
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' });
        return;
      }

      if (!email) {
        sendJson(res, 400, { error: 'email is required' });
        return;
      }

      // pm_app cannot read users before a session exists (RLS is self/same-org only); the
      // dev-only route therefore uses the owner connection. It is disabled in production.
      const userId = appEnv.MIGRATION_DATABASE_URL
        ? await findUserIdByEmail(appEnv.MIGRATION_DATABASE_URL, email)
        : null;
      if (!userId) {
        sendJson(res, 404, { error: `No seeded user with email: ${email}` });
        return;
      }

      try {
        const token = await issueDevToken(userId);
        res.setHeader(
          'Set-Cookie',
          `pm_dev_token=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`,
        );
        sendJson(res, 200, { token });
      } catch (err) {
        logger.error({ err }, 'Dev token issuance failed');
        sendJson(res, 500, { error: 'Token issuance failed' });
      }
      return;
    }

    // Everything else → Yoga handles /graphql.
    // why: Yoga's `handleNodeRequestAndResponse` never flushes the response body under Node 24
    // with this @whatwg-node/server version; calling the adapter's request listener (its normal
    // `createServer(yoga)` path) does. Same pipeline, working Node integration.
    const handleWithYoga = yoga as unknown as (
      request: IncomingMessage,
      response: ServerResponse,
    ) => Promise<void>;
    await handleWithYoga(req, res);
  });

  return { server, pool };
}

/** True when this module was started directly (dev or `node dist/server.js`), not imported. */
function isEntrypoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isEntrypoint()) {
  const env = parseEnv();
  const { server } = createApp(env);
  server.listen(env.PORT, () => {
    logger.info(`API ready at http://localhost:${env.PORT}/graphql`);
  });
}
