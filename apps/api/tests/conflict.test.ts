import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { App } from '../src/server.js';
import { closePool } from '../src/lib/pool.js';
import { createFixture, createUsers, resetDatabase, testDatabases } from './helpers/db.js';
import { createProject, createTask, type ProjectSeed } from './helpers/fixtures.js';
import { errorCode, postGraphQL, signToken, startApp, stopApp } from './helpers/http.js';

const { ownerUrl } = testDatabases();
const owner = new Pool({ connectionString: ownerUrl, max: 2 });

let app: App;
let baseUrl: string;
let token: string;
let orgId: string;
let ownerId: string;
let projectId: string;
let statuses: ProjectSeed['statuses'];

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
  const [createdOwner, member] = await createUsers(ownerUrl, [
    'owner@conflict.test',
    'member@conflict.test',
  ]);
  ownerId = createdOwner!;
  const fixture = await createFixture(
    ownerUrl,
    ['Org Conflict'],
    [
      [
        { userId: ownerId, role: 'owner' },
        { userId: member!, role: 'member' },
      ],
    ],
  );
  orgId = fixture.orgIds[0]!;
  const project = await createProject(owner, orgId, ownerId, 'CONF');
  projectId = project.projectId;
  statuses = project.statuses;
  token = await signToken(ownerId);
});

async function newTask(statusId = statuses.unstarted, position = '000001'): Promise<string> {
  return createTask(owner, {
    orgId,
    projectId,
    statusId,
    title: 'Conflict task',
    createdBy: ownerId,
    position,
  });
}

describe('optimistic concurrency', () => {
  it('updateTask with a stale expectedVersion is CONFLICT', async () => {
    const taskId = await newTask();

    const first = await postGraphQL(
      baseUrl,
      `mutation { updateTask(taskId: "${taskId}", input: { title: "First edit", expectedVersion: 1 }) { id version } }`,
      { token },
    );
    expect(first.body.errors).toBeUndefined();
    expect((first.body.data?.updateTask as { version: number }).version).toBe(2);

    const stale = await postGraphQL(
      baseUrl,
      `mutation { updateTask(taskId: "${taskId}", input: { title: "Stale edit", expectedVersion: 1 }) { id version } }`,
      { token },
    );
    expect(errorCode(stale.body)).toBe('CONFLICT');
  });

  it('moveTask with a stale expectedVersion is CONFLICT', async () => {
    const taskId = await newTask();
    const first = await postGraphQL(
      baseUrl,
      `mutation { moveTask(taskId: "${taskId}", input: { statusId: "${statuses.started}", expectedVersion: 1 }) { id version } }`,
      { token },
    );
    expect(first.body.errors).toBeUndefined();
    expect((first.body.data?.moveTask as { version: number }).version).toBe(2);

    const stale = await postGraphQL(
      baseUrl,
      `mutation { moveTask(taskId: "${taskId}", input: { statusId: "${statuses.completed}", expectedVersion: 1 }) { id version } }`,
      { token },
    );
    expect(errorCode(stale.body)).toBe('CONFLICT');
  });

  it('two concurrent moves at the same version produce exactly one winner', async () => {
    const taskId = await newTask();
    const move = (statusId: string) =>
      postGraphQL(
        baseUrl,
        `mutation { moveTask(taskId: "${taskId}", input: { statusId: "${statusId}", expectedVersion: 1 }) { id status { id } } }`,
        { token },
      );

    const [a, b] = await Promise.all([move(statuses.started), move(statuses.completed)]);
    const results = [a, b];
    expect(results.filter((result) => result.body.errors === undefined)).toHaveLength(1);
    expect(results.map((result) => errorCode(result.body)).filter((code) => code)).toEqual([
      'CONFLICT',
    ]);
  });
});

describe('destructive-operation guards', () => {
  it('deleteStatus with tasks and no reassignment is CONFLICT', async () => {
    await newTask(statuses.backlog, '000001');
    const { body } = await postGraphQL(
      baseUrl,
      `mutation { deleteStatus(statusId: "${statuses.backlog}") }`,
      { token },
    );
    expect(errorCode(body)).toBe('CONFLICT');
  });

  it('removing the last owner is CONFLICT', async () => {
    const { body } = await postGraphQL(
      baseUrl,
      `mutation { removeMember(organizationId: "${orgId}", userId: "${ownerId}") }`,
      { token },
    );
    expect(errorCode(body)).toBe('CONFLICT');
  });
});
