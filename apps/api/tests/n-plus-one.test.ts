import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client, Pool } from 'pg';
import type { App } from '../src/server.js';
import { closePool } from '../src/lib/pool.js';
import { createFixture, createUsers, resetDatabase, testDatabases } from './helpers/db.js';
import { attachLabels, createLabel, createProject } from './helpers/fixtures.js';
import { postGraphQL, signToken, startApp, stopApp } from './helpers/http.js';

/**
 * N+1 proof for `tasks -> assignee/labels/status/project`.
 *
 * `pg` has no pool-level query event, so the smallest test-only hook is a temporary wrapper
 * on `Client.prototype.query` (the method every pooled client uses). Production code is
 * untouched; the wrapper is installed and restored in this file only.
 */

const { ownerUrl } = testDatabases();
const owner = new Pool({ connectionString: ownerUrl, max: 2 });

const originalQuery = Client.prototype.query;
let statements: string[] = [];

function recordQuery(sql: string): void {
  statements.push(sql.replace(/\s+/g, ' ').trim());
}

beforeAll(() => {
  Client.prototype.query = function countingQuery(this: Client, ...args: unknown[]) {
    const first = args[0];
    const sql =
      typeof first === 'string'
        ? first
        : typeof first === 'object' && first !== null && 'text' in first
          ? String((first as { text: unknown }).text)
          : '';
    if (sql) recordQuery(sql);
    return (originalQuery as unknown as (...a: unknown[]) => unknown).apply(this, args);
  } as unknown as Client['query'];
});

afterAll(async () => {
  Client.prototype.query = originalQuery;
  await stopApp(app);
  await owner.end();
  await closePool();
});

/** Request overhead and the pre-execution auth lookup do not grow with page size. */
function businessQueries(): string[] {
  return statements.filter((sql) => {
    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) return false;
    if (sql.includes('set_config')) return false;
    if (/^SELECT \* FROM users WHERE id = \$1$/i.test(sql)) return false;
    return true;
  });
}

function count(sql: RegExp): number {
  return businessQueries().filter((statement) => sql.test(statement)).length;
}

let app: App;
let baseUrl: string;
let token: string;
let projectId: string;
let taskIds: string[];

beforeAll(async () => {
  ({ app, baseUrl } = await startApp());
});

beforeEach(async () => {
  await resetDatabase(ownerUrl);
  const [ownerId, assigneeId] = await createUsers(ownerUrl, ['owner@n1.test', 'assignee@n1.test']);
  const { orgIds } = await createFixture(
    ownerUrl,
    ['Org N1'],
    [
      [
        { userId: ownerId!, role: 'owner' },
        { userId: assigneeId!, role: 'member' },
      ],
    ],
  );
  const orgId = orgIds[0]!;
  const project = await createProject(owner, orgId, ownerId!, 'NONE');
  projectId = project.projectId;

  const labelIds = await Promise.all([
    createLabel(owner, orgId, 'red'),
    createLabel(owner, orgId, 'green'),
    createLabel(owner, orgId, 'blue'),
  ]);

  const rows = await owner.query<{ id: string }>(
    `INSERT INTO tasks
       (organization_id, project_id, status_id, title, created_by, assignee_id, position)
     SELECT $1, $2, $3, 'Task ' || g, $4, $5, lpad(g::text, 6, '0')
     FROM generate_series(1, 100) AS g
     RETURNING id`,
    [orgId, project.projectId, project.statuses.unstarted, ownerId!, assigneeId!],
  );
  taskIds = rows.rows.map((row) => row.id);
  await attachLabels(owner, orgId, taskIds, labelIds);

  token = await signToken(ownerId!);
});

const NESTED_QUERY = (first: number) => `
  query {
    tasks(first: ${first}) {
      edges {
        node {
          id
          assignee { id }
          labels { id }
          status { id }
          project { id }
        }
      }
    }
  }
`;

const BATCH_QUERIES = {
  tasks: /FROM tasks t/,
  users: /FROM users WHERE id = ANY/,
  labels: /FROM task_labels tl/,
  statuses: /FROM project_statuses\b.*ANY/,
  projects: /FROM projects WHERE id = ANY/,
};

describe('DataLoader batching', () => {
  it('resolves 100 tasks and their relations in exactly five statements', async () => {
    statements = [];
    const { body } = await postGraphQL(baseUrl, NESTED_QUERY(100), { token });
    expect(body.errors).toBeUndefined();

    const edges = (body.data?.tasks as { edges: Array<{ node: { id: string } }> }).edges;
    expect(edges).toHaveLength(100);
    expect(new Set(edges.map((edge) => edge.node.id))).toEqual(new Set(taskIds));

    expect(businessQueries()).toHaveLength(5);
    for (const [relation, pattern] of Object.entries(BATCH_QUERIES)) {
      expect({ relation, count: count(pattern) }).toEqual({ relation, count: 1 });
    }
  });

  it('does not grow the query count with page size (10 vs 100)', async () => {
    statements = [];
    const small = await postGraphQL(baseUrl, NESTED_QUERY(10), { token });
    expect(small.body.errors).toBeUndefined();
    expect((small.body.data?.tasks as { edges: unknown[] }).edges).toHaveLength(10);
    const smallCount = businessQueries().length;

    statements = [];
    const large = await postGraphQL(baseUrl, NESTED_QUERY(100), { token });
    expect(large.body.errors).toBeUndefined();
    expect((large.body.data?.tasks as { edges: unknown[] }).edges).toHaveLength(100);
    const largeCount = businessQueries().length;

    expect(smallCount).toBe(5);
    expect(largeCount).toBe(smallCount);
  });

  it('keeps the project filter path bounded too (project + membership + five batches)', async () => {
    statements = [];
    const { body } = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectId}", first: 100) {
           edges { node { id assignee { id } labels { id } status { id } project { id } } }
         } }`,
      { token },
    );
    expect(body.errors).toBeUndefined();
    expect((body.data?.tasks as { edges: unknown[] }).edges).toHaveLength(100);

    // project lookup + membership authorization + list + four loader batches.
    expect(businessQueries()).toHaveLength(7);
    expect(count(/FROM tasks t/)).toBe(1);
    expect(count(/FROM memberships/)).toBe(1);
    expect(count(/FROM project_statuses\b.*ANY/)).toBe(1);
    expect(count(/FROM projects WHERE id = ANY/)).toBe(1);
    expect(count(/FROM task_labels tl/)).toBe(1);
    expect(count(/FROM users WHERE id = ANY/)).toBe(1);
  });
});
