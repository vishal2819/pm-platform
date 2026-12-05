# 0006 — Migration tooling and schema drift control

- **Status:** Accepted (Phase 0)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

The brief requires that `part1/schema.sql` is the migration the API actually runs, so the
documented design cannot drift from the implementation. PostgreSQL is the source of truth for
RLS policies, `FORCE ROW LEVEL SECURITY`, composite foreign keys, partial indexes, CHECKs and
grants — none of which survive a round trip through an ORM DSL. Migrations are therefore raw
SQL; the question is only who applies them and how drift is prevented.

## Options

1. **Minimal custom runner** — `migrations/NNNN_name.sql`, applied in filename order inside a
   transaction, recorded in `schema_migrations` with a SHA-256 checksum, guarded by an
   advisory lock.
2. **node-pg-migrate 9** — mature CLI, JS migrations, `up`/`down`, its own bookkeeping table.
3. **Postgrator 8** — small SQL-file runner with version tracking.
4. **Umzug or Knex migrations** — generic runners with a JS migration API.

## Comparison

| Option          | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| --------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Custom runner   | 4           | 5        | 4       | 5    | 5        | 3     | **4.45** |
| node-pg-migrate | 4           | 4        | 5       | 4    | 4        | 4     | 4.20     |
| Postgrator      | 4           | 3        | 4       | 5    | 5        | 3     | 3.95     |
| Umzug/Knex      | 3           | 3        | 4       | 4    | 4        | 4     | 3.50     |

The custom runner scores highest on security because it enforces checksums on already-applied
migrations (editing history is rejected) and takes an advisory lock, which the others either
leave out or make optional. It scores 3 on scalability: it is a thing we own, and at more than
a couple of migrations per week that ownership starts to cost.

## Decision

**Minimal forward-only runner, plus a generated schema dump as a CI gate.**

- `apps/api/src/db/migrations/NNNN_name.sql` is the only place schema changes are written.
- `src/db/migrate.ts` applies pending files in order, each in its own transaction, after
  `pg_advisory_lock`. Applied rows store filename + checksum; a checksum mismatch aborts.
- `npm run schema:export` runs `pg_dump --schema-only` inside the pinned Postgres container
  and writes `part1/schema.sql` with a generated-file header.
- `npm run schema:check` re-dumps and diffs against the committed file; CI fails on drift.
  `pg_dump` 18's random `\restrict` guard token and `SET` lines are stripped so the output is
  deterministic.

Migrations run as `pm_owner` (`MIGRATION_DATABASE_URL`); the API runs as `pm_app` and can
never apply DDL.

## Consequences

- **Good:** one reviewer-runnable command with no extra dependency, and `part1/schema.sql` is
  provably the schema under test — including policies and grants.
- **Good:** checksums make "someone edited an applied migration" a hard failure instead of a
  silent divergence between environments.
- **Good:** ordinary SQL files mean policies, `FORCE RLS`, `CHECK` constraints and partial
  indexes are written exactly as Postgres documents them.
- **Cost:** no `down` migrations. This is deliberate: production rollback is a forward fix or
  a restore, and the Phase 2 document specifies expand/contract so no release requires a
  destructive rollback. A local reset is `docker compose down -v`.
- **Cost:** ~90 lines we own and test (checksum mismatch, out-of-order file, advisory lock).
- **Cost:** no scaffolding commands (create/rename/seed). Not worth a dependency yet.
- **Cost:** the drift gate needs Docker for `pg_dump`; CI passes the service container id via
  `PG_CONTAINER`, so the client version always matches the server.

## When I would revisit this

- More than one engineer writes migrations weekly, or the team requires `down` scripts for
  compliance → adopt node-pg-migrate, keep the dump gate.
- Schema grows past ~30 tables with cross-environment promotion → add a migration dry-run and
  a shadow database to CI.
- Managed Postgres where the app cannot run `pg_dump` for drift checks → generate the schema
  from a migrated shadow database in CI instead of the live one.
