# 0006 — Migration tooling and schema drift control

- **Status:** Accepted (Phase 0), comparison corrected in Phase 1 after checking node-pg-migrate's docs
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

`part1/schema.sql` must be the schema the API actually runs, so the documented design cannot
drift from the implementation. PostgreSQL is the source of truth for RLS policies, composite
foreign keys, partial indexes and `SECURITY DEFINER` functions — none survive a round trip
through an ORM DSL. Migrations are therefore raw SQL; the question is who applies them and how
drift is prevented.

**Correction (Phase 1):** an earlier draft claimed node-pg-migrate has no advisory lock. That
was wrong. Its docs state it takes a PostgreSQL advisory lock for the duration of the DB
session ("another migration is already running"), with `advisoryLockMode: fail | wait`
(default `fail`) and a configurable `lockValue`; the docs describe the lock as scoped to the
PostgreSQL instance. It does **not** checksum applied migrations. The comparison below reflects
the documented behaviour, not the earlier assumption.

## Options

1. **Minimal custom runner** — `migrations/NNNN_name.sql`, applied in filename order inside a
   transaction, recorded with a SHA-256 checksum, guarded by `pg_advisory_lock`.
2. **node-pg-migrate 9** — mature CLI, JS or SQL migrations, `up`/`down`, advisory lock,
   automatic rollback inference.
3. **Postgrator 8** — small SQL-file runner with version tracking and no migration DSL.
4. **Umzug or Knex migrations** — generic runners with a JS migration API.

## Comparison

| Option          | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| --------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Custom runner   | 4           | 5        | 4       | 5    | 5        | 3     | **4.45** |
| node-pg-migrate | 4           | 4        | 5       | 4    | 4        | 4     | 4.20     |
| Postgrator      | 4           | 3        | 4       | 5    | 5        | 3     | 3.95     |
| Umzug/Knex      | 3           | 3        | 4       | 4    | 4        | 4     | 3.50     |

Security scores: the custom runner enforces checksums (editing an applied migration is a hard
failure) and takes a waiting advisory lock, so a concurrent CI job and a local run serialise
instead of failing. node-pg-migrate has the lock but records filenames only, so an edited
migration silently diverges between environments. node-pg-migrate still wins on DX: rollback
scaffolding, a CLI, and roster of maintainers are real.

## Decision

**Minimal forward-only runner, plus a generated schema dump as a CI gate.**

- `apps/api/src/db/migrations/NNNN_name.sql` is the only place schema changes are written.
- `src/db/migrate.ts` applies pending files in order, each in its own transaction, while
  holding `pg_advisory_lock(hashtext('pm_platform_migrations'))` for the session. Applied rows
  store filename + checksum; a checksum mismatch aborts before applying anything.
- `npm run schema:export` runs `pg_dump --schema-only` inside the pinned Postgres container and
  writes `part1/schema.sql` with a generated-file header.
- `npm run schema:check` re-dumps and diffs the committed file; CI fails on drift. pg_dump 18's
  random `\restrict` guard token and `SET` lines are stripped so output is deterministic.

Migrations run as `pm_owner`; the API runs as `pm_app` and can never apply DDL.

## Consequences

- **Good:** no extra dependency; one command the reviewer already has (`npm run db:migrate`).
- **Good:** `part1/schema.sql` is provably the schema under test — policies, grants and
  `SECURITY DEFINER` functions included.
- **Good:** checksums make "someone edited an applied migration" a hard failure.
- **Cost:** no `down` migrations. Deliberate: production rollback is a forward fix or a restore,
  and the Phase 2 document specifies expand/contract so no release needs a destructive rollback.
  Local reset is `docker compose down -v`.
- **Cost:** ~90 lines we own and test (pending set, checksum mismatch, applied-but-missing).
- **Cost:** no scaffolding commands. Not worth a dependency yet.
- **Cost:** node-pg-migrate's documented instance-wide lock can serialise unrelated databases on
  one cluster; ours uses a fixed session-level key and does not claim cross-database behaviour.
- **Cost:** the drift gate shells out to Docker for `pg_dump`; CI supplies the service container
  id via `PG_CONTAINER`, so the client version always matches the server.

## When I would revisit this

- More than one engineer writes migrations weekly, or `down` scripts are mandated → adopt
  node-pg-migrate and keep the dump gate (its missing checksums are the only gap).
- A managed Postgres where the app cannot run `pg_dump` for drift checks → generate the dump
  from a migrated shadow database in CI.
- Schema passes ~30 tables with cross-environment promotion → add a migration dry run and a
  shadow database.
