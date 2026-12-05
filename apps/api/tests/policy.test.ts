import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import {
  ActivityRepository,
  CommentRepository,
  InvitationRepository,
  LabelRepository,
  MembershipRepository,
  OrganizationRepository,
  ProjectRepository,
  StatusRepository,
  TaskRepository,
  UserRepository,
} from '../src/repositories/index.js';
import type { MembershipRole } from '../src/repositories/index.js';
import { canPerform, type PolicyAction } from '../src/services/authorization.js';
import { OrgService } from '../src/services/org-service.js';
import { TaskService } from '../src/services/task-service.js';
import { asUser, createFixture, createUsers, resetDatabase, testDatabases } from './helpers/db.js';

const ROLES: MembershipRole[] = ['owner', 'admin', 'member', 'viewer'];

/**
 * The ADR 0008 matrix transcribed. Declared as a full `Record<PolicyAction, …>` so adding an
 * action or role without a cell here is a compile error, not an untested path.
 *
 * `comment:edit_own` / `comment:delete_own` are asserted with matching ownership; the
 * ownership mismatch/absent cases are covered in their own block below.
 */
const MATRIX: Record<PolicyAction, Record<MembershipRole, boolean>> = {
  'org:read': { owner: true, admin: true, member: true, viewer: true },
  'org:update_settings': { owner: true, admin: true, member: false, viewer: false },
  'org:delete': { owner: true, admin: false, member: false, viewer: false },
  'member:invite': { owner: true, admin: true, member: false, viewer: false },
  'member:manage': { owner: true, admin: true, member: false, viewer: false },
  'member:manage_owner': { owner: true, admin: false, member: false, viewer: false },
  'project:write': { owner: true, admin: true, member: false, viewer: false },
  'status:write': { owner: true, admin: true, member: false, viewer: false },
  'label:write': { owner: true, admin: true, member: false, viewer: false },
  'task:write': { owner: true, admin: true, member: true, viewer: false },
  'comment:create': { owner: true, admin: true, member: true, viewer: false },
  'comment:edit_own': { owner: true, admin: true, member: true, viewer: false },
  'comment:delete_any': { owner: true, admin: true, member: false, viewer: false },
  'comment:delete_own': { owner: true, admin: true, member: true, viewer: false },
};

const ACTIONS = Object.keys(MATRIX) as PolicyAction[];

const OWN_ACTIONS: PolicyAction[] = ['comment:edit_own', 'comment:delete_own'];

describe('ADR 0008 role × action matrix', () => {
  const cases = ROLES.flatMap((role) =>
    ACTIONS.map((action) => ({ role, action, expected: MATRIX[action][role] })),
  );

  it.each(cases)('$role × $action is $expected', ({ role, action, expected }) => {
    // `*_own` actions are exercised with matching ownership, where the role grant applies.
    const ownership = OWN_ACTIONS.includes(action)
      ? { actorId: 'user-1', resourceOwnerId: 'user-1' }
      : {};
    expect(canPerform(role, action, ownership)).toBe(expected);
  });
});

describe('ownership-scoped comment actions', () => {
  it.each(['owner', 'admin', 'member'] as MembershipRole[])(
    '%s may edit and delete a comment it authored, and only that one',
    (role) => {
      expect(canPerform(role, 'comment:edit_own', { actorId: 'a', resourceOwnerId: 'a' })).toBe(
        true,
      );
      expect(canPerform(role, 'comment:edit_own', { actorId: 'a', resourceOwnerId: 'b' })).toBe(
        false,
      );
      expect(canPerform(role, 'comment:delete_own', { actorId: 'a', resourceOwnerId: 'a' })).toBe(
        true,
      );
      expect(canPerform(role, 'comment:delete_own', { actorId: 'a', resourceOwnerId: 'b' })).toBe(
        false,
      );
    },
  );

  it('denies own-comment actions when the caller or author is unknown', () => {
    expect(canPerform('member', 'comment:delete_own')).toBe(false);
    expect(canPerform('member', 'comment:delete_own', { actorId: 'a' })).toBe(false);
    expect(canPerform('member', 'comment:delete_own', { resourceOwnerId: 'a' })).toBe(false);
  });

  it('a viewer is denied every comment write even with matching ownership', () => {
    const ownership = { actorId: 'a', resourceOwnerId: 'a' };
    expect(canPerform('viewer', 'comment:create', ownership)).toBe(false);
    expect(canPerform('viewer', 'comment:edit_own', ownership)).toBe(false);
    expect(canPerform('viewer', 'comment:delete_own', ownership)).toBe(false);
    expect(canPerform('viewer', 'comment:delete_any', ownership)).toBe(false);
  });

  it('only admins and owners may delete someone else’s comment', () => {
    const other = { actorId: 'a', resourceOwnerId: 'b' };
    expect(canPerform('member', 'comment:delete_any', other)).toBe(false);
    expect(canPerform('viewer', 'comment:delete_any', other)).toBe(false);
    expect(canPerform('admin', 'comment:delete_any', other)).toBe(true);
    expect(canPerform('owner', 'comment:delete_any', other)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Integration: the matrix is actually wired into the services, and the
// database trigger backstops the last-owner invariant with CONFLICT.
// ---------------------------------------------------------------------------

const { appUrl, ownerUrl } = testDatabases();
const app = new Pool({ connectionString: appUrl, max: 4 });
const owner = new Pool({ connectionString: ownerUrl, max: 2 });

const orgSvc = new OrgService(
  new UserRepository(),
  new OrganizationRepository(),
  new MembershipRepository(),
  new ProjectRepository(),
  new LabelRepository(),
  new InvitationRepository(),
  new TaskRepository(),
  new ActivityRepository(),
);
const taskSvc = new TaskService(
  new TaskRepository(),
  new ProjectRepository(),
  new StatusRepository(),
  new MembershipRepository(),
  new LabelRepository(),
  new CommentRepository(),
  new ActivityRepository(),
);

interface Fixture {
  ownerId: string;
  adminId: string;
  memberId: string;
  viewerId: string;
  outsiderId: string;
  orgId: string;
  otherOrgId: string;
  projectId: string;
  statusId: string;
  taskId: string;
  otherTaskId: string;
}

async function seed(): Promise<Fixture> {
  const users = await createUsers(ownerUrl, [
    'owner@a.test',
    'admin@a.test',
    'member@a.test',
    'viewer@a.test',
    'owner@b.test',
  ]);
  const [ownerId, adminId, memberId, viewerId, outsiderId] = users as [
    string,
    string,
    string,
    string,
    string,
  ];
  const { orgIds } = await createFixture(
    ownerUrl,
    ['Org A', 'Org B'],
    [
      [
        { userId: ownerId, role: 'owner' },
        { userId: adminId, role: 'admin' },
        { userId: memberId, role: 'member' },
        { userId: viewerId, role: 'viewer' },
      ],
      [{ userId: outsiderId, role: 'owner' }],
    ],
  );
  const orgId = orgIds[0]!;
  const otherOrgId = orgIds[1]!;

  async function seedProject(organizationId: string, key: string) {
    const project = await owner.query<{ id: string }>(
      `INSERT INTO projects (organization_id, name, key, created_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [organizationId, `Project ${key}`, key, ownerId],
    );
    const projectId = project.rows[0]!.id;
    const status = await owner.query<{ id: string }>(
      `INSERT INTO project_statuses (organization_id, project_id, name, category, sort_order)
       VALUES ($1, $2, 'To do', 'unstarted', 0) RETURNING id`,
      [organizationId, projectId],
    );
    const statusId = status.rows[0]!.id;
    const task = await owner.query<{ id: string }>(
      `INSERT INTO tasks (organization_id, project_id, status_id, title, created_by, position)
       VALUES ($1, $2, $3, 'Task', $4, '000001') RETURNING id`,
      [organizationId, projectId, statusId, ownerId],
    );
    return { projectId, statusId, taskId: task.rows[0]!.id };
  }

  const mine = await seedProject(orgId, 'PROJ');
  const other = await seedProject(otherOrgId, 'OTHR');
  return {
    ownerId,
    adminId,
    memberId,
    viewerId,
    outsiderId,
    orgId,
    otherOrgId,
    ...mine,
    otherTaskId: other.taskId,
  };
}

let fx: Fixture;

beforeEach(async () => {
  await resetDatabase(ownerUrl);
  fx = await seed();
});

afterAll(async () => {
  await owner.end();
  await app.end();
});

async function insertComment(organizationId: string, taskId: string, authorId: string) {
  const row = await owner.query<{ id: string }>(
    `INSERT INTO comments (organization_id, task_id, author_id, body)
     VALUES ($1, $2, $3, 'hello') RETURNING id`,
    [organizationId, taskId, authorId],
  );
  return row.rows[0]!.id;
}

describe('service enforcement matches the matrix', () => {
  it('a viewer cannot create a task (FORBIDDEN, not a silent no-op)', async () => {
    await expect(
      asUser(app, fx.viewerId, (client) =>
        taskSvc.createTask(client, fx.viewerId, {
          projectId: fx.projectId,
          statusId: fx.statusId,
          title: 'Nope',
        }),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
  });

  it('a viewer cannot create a comment', async () => {
    await expect(
      asUser(app, fx.viewerId, (client) =>
        taskSvc.addComment(client, fx.viewerId, fx.taskId, 'Nope'),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
  });

  it('a member can write tasks but cannot manage projects', async () => {
    const created = await asUser(app, fx.memberId, (client) =>
      taskSvc.createTask(client, fx.memberId, {
        projectId: fx.projectId,
        statusId: fx.statusId,
        title: 'By member',
      }),
    );
    expect(created.title).toBe('By member');

    await expect(
      asUser(app, fx.memberId, (client) =>
        orgSvc.createLabel(client, fx.memberId, fx.orgId, 'Label', '#ffffff'),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
  });

  it('a member deletes only their own comment', async () => {
    const ownComment = await insertComment(fx.orgId, fx.taskId, fx.memberId);
    const otherComment = await insertComment(fx.orgId, fx.taskId, fx.ownerId);

    await expect(
      asUser(app, fx.memberId, (client) => taskSvc.deleteComment(client, fx.memberId, ownComment)),
    ).resolves.toBe(true);

    await expect(
      asUser(app, fx.memberId, (client) =>
        taskSvc.deleteComment(client, fx.memberId, otherComment),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
  });

  it('an admin moderates comments and settings but cannot touch the owner membership', async () => {
    const memberComment = await insertComment(fx.orgId, fx.taskId, fx.memberId);
    await expect(
      asUser(app, fx.adminId, (client) => taskSvc.deleteComment(client, fx.adminId, memberComment)),
    ).resolves.toBe(true);

    await expect(
      asUser(app, fx.adminId, (client) =>
        orgSvc.updateMemberRole(client, fx.adminId, fx.orgId, fx.ownerId, 'MEMBER'),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
  });

  it('an admin cannot promote themselves to owner', async () => {
    await expect(
      asUser(app, fx.adminId, (client) =>
        orgSvc.updateMemberRole(client, fx.adminId, fx.orgId, fx.adminId, 'OWNER'),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
  });

  it('an admin cannot remove the owner', async () => {
    await expect(
      asUser(app, fx.adminId, (client) =>
        orgSvc.removeMember(client, fx.adminId, fx.orgId, fx.ownerId),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
  });

  it('an owner may demote another admin', async () => {
    const updated = await asUser(app, fx.ownerId, (client) =>
      orgSvc.updateMemberRole(client, fx.ownerId, fx.orgId, fx.adminId, 'MEMBER'),
    );
    expect(updated.role).toBe('member');
  });

  it('demoting the last owner is a CONFLICT (service maps the trigger)', async () => {
    await expect(
      asUser(app, fx.ownerId, (client) =>
        orgSvc.updateMemberRole(client, fx.ownerId, fx.orgId, fx.ownerId, 'ADMIN'),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'CONFLICT' } });
  });

  it('removing the last owner is a CONFLICT (service maps the trigger)', async () => {
    await expect(
      asUser(app, fx.ownerId, (client) =>
        orgSvc.removeMember(client, fx.ownerId, fx.orgId, fx.ownerId),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'CONFLICT' } });
  });

  it('a member cannot invite (ADR: invitations are admin+)', async () => {
    await expect(
      asUser(app, fx.memberId, (client) =>
        orgSvc.inviteMember(client, fx.memberId, {
          organizationId: fx.orgId,
          email: 'new@a.test',
          role: 'MEMBER',
        }),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
  });
});

describe('cross-tenant access is NOT_FOUND, never FORBIDDEN', () => {
  it('a mutation on another tenant’s organization leaks no existence', async () => {
    await expect(
      asUser(app, fx.adminId, (client) =>
        orgSvc.updateMemberRole(client, fx.adminId, fx.otherOrgId, fx.outsiderId, 'MEMBER'),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'NOT_FOUND' } });
  });

  it('a mutation on another tenant’s task leaks no existence', async () => {
    await expect(
      asUser(app, fx.memberId, (client) =>
        taskSvc.updateTask(client, fx.memberId, fx.otherTaskId, {
          title: 'Hijacked',
          expectedVersion: 1,
        }),
      ),
    ).rejects.toMatchObject({ extensions: { code: 'NOT_FOUND' } });
  });
});
