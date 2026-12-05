import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { asUser, createFixture, createUsers, resetDatabase, testDatabases } from './helpers/db.js';

const { appUrl, ownerUrl } = testDatabases();
const pool = new Pool({ connectionString: appUrl, max: 4 });

/** Four people: two in org A, two in org B. */
let users: string[];

beforeEach(async () => {
  await resetDatabase(ownerUrl);
  users = await createUsers(ownerUrl, [
    'owner@a.test',
    'member@a.test',
    'owner@b.test',
    'member@b.test',
  ]);
});

afterAll(async () => {
  await pool.end();
});

async function twoOrganizations(memberAInBothOrgs = false) {
  const [ownerA, memberA, ownerB, memberB] = users as [string, string, string, string];
  const fixture = await createFixture(
    ownerUrl,
    ['Org A', 'Org B'],
    [
      [
        { userId: ownerA, role: 'owner' },
        { userId: memberA, role: 'member' },
      ],
      [
        { userId: ownerB, role: 'owner' },
        { userId: memberB, role: 'member' },
      ],
    ],
  );
  if (memberAInBothOrgs) {
    const owner = new Pool({ connectionString: ownerUrl, max: 1 });
    await owner.query(
      `INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'viewer')`,
      [fixture.orgIds[1]!, memberA],
    );
    await owner.end();
  }
  return { ...fixture, ownerA, memberA, ownerB, memberB };
}

describe('row-level security', () => {
  it('lets a member see teammates in a shared organization but no other tenant', async () => {
    const { memberA, ownerA, ownerB, memberB } = await twoOrganizations();

    const visibleUsers = await asUser(pool, memberA, async (client) => {
      const result = await client.query<{ id: string }>('SELECT id FROM users');
      return result.rows.map((row) => row.id);
    });

    expect(new Set(visibleUsers)).toEqual(new Set([ownerA, memberA]));
    expect(visibleUsers).not.toContain(ownerB);
    expect(visibleUsers).not.toContain(memberB);
  });

  it('shows only the caller organization membership rows', async () => {
    const { memberA, memberB } = await twoOrganizations();

    const memberships = await asUser(pool, memberA, async (client) => {
      const result = await client.query<{ user_id: string }>(
        'SELECT user_id FROM memberships ORDER BY user_id',
      );
      return result.rows.map((row) => row.user_id);
    });

    expect(memberships).toContain(memberA);
    expect(memberships).not.toContain(memberB);
    expect(memberships).toHaveLength(2);
  });

  it('reads across every organization a multi-org user belongs to', async () => {
    const { orgIds, memberA } = await twoOrganizations(true);

    const visibleOrgs = await asUser(pool, memberA, async (client) => {
      const result = await client.query<{ id: string }>('SELECT id FROM organizations');
      return result.rows.map((row) => row.id);
    });

    expect(new Set(visibleOrgs)).toEqual(new Set(orgIds));
  });

  it('rejects writes into an organization the caller does not belong to', async () => {
    const { orgIds, memberA } = await twoOrganizations();

    await expect(
      asUser(pool, memberA, (client) =>
        client.query(
          `INSERT INTO projects (organization_id, name, key) VALUES ($1, 'Sneaky', 'SNK')`,
          [orgIds[1]],
        ),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('returns no tenant rows when the identity is unset (fail closed)', async () => {
    await twoOrganizations();
    const result = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM organizations',
    );
    expect(result.rows[0]!.count).toBe(0);
  });

  it('does not leak the identity across pooled connections', async () => {
    const { orgIds, memberA, ownerB } = await twoOrganizations();
    const single = new Pool({ connectionString: appUrl, max: 1 });

    try {
      const first = await asUser(single, memberA, async (client) => {
        const result = await client.query<{ id: string }>('SELECT id FROM organizations');
        return result.rows.map((row) => row.id);
      });
      expect(first).toEqual([orgIds[0]]);

      // Same pool, same physical connection, no identity set: nothing is visible.
      const unset = await single.query<{ uid: string | null; count: number }>(
        `SELECT current_setting('app.current_user_id', true) AS uid,
                (SELECT count(*)::int FROM organizations) AS count`,
      );
      expect(unset.rows[0]!.count).toBe(0);
      expect(unset.rows[0]!.uid ?? '').toBe('');

      // The previous caller's setting did not follow the connection into this request.
      const second = await asUser(single, ownerB, async (client) => {
        const result = await client.query<{ id: string }>('SELECT id FROM organizations');
        return result.rows.map((row) => row.id);
      });
      expect(second).toEqual([orgIds[1]]);
    } finally {
      await single.end();
    }
  });

  it('creates an organization and its first owner membership atomically', async () => {
    await twoOrganizations();
    const [ownerA] = users as [string, ...string[]];

    const orgId = await asUser(pool, ownerA, async (client) => {
      const result = await client.query<{ id: string }>(
        `SELECT app.create_organization('New Org', 'new-org') AS id`,
      );
      return result.rows[0]!.id;
    });

    const created = await asUser(pool, ownerA, async (client) => {
      const org = await client.query<{ role: string; settings: number }>(
        `SELECT m.role,
                (SELECT count(*)::int FROM organization_settings s
                  WHERE s.organization_id = m.organization_id) AS settings
         FROM memberships m
         WHERE m.organization_id = $1 AND m.user_id = $2`,
        [orgId, ownerA],
      );
      return org.rows[0]!;
    });

    expect(created.role).toBe('owner');
    expect(created.settings).toBe(1);
  });
});
