# Task 1 — Auth Context & JWT Verification — Implementation Report

## Status

**COMPLETE** — All gates pass.

## Files Created

### Core Implementation

1. `apps/api/src/lib/auth.ts` — JWT verification using `jose` (HS256)
   - `verifyToken(token)` validates `iss`, `aud`, `exp`, `nbf`
   - Extracts `sub` (userId) and `orgIds` (array of org IDs)
   - Returns typed `AuthContext` with `userId`, `orgIds`, `claims`
   - Throws `GraphQLError` with `extensions.code: 'UNAUTHENTICATED'` on failure
   - `extractBearerToken(authHeader)` parses `Authorization: Bearer <token>`

2. `apps/api/src/lib/pool.ts` — pg.Pool with timeouts
   - `createPool(env)` returns singleton pool with:
     - `max: 20`
     - `idleTimeoutMillis: 30000`
     - `connectionTimeoutMillis: 5000`
     - Per-connection `SET statement_timeout = '5s'`
     - Per-connection `SET idle_in_transaction_session_timeout = '10s'`
   - `getPool()` / `closePool()` for lifecycle management

3. `apps/api/src/lib/db-context.ts` — Per-request transaction context
   - `createRequestContext(pool, authContext)` acquires client, begins transaction, sets `app.current_user_id` GUC via `SELECT set_config('app.current_user_id', userId, true)`
   - Returns `{ client, release(commit?) }` where release commits/rollbacks and releases client

4. `apps/api/src/lib/context.ts` — Yoga context factory
   - `createYogaContext(initialContext)` extracts Bearer token, verifies JWT, creates DB context
   - Returns `{ auth, db, req }` for resolvers
   - Throws `UNAUTHENTICATED` on missing/invalid token

5. `apps/api/scripts/dev-token.ts` — Dev token generator
   - Generates valid JWT for given `userId` and optional `orgIds` (comma-separated)
   - Uses same `JWT_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE` from env
   - Outputs token to stdout with "DEV ONLY — not for production" label

### Tests

6. `apps/api/src/lib/auth.test.ts` — Unit tests for JWT verification
   - Valid token with sub + orgIds ✓
   - Valid token without orgIds (defaults to []) ✓
   - Expired token rejected ✓
   - Invalid signature rejected ✓
   - Wrong issuer rejected ✓
   - Wrong audience rejected ✓
   - Missing sub claim rejected ✓
   - Non-array orgIds rejected ✓
   - Completely invalid token rejected ✓
   - Bearer token extraction (valid, missing, non-Bearer, malformed) ✓

7. `apps/api/scripts/dev-token.test.ts` — Unit test for dev token script
   - Produces token that `verifyToken` accepts ✓
   - Produces valid token without orgIds ✓

8. `apps/api/tests/context.integration.test.ts` — Integration test
   - Sets `app.current_user_id` GUC correctly (verified via `SHOW app.current_user_id`) ✓
   - Throws on missing Authorization header ✓
   - Throws on invalid token ✓
   - Releases client on error path (rollback) ✓

## Gates Passed

- `npm run lint` ✓
- `npm run format:check` ✓
- `npm run typecheck` ✓
- `npm run test` ✓ (67 tests pass)
- `npm run build` ✓
- `npm run schema:check` ✓
- `npm audit --omit=dev --audit-level=high` ✓ (0 vulnerabilities)

## Notes

- All SQL parameterized; no `any` without `// why:` comment
- Config via validated Zod env vars
- Deny-by-default: missing/invalid token throws UNAUTHENTICATED
- Cross-tenant access returns NOT_FOUND (not implemented in this task, but foundation laid)
- RLS enforced via `app.current_user_id` GUC set per-request in transaction
