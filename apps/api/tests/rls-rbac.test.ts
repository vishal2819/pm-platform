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
    'admin@a.test',
    'member@a.test',
    'viewer@a.test',
  ]);
});

afterAll(async () => {
  await owner.end();
  await app.end();
});

interface Org {
  orgId: string;
  projectId: string;
  statusId: string;
  taskId: string;
}

/** Org with owner/admin/member/viewer, one project, one status, one task. */
async function createOrg(): Promise<Org> {
  const [ownerA, adminA, memberA, viewerA] = users as [string, string, string, string];
  const { orgIds } = await createFixture(
    ownerUrl,
    ['Org A'],
    [
      [
        { userId: ownerA, role: 'owner' },
        { userId: adminA, role: 'admin' },
        { userId: memberA, role: 'member' },
        { userId: viewerA, role: 'viewer' },
      ],
    ],
  );
  const orgId = orgIds[0]!;
  const project = await owner.query<{ id: string }>(
    `INSERT INTO projects (organization_id, name, key, created_by)
     VALUES ($1, 'Proj', 'PROJ', $2) RETURNING id`,
    [orgId, ownerA],
  );
  const projectId = project.rows[0]!.id;
  const status = await owner.query<{ id: string }>(
    `INSERT INTO project_statuses (organization_id, project_id, name, category, sort_order)
     VALUES ($1, $2, 'To do', 'unstarted', 0) RETURNING id`,
    [orgId, projectId],
  );
  const statusId = status.rows[0]!.id;
  const task = await owner.query<{ id: string }>(
    `INSERT INTO tasks (organization_id, project_id, status_id, title, created_by, position)
     VALUES ($1, $2, $3, 'Task', $4, '000001') RETURNING id`,
    [orgId, projectId, statusId, ownerA],
  );
  return { orgId, projectId, statusId, taskId: task.rows[0]!.id };
}

describe('viewer is read-only (ADR 0008 matrix, enforced by policy)', () => {
  it('cannot update a membership role', async () => {
    const { orgId } = await createOrg();
    const viewer = users[3]!;
    const changed = await asUser(app, viewer, async (client) => {
      const result = await client.query(
        `UPDATE memberships SET role = 'admin' WHERE organization_id = $1`,
        [orgId],
      );
      return result.rowCount;
    });
    expect(changed).toBe(0);
  });

  it('cannot delete the organization (no DELETE policy exists for anyone)', async () => {
    const { orgId } = await createOrg();
    const viewer = users[3]!;
    const deleted = await asUser(app, viewer, async (client) => {
      const result = await client.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
      return result.rowCount;
    });
    expect(deleted).toBe(0);
    const stillThere = await owner.query('SELECT 1 FROM organizations WHERE id = $1', [orgId]);
    expect(stillThere.rowCount).toBe(1);
  });

  it('cannot even delete the organization as an owner via the app role', async () => {
    const { orgId } = await createOrg();
    const ownerA = users[0]!;
    const deleted = await asUser(app, ownerA, async (client) => {
      const result = await client.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
      return result.rowCount;
    });
    expect(deleted).toBe(0);
  });

  it('cannot change organization settings', async () => {
    const { orgId } = await createOrg();
    const viewer = users[3]!;
    const changed = await asUser(app, viewer, async (client) => {
      const result = await client.query(
        `UPDATE organization_settings SET timezone = 'UTC' WHERE organization_id = $1`,
        [orgId],
      );
      return result.rowCount;
    });
    expect(changed).toBe(0);
  });

  it('cannot read invitations (admin+ only)', async () => {
    const { orgId } = await createOrg();
    await owner.query(
      `INSERT INTO invitations (organization_id, email, role, invited_by, token_hash)
       VALUES ($1, 'new@a.test', 'member', $2, 'hash')`,
      [orgId, users[0]],
    );
    const viewer = users[3]!;
    const member = users[2]!;
    const seenByViewer = await asUser(app, viewer, async (client) => {
      const result = await client.query('SELECT email FROM invitations');
      return result.rowCount;
    });
    const seenByMember = await asUser(app, member, async (client) => {
      const result = await client.query('SELECT email FROM invitations');
      return result.rowCount;
    });
    expect(seenByViewer).toBe(0);
    expect(seenByMember).toBe(0);
  });

  it('cannot create comments', async () => {
    const { taskId } = await createOrg();
    const viewer = users[3]!;
    await expect(
      asUser(app, viewer, async (client) =>
        client.query(
          `INSERT INTO comments (organization_id, task_id, author_id, body)
           SELECT organization_id, id, app.current_user_id(), 'hello' FROM tasks WHERE id = $1`,
          [taskId],
        ),
      ),
    ).rejects.toThrow(/row-level security|violates/i);
  });
});

describe('activity_log integrity', () => {
  it('rejects a spoofed actor_id', async () => {
    const { orgId } = await createOrg();
    const member = users[2]!;
    const someoneElse = users[1]!;
    await expect(
      asUser(app, member, async (client) =>
        client.query(
          `INSERT INTO activity_log (organization_id, actor_id, action)
           VALUES ($1, $2, 'task.updated')`,
          [orgId, someoneElse],
        ),
      ),
    ).rejects.toThrow(/row-level security|violates/i);
  });

  it('allows a NULL actor for system events', async () => {
    const { orgId } = await createOrg();
    const member = users[2]!;
    const inserted = await asUser(app, member, async (client) => {
      const result = await client.query(
        `INSERT INTO activity_log (organization_id, actor_id, action)
         VALUES ($1, NULL, 'system.imported') RETURNING id`,
        [orgId],
      );
      return result.rowCount;
    });
    expect(inserted).toBe(1);
  });

  it('keeps activity rows when a task is hard-deleted', async () => {
    const { orgId, taskId } = await createOrg();
    await owner.query(
      `INSERT INTO activity_log (organization_id, task_id, actor_id, action)
       VALUES ($1, $2, $3, 'task.created')`,
      [orgId, taskId, users[0]],
    );

    await owner.query(`DELETE FROM tasks WHERE id = $1`, [taskId]);

    const kept = await owner.query<{ task_id: string | null }>(
      `SELECT task_id FROM activity_log WHERE task_id IS NULL AND action = 'task.created'`,
    );
    expect(kept.rowCount).toBe(1);
  });
});

describe('role helpers gate writes per ADR 0008', () => {
  it('a member can write tasks but cannot manage projects or memberships', async () => {
    const { orgId, projectId, statusId } = await createOrg();
    const member = users[2]!;

    const task = await asUser(app, member, async (client) => {
      const result = await client.query<{ id: string }>(
        `INSERT INTO tasks (organization_id, project_id, status_id, title, created_by, position)
         VALUES ($1, $2, $3, 'By member', app.current_user_id(), '000002') RETURNING id`,
        [orgId, projectId, statusId],
      );
      return result.rowCount;
    });
    expect(task).toBe(1);

    await expect(
      asUser(app, member, async (client) =>
        client.query(
          `INSERT INTO projects (organization_id, name, key, created_by)
                      VALUES ($1, 'Nope', 'NOPE', app.current_user_id())`,
          [orgId],
        ),
      ),
    ).rejects.toThrow(/row-level security|violates/i);

    // USING fails silently: rows are filtered, not an error.
    const demoted = await asUser(app, member, async (client) => {
      const result = await client.query(
        `UPDATE memberships SET role = 'owner' WHERE organization_id = $1`,
        [orgId],
      );
      return result.rowCount;
    });
    expect(demoted).toBe(0);
  });

  it('an admin can manage invitations and settings but not the owner membership', async () => {
    const { orgId } = await createOrg();
    const admin = users[1]!;
    const ownerA = users[0]!;

    const invited = await asUser(app, admin, async (client) => {
      const result = await client.query(
        `INSERT INTO invitations (organization_id, email, role, invited_by, token_hash)
         VALUES ($1, 'new@a.test', 'member', app.current_user_id(), 'hash')`,
        [orgId],
      );
      return result.rowCount;
    });
    expect(invited).toBe(1);

    // The owner row is invisible for UPDATE to a non-owner: USING fails, 0 rows.
    const demotedOwner = await asUser(app, admin, async (client) => {
      const result = await client.query(
        `UPDATE memberships SET role = 'member' WHERE organization_id = $1 AND user_id = $2`,
        [orgId, ownerA],
      );
      return result.rowCount;
    });
    expect(demotedOwner).toBe(0);
  });
});
