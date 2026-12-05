import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from './auth.js';

export interface RequestDbContext {
  client: PoolClient;
  release: (commit?: boolean) => Promise<void>;
}

export async function createRequestContext(
  dbPool: Pool,
  authContext: AuthContext,
): Promise<RequestDbContext> {
  const client = await dbPool.connect();

  await client.query('BEGIN');
  await client.query('SELECT set_config($1, $2, true)', [
    'app.current_user_id',
    authContext.userId,
  ]);

  let released = false;

  const release = async (commit = true): Promise<void> => {
    if (released) return;
    released = true;

    try {
      if (commit) {
        await client.query('COMMIT');
      } else {
        await client.query('ROLLBACK');
      }
    } finally {
      client.release();
    }
  };

  return { client, release };
}
