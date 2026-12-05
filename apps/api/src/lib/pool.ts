import { Pool, type PoolConfig } from 'pg';
import type { AppEnv } from '../config/env.js';

let pool: Pool | null = null;

export function createPool(env: AppEnv): Pool {
  if (pool) return pool;

  const config: PoolConfig = {
    connectionString: env.DATABASE_URL,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // why: server-side startup options, not a 'connect' handler. pg does not await async
    // listeners, so a SET issued there could race the first query on a fresh connection.
    options: '-c statement_timeout=5000 -c idle_in_transaction_session_timeout=10000',
  };

  pool = new Pool(config);
  return pool;
}

export function getPool(): Pool {
  if (!pool) {
    throw new Error('Pool not initialized. Call createPool() first.');
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
