# Task 1 — Auth Context & JWT Verification

## Context

Implement authentication context for GraphQL Yoga. Verify JWT using `jose` library. Provide dev token generation script. Set up per-request transaction with `set_config('app.current_user_id', $1, true)` and connection pool with timeouts.

## Requirements

### 1. JWT Verification (lib/auth.ts)

- Use `jose` library for JWT verification (JWS HS256 with `JWT_SECRET`)
- Validate `iss` (JWT_ISSUER), `aud` (JWT_AUDIENCE), `exp`, `nbf`
- Extract `sub` (user ID) and `orgIds` (array of organization IDs the user belongs to)
- Return typed `AuthContext` with `userId: string`, `orgIds: string[]`, `claims: JWTPayload`
- On invalid/expired token → throw `GraphQLError` with `extensions.code: 'UNAUTHENTICATED'`

### 2. Dev Token Script (scripts/dev-token.ts)

- Generate a valid JWT for a given user ID and org IDs
- Uses same `JWT_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE` from env
- Output token to stdout (for manual testing)
- Label clearly: "DEV ONLY — not for production"

### 3. Per-Request Transaction Context (lib/db-context.ts)

- Create `createRequestContext(dbPool, authContext)` that:
  - Acquires a client from the pool
  - Begins a transaction: `BEGIN`
  - Sets `app.current_user_id` GUC: `SELECT set_config('app.current_user_id', authContext.userId, true)`
  - Returns `{ client, release() }` where release does `COMMIT` or `ROLLBACK` and releases client
- All repository functions receive this client (not the pool)

### 4. Connection Pool with Timeouts (lib/pool.ts)

- Create `createPool(env)` returning `pg.Pool` with:
  - `max: 20` (configurable via env `DB_POOL_MAX`?)
  - `idleTimeoutMillis: 30000`
  - `connectionTimeoutMillis: 5000`
  - `statement_timeout = '5s'` (via `options` or `SET` on checkout)
  - `idle_in_transaction_session_timeout = '10s'`
- Export singleton `getPool()` for use in Yoga context

### 5. Yoga Context Factory (lib/context.ts)

- `createYogaContext(req)`:
  - Extract `Authorization: Bearer <token>` header
  - Verify JWT → `AuthContext`
  - Create request DB context via `createRequestContext(pool, authContext)`
  - Return `{ auth, db, req }` for resolvers
- Handle missing/invalid token gracefully (throw UNAUTHENTICATED)

## Files to Create

- `apps/api/src/lib/auth.ts`
- `apps/api/src/lib/pool.ts`
- `apps/api/src/lib/db-context.ts`
- `apps/api/src/lib/context.ts`
- `apps/api/scripts/dev-token.ts`

## Tests

- Unit: JWT verification accepts valid, rejects expired/invalid signature/wrong issuer/audience
- Unit: Dev token script produces valid token
- Integration: Yoga context factory sets GUC correctly (verify via `SHOW app.current_user_id`)

## Gates

All gates must pass: lint, format:check, typecheck, test, build
