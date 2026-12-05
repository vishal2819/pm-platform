import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsers, resetDatabase, testDatabases } from './helpers/db.js';
import { startApp, stopApp, type StartedApp } from './helpers/http.js';

describe('POST /auth/dev-token', () => {
  let started!: StartedApp;

  beforeAll(async () => {
    const { ownerUrl } = testDatabases();
    await resetDatabase(ownerUrl);
    await createUsers(ownerUrl, ['dev-persona@example.test'], ['Dev Persona']);
    // The dev lookup needs the owner role because RLS hides users before a session exists.
    started = await startApp({ MIGRATION_DATABASE_URL: ownerUrl });
  });

  afterAll(async () => {
    await stopApp(started.app);
  });

  it('exchanges a seeded email for a signed token and httpOnly cookie', async () => {
    const response = await fetch(`${started.baseUrl}/auth/dev-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'dev-persona@example.test' }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { token?: string };
    expect(body.token?.split('.')).toHaveLength(3);
    expect(response.headers.get('set-cookie')).toContain('pm_dev_token=');
  });

  it('returns 404 for an email that is not seeded', async () => {
    const response = await fetch(`${started.baseUrl}/auth/dev-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'nobody@example.test' }),
    });

    expect(response.status).toBe(404);
  });
});
