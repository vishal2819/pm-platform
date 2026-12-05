import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { schema, validateQueryLimits } from './schema.js';

// Execute through Yoga so schema and executor share a module instance. A stub pg client
// keeps these tests DB-free while still exercising resolver -> service -> repository
// mapping and the error contract. maskedErrors is off so resolver error codes are visible;
// production masking is configured in server.ts.
const userId = '018f0000-0000-7000-8000-000000000001';
const userRow = {
  id: userId,
  email: 'ada@example.com',
  display_name: 'Ada Lovelace',
  timezone: 'Europe/London',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

function makeYoga(rows: unknown[] = []) {
  // why: only query() is exercised by these paths; a full PoolClient is unnecessary.
  const client = {
    query: async () => ({ rows, rowCount: rows.length }),
  } as unknown as PoolClient;

  return createYoga({
    schema,
    graphiql: false,
    maskedErrors: false,
    context: () => ({ auth: { userId }, db: { client }, req: {} }),
  });
}

async function execute(yoga: ReturnType<typeof makeYoga>, query: string) {
  const response = await yoga.fetch('http://localhost/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    data?: Record<string, unknown> | null;
    errors?: Array<{ message: string; extensions?: { code?: string } }>;
  };
}

/** Reads a field-name list from the schema the Yoga executor actually validates against. */
async function fieldNames(typeName: 'Query' | 'Mutation'): Promise<string[]> {
  const body = await execute(makeYoga(), `{ __type(name: "${typeName}") { fields { name } } }`);
  const type = body.data?.__type as { fields: Array<{ name: string }> } | undefined;
  return type?.fields.map((f) => f.name) ?? [];
}

describe('production schema', () => {
  it('exposes the full query and mutation surface (no bootstrap health field)', async () => {
    expect(await fieldNames('Query')).toEqual(
      expect.arrayContaining([
        'me',
        'organizations',
        'organization',
        'project',
        'task',
        'tasks',
        'taskSummary',
      ]),
    );
    expect(await fieldNames('Query')).not.toContain('health');
    expect(await fieldNames('Mutation')).toEqual(
      expect.arrayContaining([
        'createOrganization',
        'inviteMember',
        'revokeInvitation',
        'acceptInvitation',
        'updateMemberRole',
        'removeMember',
        'updateOrganizationSettings',
        'createProject',
        'archiveProject',
        'createStatus',
        'updateStatus',
        'reorderStatus',
        'deleteStatus',
        'createLabel',
        'updateLabel',
        'deleteLabel',
        'setTaskLabels',
        'createTask',
        'updateTask',
        'moveTask',
        'deleteTask',
        'addComment',
        'deleteComment',
      ]),
    );
  });

  it('resolves me through the service layer with camelCase mapping', async () => {
    const body = await execute(makeYoga([userRow]), '{ me { id email displayName timezone } }');

    expect(body.errors).toBeUndefined();
    expect(body.data).toEqual({
      me: {
        id: userId,
        email: 'ada@example.com',
        displayName: 'Ada Lovelace',
        timezone: 'Europe/London',
      },
    });
  });

  it('maps a service NOT_FOUND to the GraphQL error code', async () => {
    const body = await execute(
      makeYoga(),
      `mutation {
        moveTask(
          taskId: "018f0000-0000-7000-8000-0000000000aa"
          input: { statusId: "018f0000-0000-7000-8000-0000000000bb", expectedVersion: 1 }
        ) { id }
      }`,
    );

    expect(body.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');
  });

  it('maps invalid project ids to INVALID_INPUT before touching the database', async () => {
    const body = await execute(makeYoga(), '{ taskSummary(projectId: "not-a-uuid") { total } }');

    expect(body.errors?.[0]?.extensions?.code).toBe('INVALID_INPUT');
  });

  it('rejects an unknown field with a GraphQL validation error', async () => {
    const body = await execute(makeYoga(), '{ nope }');

    expect(body.errors?.[0]?.message).toMatch(/Cannot query field "nope"/);
  });

  it('rejects queries past the depth limit', () => {
    const deep = parse('{ a { b { c { d { e { f { g { h { i } } } } } } } } }');
    expect(() => validateQueryLimits(deep)).toThrow(/depth/i);
  });

  it('rejects alias amplification of expensive fields', () => {
    const aliases = Array.from({ length: 30 }, (_, i) => `o${i}: organizations { id }`).join(' ');
    expect(() => validateQueryLimits(parse(`{ ${aliases} }`))).toThrow(/expensive-field/i);
  });
});
