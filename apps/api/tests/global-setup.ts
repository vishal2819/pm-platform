import { migrate } from '../src/db/migrate.js';
import { testDatabases } from './helpers/db.js';
import { Pool } from 'pg';

/** Migrates the test database once before the suite, using the owner connection. */
export default async function setup(): Promise<void> {
  const { ownerUrl } = testDatabases();
  // Clean any test migration entries (test_*.sql) from previous runs
  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    await pool.query(`DELETE FROM schema_migrations WHERE filename LIKE 'test_%'`).catch(() => {});
  } finally {
    await pool.end();
  }
  await migrate(ownerUrl, { log: (message) => console.info(message) });
}
