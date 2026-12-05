import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { App } from '../src/server.js';
import { closePool } from '../src/lib/pool.js';
import { createFixture, createUsers, resetDatabase, testDatabases } from './helpers/db.js';
import { createProject, createTask } from './helpers/fixtures.js';
import { errorCode, postGraphQL, signToken, startApp, stopApp } from './helpers/http.js';

/**
 * Cross-tenant negatives over the real HTTP pipeline.
 *
 * Nullable SDL fields (`task`, `project`, `organization`) resolve to `null` rather than an
 * error; non-null connections and every mutation throw `NOT_FOUND`. Both outcomes leak no
 * existence information, which is the property asserted here.
 */

const { ownerUrl } = testDatabases();
const owner = new Pool({ connectionString: ownerUrl, max: 2 });

let app: App;
let baseUrl: string;
let tokenA: string;
let orgB: string;
let projectB: string;
let statusB: string;
let taskB: string;
let taskA: string;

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
  const [userA, userB] = await createUsers(ownerUrl, ['a@cross.test', 'b@cross.test']);
  const { orgIds } = await createFixture(
    ownerUrl,
    ['Org A', 'Org B'],
    [[{ userId: userA!, role: 'owner' }], [{ userId: userB!, role: 'owner' }]],
  );
  const orgA = orgIds[0]!;
  orgB = orgIds[1]!;

  const projectASeed = await createProject(owner, orgA, userA!, 'PA');
  const projectBSeed = await createProject(owner, orgB, userB!, 'PB');
  projectB = projectBSeed.projectId;
  statusB = projectBSeed.statuses.unstarted;

  taskA = await createTask(owner, {
    orgId: orgA,
    projectId: projectASeed.projectId,
    statusId: projectASeed.statuses.unstarted,
    title: 'Org A task',
    createdBy: userA!,
  });
  taskB = await createTask(owner, {
    orgId: orgB,
    projectId: projectB,
    statusId: statusB,
    title: 'Org B secret',
    createdBy: userB!,
  });

  tokenA = await signToken(userA!);
});

describe('nullable queries expose no cross-tenant rows', () => {
  it('task(id: OrgB) returns null', async () => {
    const { body } = await postGraphQL(baseUrl, `{ task(id: "${taskB}") { id title } }`, {
      token: tokenA,
    });
    expect(body.data?.task).toBeNull();
    expect(body.errors).toBeUndefined();
  });

  it('project(id: OrgB) returns null', async () => {
    const { body } = await postGraphQL(baseUrl, `{ project(id: "${projectB}") { id name } }`, {
      token: tokenA,
    });
    expect(body.data?.project).toBeNull();
    expect(body.errors).toBeUndefined();
  });

  it('organization(id: OrgB) returns null', async () => {
    const { body } = await postGraphQL(baseUrl, `{ organization(id: "${orgB}") { id name } }`, {
      token: tokenA,
    });
    expect(body.data?.organization).toBeNull();
    expect(body.errors).toBeUndefined();
  });
});

describe('non-null queries and mutations return NOT_FOUND', () => {
  it('tasks(projectId: OrgB) is NOT_FOUND, not an empty success', async () => {
    const { body } = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectB}") { edges { node { id } } } }`,
      { token: tokenA },
    );
    expect(errorCode(body)).toBe('NOT_FOUND');
    expect(body.data).toBeNull();
  });

  it('tasks(filter: OrgB status) returns an empty connection without leaking rows', async () => {
    const { body } = await postGraphQL(
      baseUrl,
      `{ tasks(filter: { statusIds: ["${statusB}"] }, first: 10) {
           edges { node { id title } }
           pageInfo { hasNextPage }
         } }`,
      { token: tokenA },
    );
    const connection = body.data?.tasks as
      { edges: Array<{ node: { id: string } }>; pageInfo: { hasNextPage: boolean } } | undefined;
    expect(body.errors).toBeUndefined();
    expect(connection?.edges).toEqual([]);
    expect(connection?.pageInfo.hasNextPage).toBe(false);
  });

  it('taskSummary(projectId: OrgB) is NOT_FOUND', async () => {
    const { body } = await postGraphQL(
      baseUrl,
      `{ taskSummary(projectId: "${projectB}") { total } }`,
      { token: tokenA },
    );
    expect(errorCode(body)).toBe('NOT_FOUND');
  });

  it('moveTask(taskId: OrgB) is NOT_FOUND', async () => {
    const { body } = await postGraphQL(
      baseUrl,
      `mutation { moveTask(taskId: "${taskB}", input: { statusId: "${statusB}", expectedVersion: 1 }) { id } }`,
      { token: tokenA },
    );
    expect(errorCode(body)).toBe('NOT_FOUND');
  });

  it('updateTask(taskId: OrgB) is NOT_FOUND', async () => {
    const { body } = await postGraphQL(
      baseUrl,
      `mutation { updateTask(taskId: "${taskB}", input: { title: "Hijacked", expectedVersion: 1 }) { id } }`,
      { token: tokenA },
    );
    expect(errorCode(body)).toBe('NOT_FOUND');
  });

  it('deleteTask(taskId: OrgB) is NOT_FOUND', async () => {
    const { body } = await postGraphQL(baseUrl, `mutation { deleteTask(taskId: "${taskB}") }`, {
      token: tokenA,
    });
    expect(errorCode(body)).toBe('NOT_FOUND');
  });

  it('addComment(taskId: OrgB) is NOT_FOUND', async () => {
    const { body } = await postGraphQL(
      baseUrl,
      `mutation { addComment(input: { taskId: "${taskB}", body: "intruder" }) { id } }`,
      { token: tokenA },
    );
    expect(errorCode(body)).toBe('NOT_FOUND');
  });
});

describe('nested access stops at the cross-tenant boundary', () => {
  it('task -> project -> organization cannot be traversed', async () => {
    const { body } = await postGraphQL(
      baseUrl,
      `{ task(id: "${taskB}") { id project { id organization { id name } } } }`,
      { token: tokenA },
    );
    expect(body.data?.task).toBeNull();
    expect(body.errors).toBeUndefined();
  });

  it('organization -> projects cannot be traversed', async () => {
    const { body } = await postGraphQL(
      baseUrl,
      `{ organization(id: "${orgB}") { id name projects { nodes { id } } } }`,
      { token: tokenA },
    );
    expect(body.data?.organization).toBeNull();
    expect(body.errors).toBeUndefined();
  });

  it('own task is still readable (control)', async () => {
    const { body } = await postGraphQL(baseUrl, `{ task(id: "${taskA}") { id title } }`, {
      token: tokenA,
    });
    const task = body.data?.task as { id: string; title: string } | undefined;
    expect(task?.id).toBe(taskA);
    expect(task?.title).toBe('Org A task');
  });
});
