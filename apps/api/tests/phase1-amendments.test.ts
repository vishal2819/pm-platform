import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { asUser, createFixture, createUsers, resetDatabase, testDatabases } from './helpers/db.js';

const { appUrl, ownerUrl } = testDatabases();
const owner = new Pool({ connectionString: ownerUrl, max: 2 });
const app = new Pool({ connectionString: appUrl, max: 2 });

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
  await owner.end();
  await app.end();
});

/** Creates a project with the five standard statuses; returns ids the tests can use. */
async function createProject(orgId: string, createdBy: string, key: string) {
  const project = await owner.query<{ id: string }>(
    `INSERT INTO projects (organization_id, name, key, created_by)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [orgId, `Project ${key}`, key, createdBy],
  );
  const projectId = project.rows[0]!.id;
  const statusIds: string[] = [];
  const statuses = [
    ['Backlog', 'backlog'],
    ['To do', 'unstarted'],
    ['In progress', 'started'],
    ['Done', 'completed'],
    ['Canceled', 'canceled'],
  ] as const;
  for (const [index, [name, category]] of statuses.entries()) {
    const status = await owner.query<{ id: string }>(
      `INSERT INTO project_statuses (organization_id, project_id, name, category, sort_order)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [orgId, projectId, name, category, index],
    );
    statusIds.push(status.rows[0]!.id);
  }
  return { projectId, statusIds };
}

async function createTask(options: {
  orgId: string;
  projectId: string;
  statusId: string;
  createdBy: string;
  title: string;
  dueDate: string | null;
  position?: string;
}): Promise<string> {
  const task = await owner.query<{ id: string }>(
    `INSERT INTO tasks (organization_id, project_id, status_id, title, created_by, due_date, position)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [
      options.orgId,
      options.projectId,
      options.statusId,
      options.title,
      options.createdBy,
      options.dueDate,
      options.position ?? '000001',
    ],
  );
  return task.rows[0]!.id;
}

describe('cross-project task query', () => {
  it('returns overdue tasks from every organization the caller belongs to', async () => {
    const [ownerA, memberA, ownerB, memberB] = users as [string, string, string, string];
    const { orgIds } = await createFixture(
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
          { userId: memberA, role: 'viewer' },
        ],
      ],
    );

    const projectA = await createProject(orgIds[0]!, ownerA, 'AAA');
    const projectB = await createProject(orgIds[1]!, ownerB, 'BBB');

    const overdueA = await createTask({
      orgId: orgIds[0]!,
      projectId: projectA.projectId,
      statusId: projectA.statusIds[1]!,
      createdBy: ownerA,
      title: 'Overdue in A',
      dueDate: '2026-01-01',
      position: '000001',
    });
    const overdueB = await createTask({
      orgId: orgIds[1]!,
      projectId: projectB.projectId,
      statusId: projectB.statusIds[1]!,
      createdBy: ownerB,
      title: 'Overdue in B',
      dueDate: '2026-01-02',
      position: '000001',
    });
    await createTask({
      orgId: orgIds[0]!,
      projectId: projectA.projectId,
      statusId: projectA.statusIds[1]!,
      createdBy: ownerA,
      title: 'Future in A',
      dueDate: '2999-01-01',
      position: '000002',
    });

    // Same shape as the Phase 4 query: no project filter, overdue predicate, keyset order.
    const rows = await asUser(app, memberA, async (client) => {
      const result = await client.query<{ id: string; project_id: string }>(
        `SELECT t.id, t.project_id
         FROM tasks t
         WHERE t.deleted_at IS NULL
           AND t.due_date < current_date
         ORDER BY t.due_date, t.id`,
      );
      return result.rows;
    });

    expect(rows.map((row) => row.id)).toEqual([overdueA, overdueB]);
    expect(new Set(rows.map((row) => row.project_id))).toEqual(
      new Set([projectA.projectId, projectB.projectId]),
    );
  });
});

describe('optimistic concurrency', () => {
  it('increments version and rejects a stale expectedVersion', async () => {
    const [ownerA, memberA] = users as [string, string, string, string];
    const { orgIds } = await createFixture(
      ownerUrl,
      ['Org A'],
      [
        [
          { userId: ownerA, role: 'owner' },
          { userId: memberA, role: 'member' },
        ],
      ],
    );
    const project = await createProject(orgIds[0]!, ownerA, 'OCC');
    const taskId = await createTask({
      orgId: orgIds[0]!,
      projectId: project.projectId,
      statusId: project.statusIds[0]!,
      createdBy: ownerA,
      title: 'Versioned',
      dueDate: null,
    });

    const first = await asUser(app, memberA, async (client) => {
      const result = await client.query<{ version: number }>(
        `UPDATE tasks SET title = 'First edit'
         WHERE id = $1 AND version = 1 RETURNING version`,
        [taskId],
      );
      return result.rows[0]?.version;
    });
    expect(first).toBe(2);

    const stale = await asUser(app, memberA, async (client) => {
      const result = await client.query(
        `UPDATE tasks SET title = 'Stale edit'
         WHERE id = $1 AND version = 1`,
        [taskId],
      );
      return result.rowCount;
    });
    expect(stale).toBe(0);
  });
});

describe('last-owner invariant', () => {
  it('refuses to demote or remove the only owner, and allows it once another owner exists', async () => {
    const [ownerA, memberA] = users as [string, string, string, string];
    const { orgIds } = await createFixture(
      ownerUrl,
      ['Org A'],
      [
        [
          { userId: ownerA, role: 'owner' },
          { userId: memberA, role: 'member' },
        ],
      ],
    );
    const orgId = orgIds[0]!;

    await expect(
      owner.query(`UPDATE memberships SET role = 'member' WHERE organization_id = $1`, [orgId]),
    ).rejects.toThrow(/at least one owner/);

    await expect(
      owner.query(`DELETE FROM memberships WHERE organization_id = $1 AND user_id = $2`, [
        orgId,
        ownerA,
      ]),
    ).rejects.toThrow(/at least one owner/);

    // Promoting a second owner makes the demotion legal.
    await owner.query(
      `UPDATE memberships SET role = 'owner' WHERE organization_id = $1 AND user_id = $2`,
      [orgId, memberA],
    );
    await expect(
      owner.query(
        `UPDATE memberships SET role = 'admin' WHERE organization_id = $1 AND user_id = $2`,
        [orgId, ownerA],
      ),
    ).resolves.toBeDefined();

    // Now memberA is the only owner again; removing them is rejected.
    await expect(
      owner.query(`DELETE FROM memberships WHERE organization_id = $1 AND user_id = $2`, [
        orgId,
        memberA,
      ]),
    ).rejects.toThrow(/at least one owner/);
  });
});

describe('invitation visibility', () => {
  it('is admin+ only: members cannot read invitations, admins of the org can', async () => {
    const [ownerA, memberA, ownerB, memberB] = users as [string, string, string, string];
    const { orgIds } = await createFixture(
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

    await owner.query(
      `INSERT INTO invitations (organization_id, email, role, invited_by, token_hash)
       VALUES ($1, 'new@a.test', 'member', $2, 'hash-a')`,
      [orgIds[0], ownerA],
    );

    // Owner sees it (owner is admin+); a plain member does not; a foreign org's member does not.
    const visibleToOwner = await asUser(app, ownerA, async (client) => {
      const result = await client.query<{ email: string }>('SELECT email FROM invitations');
      return result.rows.map((row) => row.email);
    });
    const member = await asUser(app, memberA, async (client) => {
      const result = await client.query('SELECT email FROM invitations');
      return result.rowCount;
    });
    const hidden = await asUser(app, memberB, async (client) => {
      const result = await client.query('SELECT email FROM invitations');
      return result.rowCount;
    });

    expect(visibleToOwner).toEqual(['new@a.test']);
    expect(member).toBe(0);
    expect(hidden).toBe(0);
  });
});
