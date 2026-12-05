export interface DevPersona {
  email: string;
  label: string;
  roleSummary: string;
}

/** Seeded local development accounts matching `apps/api/src/db/seed.ts`. */
export const DEV_PERSONAS: DevPersona[] = [
  { email: 'owner@acme.test', label: 'Owner Acme', roleSummary: 'OWNER · Acme Corp (2,100 tasks)' },
  { email: 'admin@acme.test', label: 'Admin Acme', roleSummary: 'ADMIN · Acme Corp' },
  { email: 'member@acme.test', label: 'Member Acme', roleSummary: 'MEMBER · Acme Corp' },
  {
    email: 'viewer@acme.test',
    label: 'Viewer Acme (read-only)',
    roleSummary: 'VIEWER · Acme Corp',
  },
  {
    email: 'consultant@example.test',
    label: 'Casey Consultant',
    roleSummary: 'MEMBER · All 3 orgs',
  },
];

// Held strictly in JS memory (never localStorage or sessionStorage) per security policy.
let inMemoryToken: string | null = null;

export function getInMemoryToken(): string | null {
  return inMemoryToken;
}

export function setInMemoryToken(token: string | null): void {
  const trimmed = token?.trim() ?? '';
  inMemoryToken = trimmed.length > 0 ? trimmed : null;
}

export function clearAuthState(): void {
  inMemoryToken = null;
}

export interface DevTokenResponse {
  ok: boolean;
  message?: string;
}

/**
 * Exchanges a seeded email for a dev session via `/auth/dev-token` (httpOnly cookie when
 * supported by the API, or in-memory Bearer fallback if JSON `{ token }` is returned).
 */
export async function signInWithDevEmail(email: string): Promise<DevTokenResponse> {
  const response = await fetch('/auth/dev-token', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });

  if (!response.ok) {
    return {
      ok: false,
      message:
        response.status === 404
          ? 'Dev token endpoint is unavailable; paste a token from `npm run dev:token`.'
          : `Dev sign-in failed (${response.status}).`,
    };
  }

  try {
    const payload = (await response.json()) as { token?: unknown };
    if (typeof payload.token === 'string') {
      setInMemoryToken(payload.token);
    }
  } catch {
    // Cookie-only 204/empty body responses are valid.
  }

  return { ok: true };
}
