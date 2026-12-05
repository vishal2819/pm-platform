# 0002 — Data access: query layer and migrations

- **Status:** Accepted (Phase 0)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

The data layer must (a) run every tenant query under a request-scoped transaction where
`SET LOCAL app.current_user_id` is set, because RLS is membership-based; (b) express keyset
pagination, a multi-CTE summary aggregate, and composite foreign keys without fighting a
query builder; (c) keep SQL out of resolvers but allow it in repositories; (d) be inspectable
by a reviewer in minutes.

Prisma's RLS story is the weak point: `SET LOCAL` requires wrapping each operation in an
interactive transaction, the client is not request-scoped by design, and policies/CHECKs need
hand-edited migrations anyway. Drizzle and Kysely both support raw SQL and migrations, but
the schema here is policy-heavy (RLS, `FORCE`, composite FKs, partial indexes), so the
migration files are raw SQL regardless.

The RLS requirement, the request-scoped transaction and the SQL-only operational preferences
are **project standards (self-imposed)** — choices made for this submission, not items the
assignment spells out.

## Options

1. **`pg` + hand-written SQL** in a thin repository layer, SQL migrations as source of truth.
2. **Drizzle ORM** — typed schema, `drizzle-kit` migrations, `sql` escape hatch.
3. **Kysely** — typed query builder, migration runner, no schema DSL.
4. **Prisma** — schema DSL, generated client, `$queryRaw`.

## Comparison

| Option     | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ---------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| `pg` + SQL | 5           | 5        | 3       | 5    | 5        | 4     | **4.55** |
| Drizzle    | 4           | 4        | 4       | 4    | 5        | 4     | 4.10     |
| Kysely     | 4           | 4        | 4       | 4    | 4        | 4     | 4.00     |
| Prisma     | 3           | 2        | 5       | 3    | 4        | 3     | 3.25     |

## Decision

**`pg` with a hand-written SQL repository layer and SQL-file migrations.**

The request context acquires one client from the pool, opens a transaction, sets the GUCs a
single time, and passes that client to DataLoaders and repositories. This is the shape RLS
wants; with an ORM it becomes an integration layer whose failure modes are hard to see.

## Consequences

- **Good:** the exact SQL in `part1/TECHNICAL_DOCUMENTATION.md` is the SQL that runs. Keyset
  predicates, `FILTER` aggregates and `EXPLAIN` reasoning transfer directly.
- **Good:** one runtime dependency, no generated client to regenerate before tests.
- **Cost:** no compile-time checking of SQL. Mitigated by integration tests that execute every
  repository function against real Postgres, Zod validation of rows at the boundary, and the
  fact that the SQL surface is small (≈12 queries).
- **Cost:** trivial CRUD is more verbose than an ORM. Accepted: this API is read-heavy.
- **Cost:** row mapping is manual; a typo in a column name is a runtime error caught by tests,
  not by `tsc`.

## When I would revisit this

- Query surface passes ~30 or more than three engineers write repositories → Drizzle, keeping
  the SQL migrations and adding generated types.
- The product turns write-heavy with many small mutations → an ORM's unit-of-work starts
  paying for itself.
