# 0005 — Testing approach

- **Status:** Accepted (Phase 0)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

The riskiest code is authorization (a role matrix with four roles and four resource
operations), cursor encoding (a tampered cursor must not widen a query), tenant isolation
(the mandatory cross-tenant negative tests) and the SQL aggregate. None of those can be
validated by mocking the database: RLS behaviour only exists in Postgres.

## Options

1. **Vitest + the compose Postgres** — one stack the reviewer already runs; integration tests
   call `yoga.fetch` against the real database; a separate `pm_test` database.
2. **Vitest + Testcontainers** — per-suite containers, hermetic, slower on Windows.
3. **Jest + Testcontainers** — most conventional in enterprise repos, two configs to maintain.
4. **Vitest + PGlite** (in-process Postgres) — fast, but RLS/`SET LOCAL`/planner behaviour is
   not guaranteed identical to the real server.

## Comparison

| Option                  | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ----------------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Vitest + compose PG     | 4           | 4        | 5       | 4    | 5        | 4     | **4.30** |
| Vitest + Testcontainers | 4           | 4        | 3       | 3    | 3        | 4     | 3.55     |
| PGlite                  | 2           | 3        | 5       | 4    | 5        | 2     | 3.45     |
| Jest + Testcontainers   | 3           | 4        | 2       | 3    | 2        | 4     | 3.00     |

## Decision

**Vitest with three layers.**

- **Unit** (no DB): env validation, cursor encode/decode/tamper, fractional index ordering,
  authorization matrix (every role × operation cell), status transition rules.
- **Integration** (real Postgres, `pm_test`): GraphQL operations through `yoga.fetch`, RLS
  negative tests, aggregation SQL, N+1 query-count assertion.
- **Component** (jsdom + RTL + MSW): loading, error (with retry), empty and success states.

Isolation strategy: each test file creates its own organization and users with fixed UUIDs.
No truncation between tests, so files can run in parallel without ordering rules. The test
database is migrated once in a setup step.

Coverage thresholds (≥80%) apply to `src/services` and `src/lib`, not to the whole tree, to
avoid coverage padding.

## Consequences

- **Good:** one runner, one config style, no second test framework. `yoga.fetch` removes the
  need for a listening port and exercises CORS/masking/context exactly as production does.
- **Good:** the same Postgres image (`postgres:18.7-alpine`) runs in compose and in CI, so
  RLS and planner behaviour are not simulated.
- **Cost:** local runs require `docker compose up -d`, and CI carries a Postgres service.
- **Cost:** integration tests are serialised against one database; acceptable at this size.
- **Cost:** RLS tests need a role switch (`SET LOCAL ROLE pm_app` / separate connection),
  which is more setup than a pure-function test. Worth it: that is the security boundary.
- **Note:** tests execute GraphQL through Yoga rather than importing `graphql-js` directly.
  `graphql@17` ships separate dev/prod builds; under Vitest both can load, and graphql-js's
  duplicate-instance guard then rejects the schema. Pinning `graphql@16.15.0` plus executing
  through Yoga removed the problem without resolver aliases.

## When I would revisit this

- Suite duration passes ~2 minutes in CI → Testcontainers with a pre-migrated template
  database, or a snapshot/restore of `pm_test`.
- A second service needs the same harness → extract a shared test package.
- The team standardises on Jest → port the config, keep the three layers.
