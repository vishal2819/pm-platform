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
  const [userId] = await createUsers(ownerUrl, ['owner@pagination.test']);
  const { orgIds } = await createFixture(
    ownerUrl,
    ['Org Page'],
    [[{ userId: userId!, role: 'owner' }]],
  );
  const orgId = orgIds[0]!;
  const project = await createProject(owner, orgId, userId!, 'PAGE');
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
        createdBy: userId!,
        position,
        dueDate: null,
      }),
      position,
    });
  }
  token = await signToken(userId!);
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
