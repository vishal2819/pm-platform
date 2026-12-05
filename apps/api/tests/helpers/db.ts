import { Pool, type PoolClient } from 'pg';

/** Test-only connection data, kept separate from the development databases. */
export interface TestDatabases {
  appUrl: string;
  ownerUrl: string;
}

export function testDatabases(): TestDatabases {
  const appUrl = process.env.TEST_DATABASE_URL;
  const ownerUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  if (!appUrl || !ownerUrl) {
    throw new Error(
      'TEST_DATABASE_URL and TEST_MIGRATION_DATABASE_URL must be set. ' +
        'Copy .env.example to .env and run `docker compose up -d`.',
    );
  }
  return { appUrl, ownerUrl };
}

const TENANT_TABLES = [
  'activity_log',
  'comments',
  'task_labels',
  'labels',
  'tasks',
  'project_statuses',
  'projects',
  'organization_settings',
  'memberships',
  'invitations',
  'users',
  'organizations',
];

/**
 * Empties every table. Runs as the owner, so RLS does not restrict the truncate and test
 * files cannot inherit rows from each other.
 */
export async function resetDatabase(ownerUrl: string): Promise<void> {
  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    await pool.query(`TRUNCATE ${TENANT_TABLES.join(', ')} RESTART IDENTITY CASCADE`);
  } finally {
    await pool.end();
  }
}

export interface Fixture {
  userIds: string[];
  orgIds: string[];
}

/**
 * Creates organizations and members with the owner connection, bypassing RLS on purpose:
 * fixtures must be able to set up rows the app role could not create directly.
 *
 * `members` is a list of membership lists, one per organization. Every membership row is
 * `(organization, user, role)`.
 */
export async function createFixture(
  ownerUrl: string,
  organizations: string[],
  members: { userId: string; role: 'owner' | 'admin' | 'member' | 'viewer' }[][],
): Promise<Fixture> {
  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    const orgIds: string[] = [];
    for (const [index, name] of organizations.entries()) {
      const org = await pool.query<{ id: string }>(
        `INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id`,
        [name, `org-${index + 1}`],
      );
      const orgId = org.rows[0]!.id;
      orgIds.push(orgId);
      await pool.query('INSERT INTO organization_settings (organization_id) VALUES ($1)', [orgId]);
      for (const membership of members[index] ?? []) {
        await pool.query(
          `INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, $3)`,
          [orgId, membership.userId, membership.role],
        );
      }
    }
    return { orgIds, userIds: members.flat().map((membership) => membership.userId) };
  } finally {
    await pool.end();
  }
}

export async function createUsers(
  ownerUrl: string,
  emails: string[],
  displayNames: string[] = emails,
): Promise<string[]> {
  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    const ids: string[] = [];
    for (const [index, email] of emails.entries()) {
      const row = await pool.query<{ id: string }>(
        `INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id`,
        [email, displayNames[index] ?? email],
      );
      ids.push(row.rows[0]!.id);
    }
    return ids;
  } finally {
    await pool.end();
  }
}

/**
 * Runs work as one user, using the same protocol the API will use: a transaction plus a
 * transaction-local `app.current_user_id` set through set_config (SET cannot take $1).
 */
export async function asUser<T>(
  pool: Pool,
  userId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', ['app.current_user_id', userId]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
