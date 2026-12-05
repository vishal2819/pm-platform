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
    // statement_timeout and idle_in_transaction_session_timeout set via options
    // pg doesn't support these directly in config, so we set them on checkout
  };

  pool = new Pool(config);

  // Set timeouts on each new connection
  pool.on('connect', async (client) => {
    await client.query("SET statement_timeout = '5s'");
    await client.query("SET idle_in_transaction_session_timeout = '10s'");
  });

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
