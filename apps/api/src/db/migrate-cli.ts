import { parseEnv } from '../config/env.js';
import { migrate } from './migrate.js';

/**
 * CLI entry point: `npm run db:migrate`.
 *
 * Uses the owner connection because migrations are DDL. The API itself never sees this URL;
 * it connects as the non-owner role so RLS applies (ADR 0004).
 */
const env = parseEnv();
const url = env.MIGRATION_DATABASE_URL;

if (!url) {
  console.error('MIGRATION_DATABASE_URL is not set. Copy .env.example to .env and retry.');
  process.exit(1);
}

await migrate(url, { log: (message) => console.info(message) });
