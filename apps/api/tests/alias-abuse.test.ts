import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/server.js';
import { closePool } from '../src/lib/pool.js';
import { createUsers, resetDatabase, testDatabases } from './helpers/db.js';
import { errorCode, postGraphQL, signToken, startApp, stopApp } from './helpers/http.js';

/**
 * Alias/cost amplification over the real HTTP app. `validateQueryLimits` runs in the context
 * factory before auth and DB work, so an abusive document is rejected cheaply.
 */

const { ownerUrl } = testDatabases();
const PROJECT_ID = '018f0000-0000-7000-8000-0000000000aa';

let app: App;
let baseUrl: string;
let token: string;

beforeAll(async () => {
  ({ app, baseUrl } = await startApp());
});

afterAll(async () => {
  await stopApp(app);
  await closePool();
});

beforeEach(async () => {
  await resetDatabase(ownerUrl);
  const [userId] = await createUsers(ownerUrl, ['owner@alias.test']);
  token = await signToken(userId!);
});

describe('aliased expensive fields', () => {
  it('rejects 100 aliases on taskSummary with INVALID_INPUT', async () => {
    const aliases = Array.from(
      { length: 100 },
      (_, index) => `t${index}: taskSummary(projectId: "${PROJECT_ID}") { total }`,
    ).join(' ');

    const { body } = await postGraphQL(baseUrl, `{ ${aliases} }`, { token });
    expect(errorCode(body)).toBe('INVALID_INPUT');
    // 100 `taskSummary` fields exceed both the alias cap and the static cost budget; either
    // rejection is the contract (both are INVALID_INPUT), so accept the first one hit.
    expect(body.errors?.[0]?.message).toMatch(/complexity exceeds|expensive-field\/alias/i);
    expect(body.data).toBeUndefined();
  });

  it('multiplies nested first values into the cost and rejects the amplified query', async () => {
    const amplified = await postGraphQL(
      baseUrl,
      `{ tasks(first: 100) { edges { node { comments(first: 100) { totalCount } } } } }`,
      { token },
    );
    expect(errorCode(amplified.body)).toBe('INVALID_INPUT');
    expect(amplified.body.errors?.[0]?.message).toMatch(/complexity exceeds/i);

    // Same shape with a small page is accepted, so the rejection is the amplification.
    const accepted = await postGraphQL(
      baseUrl,
      `{ tasks(first: 10) { edges { node { comments(first: 10) { totalCount } } } } }`,
      { token },
    );
    expect(accepted.body.errors).toBeUndefined();
  });
});
