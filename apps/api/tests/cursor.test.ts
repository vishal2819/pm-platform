import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { App } from '../src/server.js';
import { closePool } from '../src/lib/pool.js';
import { decodeCursor, decodeCursorStrict, encodeCursor } from '../src/lib/cursor.js';
import { createFixture, createUsers, resetDatabase, testDatabases } from './helpers/db.js';
import { createProject, createTask } from './helpers/fixtures.js';
import { errorCode, postGraphQL, signToken, startApp, stopApp } from './helpers/http.js';

const { ownerUrl } = testDatabases();
const owner = new Pool({ connectionString: ownerUrl, max: 2 });

function tamperSignature(cursor: string): string {
  const payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
    v: string;
    k: string;
    p: string;
    i: string;
    s: string;
  };
  payload.s = (payload.s.startsWith('A') ? 'B' : 'A') + payload.s.slice(1);
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function withVersion(cursor: string, version: string): string {
  const payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
    v: string;
  };
  payload.v = version;
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/** Rewrites `m` without re-signing, to prove the sort mode is HMAC-bound. */
function withMode(cursor: string, mode: string | undefined): string {
  const payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
    m?: string;
  };
  if (mode === undefined) delete payload.m;
  else payload.m = mode;
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function expectInvalidInput(fn: () => unknown): void {
  try {
    fn();
    expect.unreachable('expected INVALID_INPUT');
  } catch (error) {
    expect((error as { extensions?: { code?: string } }).extensions?.code).toBe('INVALID_INPUT');
  }
}

const ID = '018f0000-0000-7000-8000-0000000000aa';

describe('cursor codec', () => {
  it('round-trips kind, primary key and id', () => {
    const cursor = encodeCursor('task', '000001', ID);
    expect(decodeCursor(cursor)).toEqual({
      version: '2',
      kind: 'task',
      primaryKey: '000001',
      id: ID,
    });
  });

  it('rejects a flipped signature byte', () => {
    const tampered = tamperSignature(encodeCursor('task', '000001', ID));
    expect(decodeCursor(tampered)).toBeNull();
    expectInvalidInput(() => decodeCursorStrict(tampered, 'task'));
  });

  it('binds the sort mode to the signature', () => {
    const cursor = encodeCursor('task', '000001', ID, 'position');
    expect(decodeCursor(cursor)?.mode).toBe('position');
    // Stripping or flipping `m` without re-signing must fail verification.
    expect(decodeCursor(withMode(cursor, undefined))).toBeNull();
    expect(decodeCursor(withMode(cursor, 'due_date'))).toBeNull();
    expectInvalidInput(() => decodeCursorStrict(withMode(cursor, 'due_date'), 'task'));
  });

  it('rejects an unknown version', () => {
    const wrongVersion = withVersion(encodeCursor('task', '000001', ID), '3');
    expect(decodeCursor(wrongVersion)).toBeNull();
    expectInvalidInput(() => decodeCursorStrict(wrongVersion, 'task'));
  });

  it('rejects a version-1 cursor left over from the pre-sort-mode build', () => {
    const legacy = withVersion(encodeCursor('task', '000001', ID, 'position'), '1');
    expect(decodeCursor(legacy)).toBeNull();
    expectInvalidInput(() => decodeCursorStrict(legacy, 'task'));
  });

  it('rejects a cursor used for the wrong connection kind', () => {
    const commentCursor = encodeCursor('comment', '2026-01-01T00:00:00.000Z', ID);
    expectInvalidInput(() => decodeCursorStrict(commentCursor, 'task'));
  });

  it('treats an omitted cursor as the first page, not an error', () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursorStrict(undefined, 'task')).toBeNull();
  });

  it('returns null for malformed input instead of throwing', () => {
    expect(decodeCursor('not-a-cursor')).toBeNull();
    expect(decodeCursor(Buffer.from('{"v":1}').toString('base64url'))).toBeNull();
  });
});

let app: App;
let baseUrl: string;
let tokenA: string;
let tokenB: string;
let projectB: string;
let statusB: string;
let taskA: string;
let orgBTaskIds: string[];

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
  const [userA, userB] = await createUsers(ownerUrl, ['a@cursor.test', 'b@cursor.test']);
  const { orgIds } = await createFixture(
    ownerUrl,
    ['Org A', 'Org B'],
    [[{ userId: userA!, role: 'owner' }], [{ userId: userB!, role: 'owner' }]],
  );
  const orgA = orgIds[0]!;
  const orgB = orgIds[1]!;
  const projectASeed = await createProject(owner, orgA, userA!, 'CRA');
  const projectBSeed = await createProject(owner, orgB, userB!, 'CRB');
  projectB = projectBSeed.projectId;
  statusB = projectBSeed.statuses.unstarted;

  taskA = await createTask(owner, {
    orgId: orgA,
    projectId: projectASeed.projectId,
    statusId: projectASeed.statuses.unstarted,
    title: 'Org A task',
    createdBy: userA!,
    position: '000001',
  });

  orgBTaskIds = [];
  for (const [index, position] of ['000002', '000003', '000004'].entries()) {
    orgBTaskIds.push(
      await createTask(owner, {
        orgId: orgB,
        projectId: projectB,
        statusId: statusB,
        title: `Org B task ${index}`,
        createdBy: userB!,
        position,
      }),
    );
  }

  tokenA = await signToken(userA!);
  tokenB = await signToken(userB!);
});

describe('cursor replay across tenants', () => {
  it('an Org A cursor cannot be replayed against an Org B project by an Org A user', async () => {
    const first = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectB}", filter: { statusIds: ["${statusB}"] }, first: 1) {
           edges { cursor node { id } }
         } }`,
      { token: tokenA },
    );
    // The project itself is invisible to Org A, so the resolver must reject before cursors matter.
    expect(errorCode(first.body)).toBe('NOT_FOUND');

    const ownCursor = encodeCursor('task', '000001', taskA, 'position');
    const replay = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectB}", filter: { statusIds: ["${statusB}"] }, after: "${ownCursor}") {
           edges { node { id } }
         } }`,
      { token: tokenA },
    );
    expect(errorCode(replay.body)).toBe('NOT_FOUND');
  });

  it('an Org A cursor used by an Org B user returns only Org B rows', async () => {
    const cursorA = encodeCursor('task', '000001', taskA, 'position');
    const { body } = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectB}", filter: { statusIds: ["${statusB}"] }, after: "${cursorA}") {
           edges { node { id title } }
         } }`,
      { token: tokenB },
    );
    expect(body.errors).toBeUndefined();
    const ids = (body.data?.tasks as { edges: Array<{ node: { id: string } }> }).edges.map(
      (edge) => edge.node.id,
    );
    expect(new Set(ids)).toEqual(new Set(orgBTaskIds));
    expect(ids).not.toContain(taskA);
  });

  it('a tampered cursor is rejected by the real HTTP pipeline with INVALID_INPUT', async () => {
    const cursor = encodeCursor('task', '000001', taskA, 'created_at');
    const { body } = await postGraphQL(
      baseUrl,
      `{ tasks(projectId: "${projectB}", after: "${tamperSignature(cursor)}") { edges { node { id } } } }`,
      { token: tokenB },
    );
    expect(errorCode(body)).toBe('INVALID_INPUT');
  });
});
