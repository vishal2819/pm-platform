# Task 6 — Hardening (Security & Production Readiness) — Report

**Status: DONE (all gates green).** Changes are in the working tree, not committed.

## Gap analysis against the brief

The repo already had depth/cost (`lib/graphql-security.ts`), pino (`lib/logger.ts`), typed
errors (`lib/errors.ts`), Yoga depth/cost invocation, CORS, masked-errors toggle and an
in-memory limiter. Implemented only what was missing, and fixed two production-blocking bugs
found while verifying the real HTTP pipeline (see “Bugs found”).

| #   | Requirement                    | What was already there                        | Change                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------ | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Introspection control          | none                                          | Reject `__schema` / `__type` in `validateQueryLimits` when `NODE_ENV=production`. Implemented on the AST, **not** with `NoSchemaIntrospectionCustomRule` — that rule crashed the request with “Cannot use GraphQLNonNull … from another module or realm” (MEASURED) because the workspace loads `graphql` 16.15 (app) and 17.1.0 (web/root); Yoga validates with the root realm. |
| 2   | Masked errors + custom handler | `maskedErrors: env.NODE_ENV === 'production'` | `lib/mask-error.ts`: duck-typed (realm-safe) mask. Known codes are re-emitted with their code/message/`retryAfterMs`; graphql syntax/validation errors become `INVALID_INPUT`; everything else logs the full error with pino and returns `Internal server error` / `INTERNAL`. Wired always, logging is server-side only.                                                        |
| 3   | Rate limiting                  | one 300/min IP limiter, org create 5/min      | Per-IP 100/min, per-user 500/min (after auth), `createOrganization` 5 per **hour**. All three configurable via env. `retryAfterMs` in extensions comes from `RateLimiterRes.msBeforeNext`. In-memory limitation documented in a code comment.                                                                                                                                    |
| 4   | Body > 100kb                   | none                                          | `maxRequestBodySize: 100 * 1024` (Yoga counts while streaming, so chunked bodies cannot bypass) plus the same bounded read on the manual `/auth/dev-token` route.                                                                                                                                                                                                                |
| 5   | Security headers               | none                                          | `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Resource-Policy: same-origin` set on every response.                                                                                                                                                                                                                        |
| 6   | Statement / idle-in-tx timeout | `pool.on('connect', async …)`                 | Moved to pg startup `options: '-c statement_timeout=5000 -c idle_in_transaction_session_timeout=10000'`. The old async event listener is not awaited by pg, so the first query on a fresh connection could race the SET. Verified with `SHOW` (test).                                                                                                                            |
| 7   | Logging                        | method/path/userId/status                     | Added `durationMs`, kept `requestId`; errors log the full `err` (stack) server-side only. Redaction expanded (authorization, cookie, token, password, secret, jwt, access/refresh token, `req.body.variables.*`, wildcards).                                                                                                                                                     |
| 8   | Env knobs                      | —                                             | `GRAPHQL_COST_LIMIT` (500), `RATE_LIMIT_IP_POINTS` (100), `RATE_LIMIT_USER_POINTS` (500), `RATE_LIMIT_ORG_CREATE_POINTS` (5) through the Zod schema; documented in `.env.example`. Cost limit is passed into `validateQueryLimits` (also now unit-tested).                                                                                                                       |

## Bugs found while verifying the real pipeline

1. **Requests never completed under Node 24.13.0 (fatal).** `yoga.handleNodeRequestAndResponse`
   sends headers/status but never flushes the body (MEASURED with a bare trivial Yoga schema —
   `/health` and `/graphql` both hung; the raw `@whatwg-node/server` adapter with a plain
   `Response` worked). Calling the adapter’s normal request-listener path — what
   `createServer(yoga)` does — works. `server.ts` now invokes the adapter that way (cast and
   commented). Built `dist/server.js` was started and answered `GET /health` → 200.
2. **Every authenticated request leaked a DB transaction (fatal under load).** Nothing ever
   called `ctx.db.release`; connections stayed in `idle in transaction` until Postgres killed
   them after 10s, draining the pool (MEASURED: `terminating connection due to
idle-in-transaction timeout` in the first test run). Added `onExecutionResult` teardown
   (commit on success, rollback when the result has errors) plus an idempotent rollback
   fallback in `onResponse`.
3. **Yoga’s static CORS origin is not an allowlist.** With `origin: env.WEB_ORIGIN` it returned
   `Access-Control-Allow-Origin: http://localhost:5173` even for `Origin: https://evil.example`
   (MEASURED). Replaced with explicit per-request CORS (`cors: false`), so a foreign origin
   gets no allow header at all; credentials header only for the configured origin.

## Files changed

- `apps/api/src/server.ts` — `createApp(env)` factory (testable real pipeline), entrypoint guard,
  rate limits, introspection, mask, body limit, headers, manual CORS, transaction teardown,
  richer request log.
- `apps/api/src/lib/mask-error.ts` — new realm-safe mask/log function.
- `apps/api/src/lib/rate-limit.ts` — env-configurable IP/user/org limiters, `retryAfterMs`,
  in-memory limitation comment.
- `apps/api/src/lib/logger.ts` — expanded redaction paths, exported `REDACT_PATHS`.
- `apps/api/src/lib/pool.ts` — startup statement/idle timeouts.
- `apps/api/src/lib/graphql-security.ts` — optional `maxCost`, optional introspection denial.
- `apps/api/src/lib/errors.ts` — `rateLimited(message, retryAfterMs?)`.
- `apps/api/src/config/env.ts`, `.env.example` — validated hardening knobs.
- `apps/api/tests/hardening.test.ts` — 13 integration/unit tests over a real HTTP server and
  real Postgres.

Not touched: services (org-create call site was already correct), repositories, web files,
`schema.graphql`, `lib/depth.ts` / `lib/cost.ts` / `lib/rate-limiter.ts` (deliberately not
created — the existing modules were extended).

## Tests (brief §Tests)

`apps/api/tests/hardening.test.ts` boots `createApp` on an ephemeral port and talks HTTP:

1. introspection rejected in `NODE_ENV=production`; allowed in dev.
2. per-IP budget → `RATE_LIMITED` + `retryAfterMs` after 1 request.
3. per-user budget enforced separately (authenticated request through the real DB).
4. `createOrganization` hourly budget → `RATE_LIMITED` + `retryAfterMs`.
5. body > 100kb → HTTP 413.
6. security headers present.
7. CORS: allowlisted origin gets `Access-Control-Allow-Origin`; foreign origin gets none.
8. unknown error → `INTERNAL`, generic message, secret absent (unit-level; see concerns).
9. typed error → code/message preserved.
10. pino redacts authorization/cookie/token/password.
11. cost-limit knob honoured.
12. `SHOW statement_timeout` = `5s`, `SHOW idle_in_transaction_session_timeout` = `10s`.
13. (plus the introspection/dev pair above.)

Typed-error codes are also proven over real HTTP by tests 2–4 (the response carries the code),
which is the part the Task 5 report warned could differ between the Vitest `graphql` realm and
the built app.

## Gates (run at final state)

```
npm run lint            → exit 0
npm run format:check    → All matched files use Prettier code style!
npm run typecheck       → @pm/api and @pm/web clean
npm test                → api 12 files / 85 tests passed; web 5 files / 17 tests passed
npm run build           → tsc + vite build succeeded
npm run schema:check    → part1/schema.sql matches the migrations
npm audit --omit=dev --audit-level=high → found 0 vulnerabilities
```

Built-app smoke test: `node dist/server.js` on a scratch port → `GET /health` 200.

## Concerns / handoff

- **In-memory rate limits are per process.** Fine for one API instance; use
  `RateLimiterRedis` behind the same functions before horizontal scaling (comment in
  `rate-limit.ts`).
- **IP key trusts `x-forwarded-for`** (pre-existing). Behind a reverse proxy that is correct;
  exposed directly, a client can rotate the header. Whitelist/trust the proxy at deploy time.
- **Internal-error HTTP test is unit-level.** Forcing a genuine internal failure over HTTP
  would require breaking the shared pool mid-suite; the mask function is asserted directly
  (generic message, no leaked secret) and the same function is wired into the real server.
- **`apps/api/src/lib/context.ts` is now test-only dead code** (`createYogaContext`; the real
  server builds context inline). Left untouched to avoid unrelated churn.
- **Dual `graphql` realms remain a repo-wide hazard** (app 16.15, web/root 17.1.0). Task 6
  avoids `instanceof` in its own code, but upgrading/aligning the dependency would be the
  real fix and is out of scope for this task.
- Yoga's own logger is set to `warn` so it no longer duplicates the pino request summary;
  pino remains the audited, redacting log path.
