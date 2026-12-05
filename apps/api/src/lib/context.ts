import type { YogaInitialContext } from 'graphql-yoga';
import type { IncomingMessage } from 'http';
import { getPool } from './pool.js';
import { verifyToken, extractBearerToken, type AuthContext } from './auth.js';
import { createRequestContext, type RequestDbContext } from './db-context.js';

export interface YogaContext {
  auth: AuthContext;
  db: RequestDbContext;
  req: IncomingMessage;
}

export async function createYogaContext(initialContext: YogaInitialContext): Promise<YogaContext> {
  const request = initialContext.request;
  const authHeader = request.headers.get('authorization');

  const token = extractBearerToken(authHeader);
  if (!token) {
    throw new Error('UNAUTHENTICATED');
  }

  const auth = await verifyToken(token);
  const pool = getPool();
  const db = await createRequestContext(pool, auth);

  return { auth, db, req: request as unknown as IncomingMessage };
}
