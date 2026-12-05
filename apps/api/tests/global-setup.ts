import { migrate } from '../src/db/migrate.js';
import { testDatabases } from './helpers/db.js';

/** Migrates the test database once before the suite, using the owner connection. */
export default async function setup(): Promise<void> {
  const { ownerUrl } = testDatabases();
  await migrate(ownerUrl, { log: (message) => console.info(message) });
}
