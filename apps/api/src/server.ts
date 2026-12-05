import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createYoga } from 'graphql-yoga';
import { parseEnv } from './config/env.js';
import { schema, validateQueryLimits } from './graphql/schema.js';
import { extractBearerToken, extractCookieToken, issueDevToken, verifyToken } from './lib/auth.js';
import { createRequestContext } from './lib/db-context.js';
import { unauthenticated } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { createPool } from './lib/pool.js';
import { consumeApiRateLimit } from './lib/rate-limit.js';
import { UserRepository } from './repositories/index.js';

const env = parseEnv();
const pool = createPool(env);
const users = new UserRepository();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Returns the user's DB row if the userId exists, null otherwise. Uses a fresh connection. */
async function findUserById(userId: string): Promise<{ id: string } | null> {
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

/** Returns the user UUID for a given email (no RLS; dev-only). */
async function findUserIdByEmail(email: string): Promise<string | null> {
  const client = await pool.connect();
  try {
    const result = await client.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1 LIMIT 1',
      [email],
    );
    return result.rows[0]?.id ?? null;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// GraphQL Yoga — context factory with auth, per-request transaction, rate limiting
// ---------------------------------------------------------------------------
const yoga = createYoga({
  schema,
  graphiql: env.NODE_ENV !== 'production',
  cors: {
    origin: env.WEB_ORIGIN,
    credentials: true,
    methods: ['POST', 'GET', 'OPTIONS'],
  },
  maskedErrors: env.NODE_ENV === 'production',

  context: async (initialCtx) => {
    const request = initialCtx.request;

    // Enforce depth + cost limits before we touch the DB.
    if (initialCtx.params.query) {
      const { parse } = await import('graphql');
      const doc = parse(initialCtx.params.query);
      validateQueryLimits(doc);
    }

    // Rate-limit by IP.
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
    await consumeApiRateLimit(ip);

    // Auth: Bearer header first, then httpOnly cookie fallback.
    const authHeader = request.headers.get('authorization');
    const cookieHeader = request.headers.get('cookie');
    const token = extractBearerToken(authHeader) ?? extractCookieToken(cookieHeader);

    if (!token) {
      throw unauthenticated('Authentication required: provide a Bearer token or sign in');
    }

    const auth = await verifyToken(token);

    // Guard against valid JWT for a deleted/non-existent user.
    const existingUser = await findUserById(auth.userId);
    if (!existingUser) {
      throw unauthenticated('User account not found');
    }

    const db = await createRequestContext(pool, auth);
    return { auth, db, req: request as unknown as IncomingMessage };
  },

  plugins: [
    {
      onResponse({ response, request, serverContext }) {
        // why: serverContext may be undefined during error short-circuits
        const ctx = serverContext as { auth?: { userId?: string } } | undefined;
        logger.info(
          {
            requestId: request.headers.get('x-request-id'),
            method: request.method,
            path: new URL(request.url, 'http://localhost').pathname,
            userId: ctx?.auth?.userId,
            status: response.status,
          },
          'Request processed',
        );
      },
    },
  ],
});

// ---------------------------------------------------------------------------
// HTTP server — GraphQL at /graphql, dev-token at /auth/dev-token
// ---------------------------------------------------------------------------
const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  // Dev token endpoint: POST /auth/dev-token { email }
  if (req.method === 'POST' && req.url === '/auth/dev-token') {
    if (env.NODE_ENV === 'production') {
      res.writeHead(404).end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');

    let email: string | undefined;
    try {
      const parsed = JSON.parse(body) as { email?: unknown };
      if (typeof parsed.email === 'string') email = parsed.email;
    } catch {
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }

    if (!email) {
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'email is required' }));
      return;
    }

    // pm_app can SELECT on users without RLS (migration 0008 grants SELECT on all tables).
    const userId = await findUserIdByEmail(email);
    if (!userId) {
      res
        .writeHead(404, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: `No seeded user with email: ${email}` }));
      return;
    }

    try {
      const token = await issueDevToken(userId);
      res
        .writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `pm_dev_token=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`,
          'Access-Control-Allow-Origin': env.WEB_ORIGIN,
          'Access-Control-Allow-Credentials': 'true',
        })
        .end(JSON.stringify({ token }));
    } catch (err) {
      logger.error({ err }, 'Dev token issuance failed');
      res
        .writeHead(500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'Token issuance failed' }));
    }
    return;
  }

  // CORS pre-flight for /auth/dev-token
  if (req.method === 'OPTIONS' && req.url === '/auth/dev-token') {
    res
      .writeHead(204, {
        'Access-Control-Allow-Origin': env.WEB_ORIGIN,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      })
      .end();
    return;
  }

  // Everything else → Yoga handles /graphql
  await yoga.handleNodeRequestAndResponse(req, res);
});

server.listen(env.PORT, () => {
  logger.info(`API ready at http://localhost:${env.PORT}${yoga.graphqlEndpoint}`);
});
