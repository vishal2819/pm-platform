import { createYoga } from 'graphql-yoga';
import { describe, expect, it } from 'vitest';
import { schema } from './schema.js';

// Executed through Yoga itself rather than graphql-js directly: the schema and the
// executor then share one graphql module instance, and the test covers the real path.
const yoga = createYoga({ schema, graphiql: false });

describe('bootstrap schema', () => {
  it('answers the liveness query over HTTP', async () => {
    const response = await yoga.fetch('http://localhost/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ health }' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ data: { health: true } });
  });

  it('rejects an unknown field with a GraphQL validation error', async () => {
    const response = await yoga.fetch('http://localhost/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ nope }' }),
    });

    const body = (await response.json()) as { errors?: { message: string }[] };
    expect(body.errors?.[0]?.message).toMatch(/Cannot query field "nope"/);
  });
});
