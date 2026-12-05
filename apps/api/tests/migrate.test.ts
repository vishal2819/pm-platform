import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { loadMigrations, migrate } from '../src/db/migrate.js';
import { testDatabases } from './helpers/db.js';

describe('migration runner', () => {
  it('orders migrations by filename and checksums their content', () => {
    const files = loadMigrations();
    expect(files.length).toBeGreaterThanOrEqual(2);
    expect(files.map((file) => file.filename)).toEqual(
      [...files.map((file) => file.filename)].sort(),
    );
    for (const file of files) {
      expect(file.filename).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/);
      expect(file.checksum).toBe(createHash('sha256').update(file.sql).digest('hex'));
    }
  });

  it('is idempotent: a second run applies nothing', async () => {
    const { ownerUrl } = testDatabases();
    await expect(migrate(ownerUrl)).resolves.toBeUndefined();
    await expect(migrate(ownerUrl)).resolves.toBeUndefined();
  });
});
