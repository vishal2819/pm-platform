import { parseEnv } from '../config/env.js';
import { seed } from './seed.js';

/**
 * CLI entry point: `npm run db:seed`.
 * Uses the owner connection: the first memberships cannot be inserted under RLS.
 */
const env = parseEnv();
const url = env.MIGRATION_DATABASE_URL;

if (!url) {
  console.error('MIGRATION_DATABASE_URL is not set. Copy .env.example to .env and retry.');
  process.exit(1);
}

const summary = await seed(url, (message) => console.info(message));
console.info(
  `Seed complete: ${summary.organizations} organizations, ${summary.users} users, ` +
    `${summary.projects} projects, ${summary.tasks} tasks.`,
);
