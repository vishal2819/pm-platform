#!/usr/bin/env node
/**
 * Exports the migrated schema to part1/schema.sql, or verifies the checked-in copy
 * has not drifted from the migrations.
 *
 * A dump is used instead of generated DDL because the dump is what Postgres actually
 * enforces: policies, CHECKs, composite FKs and grants included. That is what makes
 * "the design and the implementation never diverge" a checkable claim rather than a promise.
 *
 * pg_dump runs inside the pinned Postgres container so the output does not depend on a
 * locally installed client version. Set PG_CONTAINER to target another container (CI does).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..', '..', '..');
const migrationsDir = join(repoRoot, 'apps', 'api', 'src', 'db', 'migrations');
const targetPath = join(repoRoot, 'part1', 'schema.sql');
const checkOnly = process.argv.includes('--check');

const hasMigrations =
  existsSync(migrationsDir) && readdirSync(migrationsDir).some((file) => file.endsWith('.sql'));

if (!hasMigrations) {
  console.log('No migrations yet; nothing to export. Phase 1 adds them.');
  process.exit(0);
}

const container = process.env.PG_CONTAINER ?? 'pm-postgres';
const header = [
  '-- GENERATED FILE - do not edit by hand.',
  '-- Source of truth: apps/api/src/db/migrations/*.sql',
  '-- Regenerate: npm run schema:export   |   Verify: npm run schema:check',
  '',
].join('\n');

let dump;
try {
  dump = execFileSync(
    'docker',
    ['exec', container, 'pg_dump', '-U', 'pm_owner', '-d', 'pm', '--schema-only', '--no-owner'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
} catch (error) {
  console.error(`pg_dump failed in container "${container}". Is docker compose up -d running?`);
  throw error;
}

const next = `${header}${normalize(dump)}\n`;

if (!checkOnly) {
  writeFileSync(targetPath, next);
  console.log(`Wrote ${targetPath}`);
  process.exit(0);
}

if (!existsSync(targetPath)) {
  console.error('part1/schema.sql is missing. Run `npm run schema:export` and commit the result.');
  process.exit(1);
}

const current = readFileSync(targetPath, 'utf8');
if (current.trimEnd() === next.trimEnd()) {
  console.log('part1/schema.sql matches the migrations.');
  process.exit(0);
}

const currentLines = current.split('\n');
const nextLines = next.split('\n');
const firstDiff = currentLines.findIndex((line, index) => line !== nextLines[index]);
const from = Math.max(0, firstDiff - 3);

console.error(
  `Schema drift at line ${firstDiff + 1}. Expected (migrations) vs actual (committed):`,
);
for (let index = from; index < Math.min(firstDiff + 4, nextLines.length); index += 1) {
  console.error(`  ${String(index + 1).padStart(4)} | ${nextLines[index] ?? ''}`);
  console.error(`       | ${currentLines[index] ?? ''}`);
}
console.error('Run `npm run schema:export` and commit the regenerated file.');
process.exit(1);

/**
 * Strips the non-deterministic and environment-specific noise pg_dump emits:
 * the random `\restrict` guard token (pg_dump 18) and session SET statements.
 */
function normalize(sql) {
  return sql
    .split('\n')
    .filter((line) => !/^\\(un)?restrict /.test(line))
    .filter((line) => !/^SET /.test(line))
    .filter((line) => !line.startsWith('SELECT pg_catalog.set_config'))
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
