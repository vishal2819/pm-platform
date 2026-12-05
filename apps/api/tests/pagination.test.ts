import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { App } from '../src/server.js';
import { closePool } from '../src/lib/pool.js';
import { createFixture, createUsers, resetDatabase, testDatabases } from './helpers/db.js';
import { createProject, createTask } from './helpers/fixtures.js';
import { postGraphQL, signToken, startApp, stopApp } from './helpers/http.js';

/**
 * Board pagination through the real GraphQL keyset path, using positions that sort differently
 * under C (byte) and en_US (locale-aware) collation: '0' < '1' < 'A' < 'a' in C.
 */

const { ownerUrl } = testDatabases();
const owner = new Pool({ connectionString: ownerUrl, max: 2 });

let app: App;
let baseUrl: string;
let token: string;
let orgId: string;
let userId: string;
let projectId: string;
let statusId: string;
let inserted: Array<{ id: string; position: string }>;

beforeAll(async () => {
  ({ app, baseUrl } = await startApp());
});

afterAll(async () => {
  await stopApp(app);
  await owner.end();
  await closePool();
});

beforeEach(async () => {
  await resetDatabase(ownerUrl);
  const [createdUserId] = await createUsers(ownerUrl, ['owner@pagination.test']);
  userId = createdUserId!;
  const { orgIds } = await createFixture(
    ownerUrl,
    ['Org Page'],
    [[{ userId: userId, role: 'owner' }]],
  );
  const createdOrgId = orgIds[0]!;
  orgId = createdOrgId;
  const project = await createProject(owner, orgId, userId, 'PAGE');
  projectId = project.projectId;
  statusId = project.statuses.unstarted;

  inserted = [];
  for (const position of ['A', 'a', '1', '0']) {
    inserted.push({
      id: await createTask(owner, {
        orgId,
        projectId,
        statusId,
        title: `Position ${position}`,
        createdBy: userId,
        position,
        dueDate: null,
      }),
      position,
    });
  }
  token = await signToken(userId);
});

describe('keyset pagination across collation-sensitive ranks', () => {
  it("pages '0','1','A','a' in C byte order with no duplicates or skips", async () => {
    const collected: Array<{ id: string; position: string }> = [];
    let after: string | null = null;
    let pages = 0;

    for (; pages < 10; pages += 1) {
      const afterArg = after === null ? '' : `, after: "${after}"`;
      const { body } = await postGraphQL(
        baseUrl,
        `{ tasks(projectId: "${projectId}", filter: { statusIds: ["${statusId}"] }, first: 1${afterArg}) {
             edges { cursor node { id position } }
             pageInfo { hasNextPage endCursor }
           } }`,
        { token },
      );
      expect(body.errors).toBeUndefined();
      const connection = body.data?.tasks as {
        edges: Array<{ cursor: string; node: { id: string; position: string } }>;
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };

      for (const edge of connection.edges) {
        collected.push({ id: edge.node.id, position: edge.node.position });
      }
      if (!connection.pageInfo.hasNextPage) {
        expect(connection.pageInfo.endCursor).toBe(
          connection.edges[connection.edges.length - 1]?.cursor,
        );
        break;
      }
      after = connection.pageInfo.endCursor;
    }

    expect(pages).toBeLessThan(10);
    expect(collected.map((row) => row.position)).toEqual(['0', '1', 'A', 'a']);
    expect(collected.map((row) => row.id)).toEqual(
      ['0', '1', 'A', 'a'].map((position) => inserted.find((row) => row.position === position)!.id),
    );
    expect(new Set(collected.map((row) => row.id)).size).toBe(collected.length);
  });

  it('supports a two-row page without skipping the boundary row', async () => {
    const first = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectId}", filter: { statusIds: ["${statusId}"] }, first: 2) {
           edges { node { id position } }
           pageInfo { hasNextPage endCursor }
         } }`,
      { token },
    );
    const pageOne = first.body.data?.tasks as {
      edges: Array<{ node: { position: string } }>;
      pageInfo: { hasNextPage: boolean; endCursor: string };
    };
    expect(pageOne.edges.map((edge) => edge.node.position)).toEqual(['0', '1']);
    expect(pageOne.pageInfo.hasNextPage).toBe(true);

    const second = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectId}", filter: { statusIds: ["${statusId}"] }, first: 2, after: "${pageOne.pageInfo.endCursor}") {
           edges { node { id position } }
           pageInfo { hasNextPage }
         } }`,
      { token },
    );
    const pageTwo = second.body.data?.tasks as {
      edges: Array<{ node: { position: string } }>;
      pageInfo: { hasNextPage: boolean };
    };
    expect(pageTwo.edges.map((edge) => edge.node.position)).toEqual(['A', 'a']);
    expect(pageTwo.pageInfo.hasNextPage).toBe(false);
  });
});

describe('created_at keyset pagination', () => {
  it('follows endCursor across rows that differ only in microseconds, exactly once', async () => {
    const cursorProject = await createProject(owner, orgId, userId, 'CURSOR');
    const createdAts = [
      '2026-01-01 00:00:00.123456+00',
      '2026-01-01 00:00:00.123457+00',
      '2026-01-01 00:00:00.123458+00',
      '2026-01-01 00:00:00.124001+00',
    ];
    const expectedIds: string[] = [];
    for (const [index, createdAt] of createdAts.entries()) {
      expectedIds.push(
        await createTask(owner, {
          orgId,
          projectId: cursorProject.projectId,
          statusId: cursorProject.statuses.unstarted,
          title: `Cursor ${index}`,
          createdBy: userId,
          position: `00000${index}`,
          createdAt,
        }),
      );
    }

    const collected: string[] = [];
    let after: string | null = null;
    let pages = 0;

    for (; pages < 10; pages += 1) {
      const afterArg = after === null ? '' : `, after: "${after}"`;
      const { body } = await postGraphQL(
        baseUrl,
        `{ tasks(projectId: "${cursorProject.projectId}", first: 2${afterArg}) {
             edges { cursor node { id } }
             pageInfo { hasNextPage endCursor }
           } }`,
        { token },
      );
      expect(body.errors).toBeUndefined();
      const connection = body.data?.tasks as {
        edges: Array<{ cursor: string; node: { id: string } }>;
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
      if (pages === 0) {
        expect(connection.pageInfo.hasNextPage).toBe(true);
        expect(connection.pageInfo.endCursor).not.toBeNull();
      }
      for (const edge of connection.edges) collected.push(edge.node.id);
      if (!connection.pageInfo.hasNextPage) break;
      after = connection.pageInfo.endCursor;
    }

    expect(pages).toBeLessThan(10);
    expect(collected).toEqual(expectedIds);
    expect(new Set(collected).size).toBe(expectedIds.length);
  });
});

interface ConnectionPage<T> {
  edges: Array<{ cursor: string; node: T }>;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/**
 * Walks one connection page by page, asserting each request succeeds (so a cursor minted on
 * page N is demonstrably accepted on page N+1) and terminating on `hasNextPage: false`.
 */
async function traverse<T>(
  query: (after: string | null) => string,
  readConnection: (data: Record<string, unknown>) => ConnectionPage<T>,
): Promise<T[]> {
  const collected: T[] = [];
  let after: string | null = null;

  for (let page = 0; page < 10; page += 1) {
    const { body } = await postGraphQL(baseUrl, query(after), { token });
    expect(body.errors).toBeUndefined();
    const connection = readConnection(body.data as Record<string, unknown>);
    for (const edge of connection.edges) collected.push(edge.node);
    if (page === 0) expect(connection.pageInfo.hasNextPage).toBe(true);
    if (!connection.pageInfo.hasNextPage) {
      expect(connection.pageInfo.endCursor).toBe(
        connection.edges[connection.edges.length - 1]?.cursor ?? null,
      );
      return collected;
    }
    expect(connection.pageInfo.endCursor).not.toBeNull();
    after = connection.pageInfo.endCursor;
  }

  throw new Error('pagination did not terminate within 10 pages');
}

function afterArg(after: string | null): string {
  return after === null ? '' : `, after: "${after}"`;
}

describe('due_date keyset pagination', () => {
  it('follows endCursor through overdue tasks in due-date order, including a date tie', async () => {
    const dueProject = await createProject(owner, orgId, userId, 'DUE');
    // Derive dates from the same organization clock the overdue filter uses, so the fixture
    // stays "overdue" on any calendar day.
    const dateRow = await owner.query<{ earliest: string; tied: string; latest: string }>(
      `SELECT (app.org_today($1) - 5)::text AS earliest,
              (app.org_today($1) - 4)::text AS tied,
              (app.org_today($1) - 3)::text AS latest`,
      [orgId],
    );
    const dates = dateRow.rows[0]!;

    const created: Array<{ id: string; dueDate: string }> = [];
    let position = 0;
    const seed = async (dueDate: string): Promise<void> => {
      position += 1;
      created.push({
        id: await createTask(owner, {
          orgId,
          projectId: dueProject.projectId,
          statusId: dueProject.statuses.unstarted,
          title: `Due ${position}`,
          createdBy: userId,
          position: `00000${position}`,
          dueDate,
        }),
        dueDate,
      });
    };
    // Shuffled insert order; two tasks share the middle due date (date-granular ties are common).
    await seed(dates.tied);
    await seed(dates.latest);
    await seed(dates.earliest);
    await seed(dates.tied);

    const tieIds = created
      .filter((task) => task.dueDate === dates.tied)
      .map((task) => task.id)
      .sort();
    expect(tieIds).toHaveLength(2);
    const expected = [
      created.find((task) => task.dueDate === dates.earliest)!.id,
      ...tieIds,
      created.find((task) => task.dueDate === dates.latest)!.id,
    ];

    const nodes = await traverse<{ id: string }>(
      (after) =>
        `{ tasks(projectId: "${dueProject.projectId}", filter: { overdue: true }, first: 2${afterArg(after)}) {
             edges { cursor node { id } }
             pageInfo { hasNextPage endCursor }
           } }`,
      (data) => data.tasks as ConnectionPage<{ id: string }>,
    );

    expect(nodes.map((node) => node.id)).toEqual(expected);
    expect(new Set(nodes.map((node) => node.id)).size).toBe(created.length);
  });
});

describe('task cursor sort-mode tagging', () => {
  it('rejects a position cursor replayed without the status filter as INVALID_INPUT', async () => {
    const first = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectId}", filter: { statusIds: ["${statusId}"] }, first: 1) {
           edges { cursor }
           pageInfo { endCursor }
         } }`,
      { token },
    );
    expect(first.body.errors).toBeUndefined();
    const cursor = (first.body.data?.tasks as ConnectionPage<{ id: string }>).pageInfo.endCursor;
    expect(cursor).not.toBeNull();

    const replay = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectId}", after: "${cursor}") { edges { node { id } } } }`,
      { token },
    );
    expect(replay.body.errors?.[0]?.extensions?.code).toBe('INVALID_INPUT');
  });

  it('rejects a created_at cursor replayed under the overdue (due_date) sort as INVALID_INPUT', async () => {
    const first = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectId}", first: 1) {
           edges { cursor }
           pageInfo { endCursor }
         } }`,
      { token },
    );
    expect(first.body.errors).toBeUndefined();
    const cursor = (first.body.data?.tasks as ConnectionPage<{ id: string }>).pageInfo.endCursor;
    expect(cursor).not.toBeNull();

    const replay = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectId}", filter: { overdue: true }, after: "${cursor}") {
           edges { node { id } }
         } }`,
      { token },
    );
    expect(replay.body.errors?.[0]?.extensions?.code).toBe('INVALID_INPUT');
  });
});

describe('comment keyset pagination', () => {
  it('follows endCursor across microsecond-tied created_at values, exactly once', async () => {
    const taskId = await createTask(owner, {
      orgId,
      projectId,
      statusId,
      title: 'Commented task',
      createdBy: userId,
      position: '000009',
    });
    // c1 and c2 share the same microsecond timestamp, so only the id tiebreak separates them.
    const comments = [
      { id: '018f0000-0000-7000-8000-0000000000c1', createdAt: '2026-01-01 00:00:00.100001+00' },
      { id: '018f0000-0000-7000-8000-0000000000c2', createdAt: '2026-01-01 00:00:00.100001+00' },
      { id: '018f0000-0000-7000-8000-0000000000c3', createdAt: '2026-01-01 00:00:00.100000+00' },
    ];
    for (const comment of comments) {
      await owner.query(
        `INSERT INTO comments (id, organization_id, task_id, author_id, body, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
        [comment.id, orgId, taskId, userId, `Body ${comment.id.slice(-2)}`, comment.createdAt],
      );
    }

    const nodes = await traverse<{ id: string }>(
      (after) =>
        `{ task(id: "${taskId}") { comments(first: 2${afterArg(after)}) {
             edges { cursor node { id } }
             pageInfo { hasNextPage endCursor }
           } } }`,
      (data) => (data.task as { comments: ConnectionPage<{ id: string }> }).comments,
    );

    expect(nodes.map((node) => node.id)).toEqual([
      comments[1]!.id,
      comments[0]!.id,
      comments[2]!.id,
    ]);
    expect(new Set(nodes.map((node) => node.id)).size).toBe(comments.length);
  });
});

describe('activity keyset pagination', () => {
  it('follows endCursor through activity entries in descending order, exactly once', async () => {
    const taskId = await createTask(owner, {
      orgId,
      projectId,
      statusId,
      title: 'Active task',
      createdBy: userId,
      position: '000010',
    });
    const activities = [
      { id: '018f0000-0000-7000-8000-0000000000a1', createdAt: '2026-01-01 00:00:00.200001+00' },
      { id: '018f0000-0000-7000-8000-0000000000a2', createdAt: '2026-01-01 00:00:00.200002+00' },
      { id: '018f0000-0000-7000-8000-0000000000a3', createdAt: '2026-01-01 00:00:00.200003+00' },
    ];
    for (const entry of activities) {
      await owner.query(
        `INSERT INTO activity_log (id, organization_id, task_id, actor_id, action, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
        [entry.id, orgId, taskId, userId, 'task.updated', entry.createdAt],
      );
    }

    const nodes = await traverse<{ id: string }>(
      (after) =>
        `{ task(id: "${taskId}") { activity(first: 2${afterArg(after)}) {
             edges { cursor node { id } }
             pageInfo { hasNextPage endCursor }
           } } }`,
      (data) => (data.task as { activity: ConnectionPage<{ id: string }> }).activity,
    );

    expect(nodes.map((node) => node.id)).toEqual([
      activities[2]!.id,
      activities[1]!.id,
      activities[0]!.id,
    ]);
    expect(new Set(nodes.map((node) => node.id)).size).toBe(activities.length);
  });
});

describe('project keyset pagination', () => {
  it('follows endCursor through projects in ascending order, exactly once', async () => {
    // Relative to the DB clock so the setup project, created "now", always sorts last.
    const seeded = [
      { id: '018f0000-0000-7000-8000-0000000000d1', key: 'DAA', age: '3 days' },
      { id: '018f0000-0000-7000-8000-0000000000d2', key: 'DAB', age: '2 days' },
      { id: '018f0000-0000-7000-8000-0000000000d3', key: 'DAC', age: '1 day' },
    ];
    for (const project of seeded) {
      await owner.query(
        `INSERT INTO projects (id, organization_id, name, key, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP - $6::interval)`,
        [project.id, orgId, `Project ${project.key}`, project.key, userId, project.age],
      );
    }

    const nodes = await traverse<{ id: string }>(
      (after) =>
        `{ organization(id: "${orgId}") { projects(first: 2${afterArg(after)}) {
             edges { cursor node { id } }
             pageInfo { hasNextPage endCursor }
           } } }`,
      (data) => (data.organization as { projects: ConnectionPage<{ id: string }> }).projects,
    );

    // The PAGE project from the setup fixture was created "now", after the seeded rows.
    expect(nodes.map((node) => node.id)).toEqual([
      ...seeded.map((project) => project.id),
      projectId,
    ]);
    expect(new Set(nodes.map((node) => node.id)).size).toBe(seeded.length + 1);
  });
});

describe('membership keyset pagination', () => {
  it('follows endCursor through members in ascending order, exactly once', async () => {
    const extraMembers = await createUsers(ownerUrl, [
      'member1@pagination.test',
      'member2@pagination.test',
      'member3@pagination.test',
    ]);
    // Relative to the DB clock so the owner membership, created "now", always sorts last.
    const ages = ['3 days', '2 days', '1 day'];
    for (const [index, memberId] of extraMembers.entries()) {
      await owner.query(
        `INSERT INTO memberships (organization_id, user_id, role, created_at)
         VALUES ($1, $2, 'member', CURRENT_TIMESTAMP - $3::interval)`,
        [orgId, memberId, ages[index]],
      );
    }

    const nodes = await traverse<{ user: { id: string } }>(
      (after) =>
        `{ organization(id: "${orgId}") { members(first: 2${afterArg(after)}) {
             edges { cursor node { user { id } } }
             pageInfo { hasNextPage endCursor }
           } } }`,
      (data) =>
        (data.organization as { members: ConnectionPage<{ user: { id: string } }> }).members,
    );

    // The owner membership from the fixture was created "now", after the seeded rows.
    expect(nodes.map((node) => node.user.id)).toEqual([...extraMembers, userId]);
    expect(new Set(nodes.map((node) => node.user.id)).size).toBe(extraMembers.length + 1);
  });
});
