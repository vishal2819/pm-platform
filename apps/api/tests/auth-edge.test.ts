import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/server.js';
import { closePool } from '../src/lib/pool.js';
import { createUsers, resetDatabase, testDatabases } from './helpers/db.js';
import { errorCode, postGraphQL, signToken, startApp, stopApp } from './helpers/http.js';

const { ownerUrl } = testDatabases();
let app: App;
let baseUrl: string;
let userId: string;

beforeAll(async () => {
  ({ app, baseUrl } = await startApp());
});

afterAll(async () => {
  await stopApp(app);
  await closePool();
});

beforeEach(async () => {
  await resetDatabase(ownerUrl);
  const [created] = await createUsers(ownerUrl, ['alive@auth.test']);
  userId = created!;
});

const ME = '{ me { id } }';

async function codeFor(headers: Record<string, string>): Promise<string | undefined> {
  const { body } = await postGraphQL(baseUrl, ME, { headers });
  expect(body.data).toBeUndefined();
  return errorCode(body);
}

describe('authentication edges are uniformly UNAUTHENTICATED', () => {
  it('missing Authorization header', async () => {
    expect(await codeFor({})).toBe('UNAUTHENTICATED');
  });

  it('expired JWT', async () => {
    const token = await signToken(userId!, { expired: true });
    expect(await codeFor({ authorization: `Bearer ${token}` })).toBe('UNAUTHENTICATED');
  });

  it('JWT signed with the wrong secret', async () => {
    const token = await signToken(userId!, {
      secret: 'wrong-secret-at-least-32-characters-long',
    });
    expect(await codeFor({ authorization: `Bearer ${token}` })).toBe('UNAUTHENTICATED');
  });

  it('JWT with the wrong issuer', async () => {
    const token = await signToken(userId!, { issuer: 'someone-else' });
    expect(await codeFor({ authorization: `Bearer ${token}` })).toBe('UNAUTHENTICATED');
  });

  it('JWT with the wrong audience', async () => {
    const token = await signToken(userId!, { audience: 'another-api' });
    expect(await codeFor({ authorization: `Bearer ${token}` })).toBe('UNAUTHENTICATED');
  });

  it('valid JWT for a user that does not exist (deleted account)', async () => {
    const token = await signToken('018f0000-0000-7000-8000-00000000dead');
    expect(await codeFor({ authorization: `Bearer ${token}` })).toBe('UNAUTHENTICATED');
  });

  it('malformed bearer schemes and tokens are UNAUTHENTICATED', async () => {
    expect(await codeFor({ authorization: 'Basic dXNlcjpwYXNz' })).toBe('UNAUTHENTICATED');
    expect(await codeFor({ authorization: 'Bearer not.a.jwt' })).toBe('UNAUTHENTICATED');
    expect(await codeFor({ authorization: 'Bearer' })).toBe('UNAUTHENTICATED');
  });

  it('a valid token still resolves me (control)', async () => {
    const token = await signToken(userId!);
    const { body } = await postGraphQL(baseUrl, ME, { token });
    expect(body.errors).toBeUndefined();
    expect((body.data?.me as { id: string }).id).toBe(userId);
  });
});
