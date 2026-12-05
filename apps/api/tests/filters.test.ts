import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { App } from '../src/server.js';
import { closePool } from '../src/lib/pool.js';
import { createFixture, createUsers, resetDatabase, testDatabases } from './helpers/db.js';
import { createProject, createTask } from './helpers/fixtures.js';
import {
  errorCode,
  postGraphQL,
  signToken,
  startApp,
  stopApp,
  type GraphQLBody,
} from './helpers/http.js';

const { ownerUrl } = testDatabases();
const owner = new Pool({ connectionString: ownerUrl, max: 2 });

let app: App;
let baseUrl: string;
let token: string;
let projectId: string;
let userId: string;

const SEARCH_QUERY = `
  query Search($projectId: ID!, $filter: TaskFilter) {
    tasks(projectId: $projectId, filter: $filter, first: 50) {
      edges { node { id title } }
    }
  }
`;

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
  const [created] = await createUsers(ownerUrl, ['owner@filters.test']);
  userId = created!;
  const { orgIds } = await createFixture(
    ownerUrl,
    ['Org Filter'],
    [[{ userId: userId!, role: 'owner' }]],
  );
  const orgId = orgIds[0]!;
  const project = await createProject(owner, orgId, userId!, 'FILT');
  projectId = project.projectId;

  const titles = [
    '100% done',
    '100x done',
    'under_score task',
    'underXscore task',
    'back\\slash task',
    'backXslash task',
  ];
  for (const [index, title] of titles.entries()) {
    await createTask(owner, {
      orgId,
      projectId,
      statusId: project.statuses.unstarted,
      title,
      createdBy: userId!,
      position: String(index + 1).padStart(6, '0'),
    });
  }
  token = await signToken(userId!);
});

async function search(search: string): Promise<GraphQLBody> {
  const { body } = await postGraphQL(baseUrl, SEARCH_QUERY, {
    token,
    variables: { projectId, filter: { search } },
  });
  return body;
}

interface TaskTitles {
  edges: Array<{ node: { title: string } }>;
}

function titles(body: GraphQLBody): string[] {
  const tasks = body.data?.tasks as TaskTitles | undefined;
  return tasks?.edges.map((edge) => edge.node.title) ?? [];
}

describe('search validation', () => {
  it('rejects a search shorter than 2 characters', async () => {
    expect(errorCode(await search('a'))).toBe('INVALID_INPUT');
  });

  it('rejects a search longer than 100 characters', async () => {
    expect(errorCode(await search('a'.repeat(101)))).toBe('INVALID_INPUT');
  });

  it('accepts the 2..100 character boundary', async () => {
    const shortest = await search('un');
    expect(shortest.errors).toBeUndefined();
    expect(titles(shortest)).toContain('under_score task');

    const longest = await search('a'.repeat(100));
    expect(longest.errors).toBeUndefined();
  });
});

describe('LIKE metacharacters are escaped', () => {
  it("'0%' matches a literal percent, not any character", async () => {
    const body = await search('0%');
    expect(body.errors).toBeUndefined();
    expect(titles(body)).toEqual(['100% done']);
  });

  it("'r_s' matches a literal underscore", async () => {
    const body = await search('r_s');
    expect(body.errors).toBeUndefined();
    expect(titles(body)).toEqual(['under_score task']);
  });

  it("'k\\s' matches a literal backslash", async () => {
    const body = await search('k\\s');
    expect(body.errors).toBeUndefined();
    expect(titles(body)).toEqual(['back\\slash task']);
  });
});

describe('filter combination and id validation', () => {
  it('rejects unassignedOnly combined with non-empty assigneeIds', async () => {
    const { body } = await postGraphQL(baseUrl, SEARCH_QUERY, {
      token,
      variables: {
        projectId,
        filter: { unassignedOnly: true, assigneeIds: [userId] },
      },
    });
    expect(errorCode(body)).toBe('INVALID_INPUT');
  });

  it.each([
    { field: 'assigneeIds', value: ['not-a-uuid'] },
    { field: 'statusIds', value: ['not-a-uuid'] },
    { field: 'labelIds', value: ['not-a-uuid'] },
  ])('rejects an invalid UUID in $field', async ({ field, value }) => {
    const { body } = await postGraphQL(baseUrl, SEARCH_QUERY, {
      token,
      variables: { projectId, filter: { [field]: value } },
    });
    expect(errorCode(body)).toBe('INVALID_INPUT');
  });
});
