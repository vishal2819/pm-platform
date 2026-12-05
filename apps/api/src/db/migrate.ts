import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Fixed key: one migration run at a time, across processes. */
const LOCK_KEY = 'pm_platform_migrations';

export type MigrationLogger = (message: string) => void;

/** A migration file on disk, with the checksum recorded in schema_migrations. */
export interface MigrationFile {
  filename: string;
  sql: string;
  checksum: string;
}

export interface MigrationOptions {
  log?: MigrationLogger;
}

/** Reads and validates the migration directory; exported so tests can assert ordering. */
export function loadMigrations(directory = migrationsDir): MigrationFile[] {
  return (
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- migrations directory, not request input
    readdirSync(directory)
      .filter((filename) => /^\d{4}_[a-z0-9_]+\.sql$/.test(filename))
      .sort()
      .map((filename) => {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- filename matched the migration regex above
        const sql = readFileSync(join(directory, filename), 'utf8');
        return {
          filename,
          sql,
          checksum: createHash('sha256').update(sql).digest('hex'),
        };
      })
  );
}

/**
 * Applies pending migrations in filename order, each in its own transaction.
 *
 * Applied files are recorded with a checksum. A changed migration is a hard failure rather
 * than a silent divergence between environments (ADR 0006). The whole run holds a
 * session-level advisory lock, so a concurrent CI job waits instead of racing.
 */
export async function migrate(databaseUrl: string, options: MigrationOptions = {}): Promise<void> {
  const log = options.log ?? (() => {});
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const applied = new Map<string, string>(
      (
        await client.query<{ filename: string; checksum: string }>(
          'SELECT filename, checksum FROM schema_migrations',
        )
      ).rows.map((row) => [row.filename, row.checksum]),
    );

    const files = loadMigrations();
    const onDisk = new Set(files.map((file) => file.filename));

    for (const filename of applied.keys()) {
      if (!onDisk.has(filename)) {
        throw new Error(`Migration ${filename} is recorded as applied but is missing from disk.`);
      }
    }

    for (const file of files) {
      const recorded = applied.get(file.filename);
      if (recorded !== undefined && recorded !== file.checksum) {
        throw new Error(
          `Migration ${file.filename} changed after it was applied (checksum mismatch). ` +
            'Add a new migration instead of editing an applied one.',
        );
      }
    }

    const pending = files.filter((file) => !applied.has(file.filename));
    if (pending.length === 0) {
      log('Schema is up to date.');
      return;
    }

    for (const file of pending) {
      await client.query('BEGIN');
      try {
        await client.query(file.sql);
        await client.query('INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)', [
          file.filename,
          file.checksum,
        ]);
        await client.query('COMMIT');
        log(`Applied ${file.filename}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file.filename} failed: ${String(error)}`, { cause: error });
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_KEY]).catch(() => {});
    await client.end();
  }
}
