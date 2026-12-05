# Phase 6 — board workload benchmark results

Exit gate: a repeatable script that reports MEASURED p50/p95 latency, response payload and
query count for the board workload on a 2,000+ task project. This document reports one full
run and one repeatability run. Every number below is MEASURED with the command and artifact
named next to it. Nothing is copied from an earlier run or from the one-off `EXPLAIN` files.

## Environment

| Item          | Value                                                                                                                                                  | Source                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| Date          | 2026-12-05, run generated `2026-12-05T18:17:10.827Z`                                                                                                   | `phase6-20261205-234710-827.json` → `generatedAt`        |
| Machine / OS  | Windows 11, `win32 10.0.26200 (x64)`, 12 logical CPUs                                                                                                  | same JSON → `environment.os`, `.arch`, `.cpus`           |
| Node          | v24.13.0 (npm 11.6.2)                                                                                                                                  | JSON → `environment.node`; `node -v`                     |
| PostgreSQL    | 18.7 (`postgres:18.7-alpine`)                                                                                                                          | JSON → `environment.postgres`; `docker compose ps`       |
| Database host | Docker Desktop container on the same machine, port 5432                                                                                                | `docker compose ps`                                      |
| Dataset       | org `acme`, project **Website Relaunch** `01a2474d-263d-7c05-99c6-81b7aa6f04ea`, **2,100 tasks** in that project, **2,400** non-deleted tasks in total | JSON → `environment.dataset`                             |
| Commit        | `8241e1d54bdf251b362a56c5c964c44915a71a21`                                                                                                             | `git rev-parse HEAD`                                     |
| Forced env    | `NODE_ENV=development`, `LOG_LEVEL=fatal`, rate limits 1,000,000 points per bucket                                                                     | JSON → `environment.nodeEnv`, `.logLevel`, `.rateLimits` |
| Full run      | `npm run bench` → warmup 3, 20 measured iterations, concurrency `[1]`, 50 sweep requests                                                               | JSON → `environment.command`                             |
| Repeat run    | `npm run bench -- --quick --concurrency 1,10,25` → warmup 1, 5 measured iterations                                                                     | second JSON → `environment.command`                      |

The database is not a remote server: Postgres 18.7 runs in Docker Desktop on the benchmark
machine, next to the API process. Absolute latencies describe this machine only (A9).

## Method

- **End-to-end HTTP, real app.** Each run boots `createApp(parseEnv(...))` — the same server,
  middleware, auth, rate-limit and RLS path as production — on an ephemeral `127.0.0.1` port,
  mints a real HS256 dev token for the `acme` owner, and POSTs GraphQL over HTTP. No resolver,
  service, repository or loader is stubbed. Requests go through the `pm_app` role, so RLS and
  per-request transactions are part of the measured cost.
- **Wall time** starts immediately before `fetch` and stops after `await res.text()`, so it
  includes connection reuse, GraphQL parse/validate/execute, SQL, JSON serialisation and body
  transfer over loopback. JSON parsing of the response is excluded.
- **Payload** is `Buffer.byteLength(body, 'utf8')` of the response body — UTF-8 bytes on the
  wire, not a character count.
- **Percentiles** are nearest-rank: sorted ascending, value at 1-based rank `ceil(p/100 * n)`,
  clamped to `[1, n]`. Implemented in `apps/api/scripts/bench/stats.ts` and unit-tested in
  `apps/api/tests/bench-stats.test.ts` (p50/p95 on `1..100`, odd, even and single-value sets;
  empty input throws).
- **Warmups excluded.** Each scenario runs `warmup` unmeasured requests, then the measured
  window. Default is 3 warmup + 20 measured; `--quick` is 1 + 5.
- **SQL counting** patches `pg`'s `Client.prototype.query` in the harness process only, before
  the app is constructed, and restores it in `finally`. Production code has no hook, no flag
  and no import from the harness. Counts include transaction-control statements
  (`BEGIN`/`COMMIT`) and `SELECT set_config(...)`, so "statements" is every round trip the
  request makes through `pg`, and "selects" is the subset whose text starts with `SELECT`.
  The harness's own cursor bootstrap runs before the measured window and is never charged to
  a scenario.
- **Concurrency mode** records throughput and latency but deliberately omits SQL: with several
  requests in flight the counter cannot attribute a statement to a request.
- **Scenarios**: `board-page` = first 50 tasks, no cursor, no filter; `board-page-2` = first 50
  after page 1's `endCursor`; `board-filtered` = first 50 with `priorities: [HIGH, URGENT]`;
  `task-summary` = `taskSummary(projectId)`; `fetch-all-baseline` = the whole project at
  `first: 100`, 21 pages per pass, one pass per measured iteration.

## Results — full run

Command: `npm run bench`
Artifact: `docs/benchmarks/results/phase6-20261205-234710-827.json` and `.md`
Exit code: 0. All values MEASURED on the environment above.

### Per request

`reqs` is the number of measured HTTP requests; payload and SQL are per request (means from
the JSON, printed by the Markdown artifact).

| scenario           | reqs | p50 ms | p95 ms | payload B/req | sql stmts/req | sql selects/req |
| ------------------ | ---: | -----: | -----: | ------------: | ------------: | --------------: |
| board-page         |   20 |  18.84 |  24.77 |        27,738 |            13 |               9 |
| board-page-2       |   20 |  19.73 |  22.84 |        27,827 |            13 |               9 |
| board-filtered     |   20 |  17.85 |  19.40 |        27,700 |            13 |               9 |
| task-summary       |   20 |  15.62 |  25.61 |         1,118 |            13 |               8 |
| fetch-all-baseline |  420 |  17.45 |  22.12 |        55,434 |            13 |               9 |

`fetch-all-baseline` p50/p95 are per page; the 420 requests are 20 passes × 21 pages.

### `fetch-all-baseline` — one full traversal

Derived from the same measured totals (JSON → `scenarios[].perTraversal`), so this is one
complete load of the 2,100-task project, not the 20-pass run total.

| pages | ms/traversal | payload B/traversal | sql stmts/traversal | sql selects/traversal |
| ----: | -----------: | ------------------: | ------------------: | --------------------: |
|    21 |       362.72 |           1,164,119 |                 273 |                   189 |

Coherence check: 21 pages × 55,434 B/req ≈ 1,164,114 B (1,164,119 B measured; rounding),
21 × 13 = 273 statements, 21 × 9 = 189 selects.

### Concurrency, default run

50 `board-page` requests at concurrency 1:

| concurrency | reqs | throughput req/s | p50 ms | p95 ms |
| ----------: | ---: | ---------------: | -----: | -----: |
|           1 |   50 |            53.12 |  18.84 |  21.00 |

## Repeatability — quick run

Command: `npm run bench -- --quick --concurrency 1,10,25`
Artifact: `docs/benchmarks/results/phase6-20261205-234727-839.json` and `.md`
Exit code: 0. Same dataset and environment; warmup 1 / 5 measured.

| scenario           | reqs | p50 ms | p95 ms | payload B/req |
| ------------------ | ---: | -----: | -----: | ------------: |
| board-page         |    5 |  30.89 |  34.02 |        27,738 |
| board-page-2       |    5 |  30.96 |  37.83 |        27,827 |
| board-filtered     |    5 |  28.29 |  32.83 |        27,700 |
| task-summary       |    5 |  26.92 |  32.43 |         1,118 |
| fetch-all-baseline |  105 |  20.11 |  27.83 |        55,434 |

One full traversal in this run: 21 pages, 424.94 ms, 1,164,119 B, 273 statements, 189 selects
(JSON → `perTraversal`).

Concurrency sweep (50 requests per level, SQL not counted):

| concurrency | reqs | throughput req/s | p50 ms | p95 ms |
| ----------: | ---: | ---------------: | -----: | -----: |
|           1 |   50 |            60.26 |  16.63 |  21.24 |
|          10 |   50 |           169.49 |  57.04 |  66.43 |
|          25 |   50 |           167.80 | 127.13 | 188.86 |

**Repeatability observation.** The two runs agree in order of magnitude and in shape:
p50 18.84 vs 30.89 ms (page 1), p95 24.77 vs 34.02 ms; per-traversal 362.72 vs 424.94 ms;
payloads are identical byte-for-byte because the dataset and query are fixed (27,738 B and
1,164,119 B in both). The quick run is consistently ~1.4–1.6× slower on latency — 5 samples
after a single warmup on a shared Windows desktop, and it started seconds after the full run
finished. This is a repeatability check, not a second estimate of the same quantity; the
20-iteration run is the number to cite.

## Interpretation (relative, environment-scoped — A9)

All comparisons are between scenarios measured in the same process, on one machine, against
the same Postgres container. They support relative conclusions; they are not production SLOs.

**Paginated board vs one full load.** A first page of 50 tasks costs one request: p50 18.84 ms,
27,738 B, 13 statements (9 of them SELECTs). Loading the entire 2,100-task project costs 21
requests: 362.72 ms of summed request time, 1,164,119 B and 273 statements for one complete
traversal — about **19× the wall time, 42× the payload and 21× the statements** of a single
page. Payload and statement counts scale with the number of pages, i.e. with task count; the
per-request latency does not, because keyset pagination keeps each page a fixed-size index
range. That is the argument for paginating the board rather than fetching everything: the
expensive axis is pages × payload, and the UI only needs the pages it shows.

**Second-page keyset cost.** `board-page-2` (p50 19.73 ms, p95 22.84 ms) is within 0.9 ms of
page 1 (p50 18.84 ms, p95 24.77 ms), with the same 13 statements / 9 SELECTs and 27,827 B
(+89 B). There is no depth penalty visible at this dataset size: the cursor is resolved to an
exact `(sort_key, id)` keyset, not an `OFFSET`. The p95 of page 2 is _lower_ than page 1's in
this run, which is noise, not an improvement — the honest reading is "page 2 costs the same as
page 1".

**Filter cost.** `board-filtered` (priority HIGH or URGENT) is p50 17.85 ms / p95 19.40 ms with
27,700 B and the same statement counts as an unfiltered page — within noise of `board-page`,
slightly faster in this run. The filter is pushed into SQL, so it does not add round trips; it
only changes how many rows the index range has to walk to fill 50 rows.

**Summary cost.** `taskSummary` returns 1,118 B — about **25× smaller** than a board page —
with p50 15.62 ms and 13 statements (8 SELECTs) per request. In this worked example the
aggregate is one request that replaces computing totals from loaded pages on the client; it is
cheap in bytes and comparable in latency to a page read, which is why the board can afford to
show KPI tiles next to the columns.

**Concurrency shape.** From the quick sweep, throughput rises from 60.26 req/s at concurrency 1
to 169.49 req/s at 10, then stalls (167.80 req/s at 25) while p50 grows 16.63 → 57.04 → 127.13 ms
and p95 grows 21.24 → 66.43 → 188.86 ms. That is the classic saturating curve: past ~10
concurrent requests on this 12-CPU machine, more concurrency buys no throughput, only queueing
delay. The pool is `max: 20` (`apps/api/src/lib/pool.ts`) and each request holds a connection
for its transaction, so connection/DB serialisation is the plausible ceiling. The shape is
MEASURED (artifact above); attributing it to an exact mechanism is not.

**Caveats that define the scope of these claims.** Absolute latencies and throughput are one
machine (Windows 11 + Docker Desktop + Postgres in a container on the same host) under
loopback HTTP with no TLS, no proxy and no network. Payload and SQL figures are per request
except the explicit per-traversal table. No browser, no rendering, no cache tier and no
concurrent writers were involved, so none of these numbers predict a production SLO.

## Reproduce

From the repository root, with Docker Desktop running:

```bash
cp .env.example .env          # only if .env is missing
docker compose up -d          # Postgres 18.7
npm install
npm run db:migrate            # fresh database only; no-op if already migrated
npm run db:seed               # idempotent; 3 orgs, 13 users, 3 projects, 2,400 tasks
npm run bench                 # warmup 3 / 20 iterations / concurrency 1
npm run bench -- --quick --concurrency 1,10,25   # repeatability + sweep
```

`npm run bench` requires `MIGRATION_DATABASE_URL` (the owner role) in `.env` to verify the
dataset; it fails fast with `MIGRATION_DATABASE_URL (owner role) is required to verify the
benchmark dataset` if it is missing, and with
`benchmark project has N tasks; run npm run db:seed (needs 2000+)` if the seed is absent. It
writes `docs/benchmarks/results/phase6-<timestamp>.{json,md}` and prints the Markdown.

## What this does not measure

- Browser parse, React render, Apollo cache work, layout and paint — client cost is not in the
  wall time.
- Real network latency, TLS, proxies, CDN or cross-region round trips; every request is
  loopback.
- Mixed read/write load, concurrent editors, activity-log writes, or lock contention.
- Cache tiers (HTTP cache, CDN, materialised counters); every request reads Postgres.
- Pool sizes other than the configured `max: 20`, or a second API replica.
- Other dataset shapes: one project holds 2,100 of the 2,400 tasks, so the project/tenant
  selectivity is not varied.
