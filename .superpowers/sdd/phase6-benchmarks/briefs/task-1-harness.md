# Task 1 — Benchmark harness

## Goal

Add one repeatable command that boots the real API, drives the board workload against the
seeded `acme` project (2,100 tasks), and reports MEASURED p50/p95 latency, response payload
bytes and SQL statement counts.

Read `.superpowers/sdd/phase6-benchmarks/plan.md` first.

## Files

- `apps/api/scripts/bench/stats.ts` — percentile/summary helpers.
- `apps/api/scripts/bench/run.ts` — CLI entry (may be split into `scenarios.ts` if it helps).
- `apps/api/tests/bench-stats.test.ts` — unit test for the statistics.
- Root `package.json` — add `"bench": "node --env-file-if-exists=.env --import tsx apps/api/scripts/bench/run.ts"`.

## Behaviour

1. **Boot the real app.** Use `parseEnv()` (`apps/api/src/config/env.ts`) and `createApp()`
   (`apps/api/src/server.ts`), listen on port 0 / 127.0.0.1, exactly like
   `apps/api/tests/helpers/http.ts`. Override `RATE_LIMIT_IP_POINTS` and
   `RATE_LIMIT_USER_POINTS` to a high value (e.g. 1,000,000) so the harness is not
   rate-limited. Force a non-production `NODE_ENV` so dev tokens work.
2. **Dataset guard.** Using the owner connection (`MIGRATION_DATABASE_URL`, fallback
   `DATABASE_URL`), find the `acme` project and its owner user; also read the org timezone
   and first status id if needed. If the project has fewer than 2,000 tasks, exit 1 with:
   `benchmark project has N tasks; run npm run db:seed (needs 2000+)`.
3. **Auth.** `issueDevToken(ownerUserId)` from `apps/api/src/lib/auth.ts`; send
   `Authorization: Bearer <token>`.
4. **SQL counting.** Patch `Client.prototype.query` for the duration of the process (restore
   on exit) and count calls inside each request window. Report per-scenario:
   `sqlStatements` (all) and `sqlSelects` (statements starting with SELECT). Do not change
   production code to expose this.
5. **Scenarios** (GraphQL POST to `/graphql`):
   - `board-page` — `tasks(projectId, first: 50) { edges { cursor node { id title priority dueDate position version assignee { id displayName } status { id name category } labels { id name color } } } pageInfo { hasNextPage endCursor } }`
   - `board-page-2` — same query with `after` = page 1 `endCursor` (bootstrapped once before measuring).
   - `board-filtered` — same as board-page plus `filter: { priorities: [HIGH, URGENT] }`.
   - `task-summary` — `taskSummary(projectId) { total overdue byStatus { status { id name } count } byPriority { priority count } byAssignee { assignee { id displayName } count } }`.
   - `fetch-all-baseline` — page `first: 100` through the whole project until
     `hasNextPage` is false (this is the "current implementation fetches everything"
     comparison). Record requests, total latency, total payload bytes, total SQL statements
     and total SELECTs for the full traversal; also report the per-page latency distribution.
6. **Measurement.** Warmup default 3, measured iterations default 20; flags
   `--iterations N`, `--warmup N`, `--quick` (warmup 1, iterations 5). Measure wall time
   around `fetch` + body read. Payload = `Buffer.byteLength(body)`.
   `p50`/`p95` use nearest-rank (define it in `stats.ts` and test it). Report min/mean/max too.
7. **Concurrency sweep** — `--concurrency 1,10,25` runs `board-page` with that many workers
   (default 50 total requests per level) and reports throughput (req/s) plus p50/p95. Skip
   SQL counting in this mode (not attributable under concurrency). Default is `1` only.
8. **Output.**
   - JSON: `docs/benchmarks/results/phase6-<YYYYMMDD-HHMMSS>.json` with
     `environment` (os, node, postgres version, dataset counts, command flags), `scenarios`,
     `concurrency`.
   - Markdown: same basename `.md` — a compact table per scenario:
     `scenario | reqs | p50 ms | p95 ms | payload B | sql stmts | sql selects`.
   - Print the markdown table to stdout and finish with
     `MEASURED — single machine (<os>, Node <ver>), environment-scoped.`
9. **Clean shutdown.** Stop the server, end pools, restore the patched method; process exits 0.

## Tests

`apps/api/tests/bench-stats.test.ts`:
- nearest-rank p50/p95 on `1..100` and a small odd/even set
- single value
- empty input throws

## Constraints

- No new dependencies; Node stdlib + existing deps only.
- No changes to API/services/repositories/resolvers/schema.
- Do not commit; leave changes in the working tree.
- Do not touch `apps/web/`, `apps/web/DESIGN_DECISIONS.md`, `docs/adr/0017-*`,
  `package-lock.json` (parallel Phase 5 work).

## Report

Write `.superpowers/sdd/phase6-benchmarks/reports/task-1-report.md` with: files, how to run,
one sample quick-run output, test evidence, concerns.

## Gates

`npm run lint && npm run format:check && npm run typecheck && npm test && npm run build && npm run schema:check && npm audit --omit=dev --audit-level=high`
