# Task 1 report — benchmark harness

**Status: DONE** (changes left in the working tree; nothing committed).

## Files

New:

- `apps/api/scripts/bench/stats.ts` — nearest-rank percentile and summary helpers.
- `apps/api/scripts/bench/run.ts` — CLI harness: dataset guard, real app boot, dev token, scenarios, SQL counting, concurrency sweep, JSON + Markdown output.
- `apps/api/tests/bench-stats.test.ts` — statistics unit tests.

Modified:

- `package.json` — root `"bench"` script (exact command from the brief).
- `apps/api/tsconfig.json` — added `scripts/bench/**/*.ts` to `include` so `npm run typecheck` covers the harness. `tsconfig.build.json` still compiles only `src/`, so nothing new lands in `dist/`.
- `.prettierignore` — excludes generated `docs/benchmarks/results/` and `.superpowers/` (agent task docs are authored elsewhere). Without this the format gate fails on generated tables and on the unformatted task brief.

Generated (untracked, not committed):

- No artifacts are retained after the review pass. The two pre-review pairs were deleted so stale output cannot be mistaken for final results; task 2 regenerates them with the reviewed harness.

No changes by this task to `apps/api/src/**` (API, services, repositories, resolvers, schema, migrations).

## How to run

```bash
npm run bench                                   # warmup 3, iterations 20, concurrency 1
npm run bench -- --quick                        # warmup 1, iterations 5
npm run bench -- --iterations 50 --warmup 5
npm run bench -- --concurrency 1,10,25          # 50 board-page requests per level, no SQL counting
```

Requires the `.env` used by the rest of the repo (Docker Postgres + `npm run db:seed`). Boots the real hardened app on `127.0.0.1:0`, mints a dev token for the `acme` owner, measures `board-page`, `board-page-2`, `board-filtered`, `task-summary`, `fetch-all-baseline` (21 pages/pass at `first: 100`), then writes and prints the results. Exit 0 on success; exit 1 with the exact guard message when the project has fewer than 2,000 tasks.

Measurement details:

- Wall time around `fetch` + `res.text()`; payload = `Buffer.byteLength(body)`.
- p50/p95 are nearest-rank (`ceil(p/100 * n)`, clamped), defined and tested in `stats.ts`.
- Table totals cover the measured run; p50/p95 are per request (per page for `fetch-all-baseline`).
- SQL is counted by patching `Client.prototype.query` in the harness process, restored in `finally`. The harness's own cursor-bookkeeping queries are suspended from the window so they are never charged to a scenario.

## Sample quick run

`npm run bench -- --quick --concurrency 1,10,25` (stdout; stderr carried one pre-existing pg deprecation warning, see concerns):

```text
Wrote docs/benchmarks/results/phase6-20261205-232909.json and .md

# Phase 6 benchmark — 2026-12-05T17:59:09.394Z

Project **Website Relaunch** (`01a2474d-263d-7c05-99c6-81b7aa6f04ea`), 2100 tasks, timezone UTC. Postgres 18.7.

Warmup 1, measured iterations 5. Totals cover the measured run; p50/p95 are per request.

## Scenarios

| scenario | reqs | p50 ms | p95 ms | payload B | sql stmts | sql selects |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| board-page | 5 | 20.37 | 24.36 | 132825 | 65 | 45 |
| board-page-2 | 5 | 18.92 | 20.97 | 133270 | 65 | 45 |
| board-filtered | 5 | 16.77 | 23.93 | 132635 | 65 | 45 |
| task-summary | 5 | 16.10 | 17.40 | 5590 | 65 | 40 |
| fetch-all-baseline | 105 | 14.77 | 25.45 | 5578700 | 1365 | 945 |

- `board-page-2`: after cursor is page 1 endCursor.
- `fetch-all-baseline`: full project traversal at first:100 (21 pages/pass); p50/p95 are per page, totals cover every page and pass.

## Concurrency sweep (board-page, 50 requests per level)

| concurrency | reqs | throughput req/s | p50 ms | p95 ms |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 50 | 70.93 | 13.93 | 15.81 |
| 10 | 50 | 236.69 | 40.84 | 48.83 |
| 25 | 50 | 237.08 | 89.89 | 128.29 |

SQL statement counts are omitted from the sweep because they are not attributable to a single request under concurrency.

MEASURED — single machine (win32 10.0.26200 (x64), Node v24.13.0), environment-scoped.
```

Default run (`npm run bench`, warmup 3 / iterations 20) produced the same shape: board-page p50 16.17 ms / p95 19.32 ms, 9 SELECT + 4 other statements per request, 26,565 B per response; `fetch-all-baseline` 420 requests (20 passes × 21 pages) at p50 16.11 ms / p95 23.27 ms, 22,314,800 B total.

## Test evidence

All run from the repo root after the final edit:

| Gate | Result |
| --- | --- |
| `npm run lint` | pass, 0 warnings |
| `npm run format:check` | pass (`All matched files use Prettier code style!`) |
| `npm run typecheck` | pass (api + web) |
| `npm test` | api: 22 files / 219 tests passed (incl. the new microsecond pagination regression); web: 5 files / 17 tests passed |
| `npm run build` | pass (tsc + vite) |
| `npm run schema:check` | `part1/schema.sql matches the migrations.` |
| `npm audit --omit=dev --audit-level=high` | `found 0 vulnerabilities` |

Targeted evidence:

- `apps/api/tests/bench-stats.test.ts`: nearest-rank p50/p95 on `1..100` (50/95/100), odd set `[3,1,2]` (2/3), even set `[4,1,3,2]` (2/4), single value `[7]` (7/7), empty input throws for both `percentile` and `summarize`.
- Dataset guard: pointed `MIGRATION_DATABASE_URL` at the (empty) test database and ran `npm run bench -- --quick` → exit code 1 with exactly `benchmark project has 0 tasks; run npm run db:seed (needs 2000+)`.
- Concurrency sweep: levels `1,10,25` ran (table above); SQL counting is not attempted in that mode.
- Real path: every measurement boots `createApp(parseEnv(...))`, uses a real HS256 dev token and the seeded 2,100-task project; no resolver or service is stubbed.

## Concerns

1. **Resolved — two `created_at` task-pagination defects were exposed by this harness and are now fixed in the working tree** (repository `cursor_key`, service signs it, keyset cast, plus a microsecond regression test). The harness workaround was removed; see **Post-fix** below. Phase 7 can treat created_at cursor pagination as corrected.

2. **pg deprecation warning** appears once per harness process: `Calling client.query() when the client is already executing a query is deprecated and will be removed in pg@9.0`. It comes from concurrent DataLoader batch queries on one request client (pre-existing; visible in the test suite too). Correctness is fine today because pg queues them; pg 9 will turn this into an error. Not caused by, and not fixed by, the harness.

3. Numbers are **MEASURED, single run, single machine** (Windows 11 + Docker Desktop, Postgres 18.7, Node 24.13.0), environment-scoped. Quick-run numbers are noisier and exist for repeatability checks, not for publication; task 2 should publish the default run and label it accordingly.

4. The harness forces `NODE_ENV=development` (dev tokens are refused in production) and sets `LOG_LEVEL=fatal` before dynamically importing the app, otherwise pino logs one line per request and drowns the table. Both are harness-process only.

5. `--concurrency` uses a fixed 50 requests per level (brief default). If a future sweep needs more, add a flag rather than editing the constant.

## Post-fix — created_at cursor defects resolved

The production defects above were fixed in the working tree (repository returns `${sortColumn}::text AS cursor_key`, the service signs that value, `buildKeysetWhere` casts the primary placeholder, and `pagination.test.ts` gained a microsecond traversal regression test).

Harness follow-up:

- Removed `resealTaskCursor()`, `lookupTaskCreatedAt()`, `lookupPool`, the `encodeCursor` import and the cursor-payload decoder; `board-page-2` and `fetch-all-baseline` now use `pageInfo.endCursor` directly.
- Kept the 10,000-page guard as a genuine safety net.
- Deleted the two pre-fix artifact pairs: `phase6-20261205-232219.{json,md}` and `phase6-20261205-232232.{json,md}`.

Post-fix runs (MEASURED, this machine; exit 0 both):

- `docs/benchmarks/results/phase6-20261205-232909.{json,md}` — `--quick --concurrency 1,10,25`: board-page p50 20.37 / p95 24.36 ms, 13 statements / 9 SELECTs per request; board-page-2 p50 18.92 / p95 20.97 ms with no errors; fetch-all-baseline 105 requests = 5 passes × 21 pages, p50 14.77 / p95 25.45 ms per page; sweep 70.93 / 236.69 / 237.08 req/s.
- `docs/benchmarks/results/phase6-20261205-232917.{json,md}` — default (`warmup 3 / iterations 20`): board-page p50 16.17 / p95 19.32 ms; board-page-2 p50 14.91 / p95 16.52 ms; task-summary p50 14.98 / p95 17.92 ms; fetch-all-baseline 420 requests = 20 passes × 21 pages, p50 16.11 / p95 23.27 ms, 22,314,800 B total; concurrency 1 = 69.91 req/s.

These two artifact pairs were later removed in the review pass (see **Review fixes**).

Gates after the change: lint, format:check, typecheck, test (api 22 files / 219 tests, web 5 / 17), build, schema:check, audit (0 vulnerabilities) — all pass.

## Review fixes

Harness-only changes in `apps/api/scripts/bench/run.ts`; no measurement logic, scenarios, percentiles or SQL semantics changed, and the benchmark was not run while `apps/api/src/**` was being edited concurrently.

- **Honest Markdown columns.** The scenario table now prints per-request figures (`payload B/req`, `sql stmts/req`, `sql selects/req`) from the existing JSON fields (`payloadBytesMean`, `sqlStatementsPerRequest`, `sqlSelectsPerRequest`); the intro states that run totals are in the JSON.
- **Per-traversal baseline totals.** `fetch-all-baseline` records a `perTraversal` object in JSON (`requests`, `latencyTotalMs`, `payloadBytesTotal`, `sqlStatements`, `sqlSelects`) and a dedicated Markdown table shows one full traversal; `reqs` still counts measured requests.
- **Owner-only dataset guard.** `MIGRATION_DATABASE_URL` is now required; when missing the harness exits 1 with `MIGRATION_DATABASE_URL (owner role) is required to verify the benchmark dataset`. The `benchmark project has N tasks; run npm run db:seed (needs 2000+)` message is unchanged when the owner URL is present and the count is low.
- **Forced environment recorded.** JSON `environment` now includes `nodeEnv`, `logLevel`, `rateLimits` (the overrides actually passed to `parseEnv`), `arch` and `cpus`.
- **Patch order and usage text.** `Client.prototype.query` is patched before `createApp`; `--quick` is documented as overriding `--warmup`/`--iterations`.
- **Unique artifact names.** Basename now includes milliseconds: `phase6-YYYYMMDD-HHMMSS-mmm`, so two same-second runs cannot overwrite each other.

Verification without running the benchmark: `npm run typecheck --workspace @pm/api`, `npm run lint`, `npx prettier --check apps/api/scripts/bench/run.ts`, and `npm run test --workspace @pm/api -- tests/bench-stats.test.ts` (1 file / 6 tests) — all pass.

Removed stale artifacts: `docs/benchmarks/results/phase6-20261205-232909.{json,md}` and `docs/benchmarks/results/phase6-20261205-232917.{json,md}`. Task 2 must regenerate results with the reviewed harness.
