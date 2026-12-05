# Phase 6 plan — Benchmarks

Exit gate (from `docs/PLAN.md`): a repeatable script that reports MEASURED p50/p95,
response payload and query count for the board workload on a 2,000+ task project.

## Context

- Phase 4 API is complete: `tasks(first, after, filter)`, `taskSummary(projectId)`,
  HMAC cursors, DataLoaders, RLS.
- Seed (`apps/api/src/db/seed.ts`) creates `acme` / `Website Relaunch` with **2,100** tasks,
  plus Globex 220 and Initech 80 (total 2,400). One owner per role per org
  (`owner@acme.test`).
- Existing benchmark material is one-off `EXPLAIN ANALYZE` SQL under
  `docs/benchmarks/explain/`. It proves query plans, not end-to-end board latency.
- Assumptions A2/A9 apply: seed volumes are ILLUSTRATIVE; numbers are MEASURED on this
  machine (Windows + Docker Desktop, Postgres 18.7), environment-scoped.

## Tasks

1. **Benchmark harness** — `apps/api/scripts/bench/` (entry `run.ts`, `stats.ts`), root
   `npm run bench`. Boots the real hardened app (`createApp`) on an ephemeral port, mints a
   dev token, runs the scenarios, counts SQL statements, and writes JSON + Markdown under
   `docs/benchmarks/results/`. Includes a unit test for the percentile math.
2. **Execute and publish results** — run the harness (full + quick repeatability check),
   write `docs/benchmarks/phase6-results.md` with MEASURED tables and interpretation,
   update `docs/PROGRESS.md`, `docs/FUTURE_WORK.md` and the README benchmark section.

## Global constraints

- Do not change production API behaviour. The harness may patch `pg`'s
  `Client.prototype.query` **inside the benchmark process only**, and must restore it.
- No new dependencies.
- All numbers labelled MEASURED (with command + environment) or ILLUSTRATIVE. Never invent.
- Dataset must be confirmed ≥ 2,000 tasks in the benchmark project before measuring;
  fail fast with a clear message otherwise.
- Default run must finish in a few minutes; `--quick` (5 iterations) under one minute.
- TypeScript strict, no `any` without `// why:`.
- Gates: lint, format:check, typecheck, test, build, schema:check, audit.

## Decisions

- Work continues on `master` (repo convention: phases 0–4 committed there; Phase 5 web
  changes in the tree are a parallel effort and are not touched).
- Harness lives in `apps/api/scripts/` so `tsx`/Vitest resolve the API sources directly.
