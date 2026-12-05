# Task 2 report — execute and publish benchmark results

**Status: DONE.** No commit (left in the working tree). The harness was not modified.

## Commands and exit codes

| # | Command | Exit | Artifacts |
| - | ------- | ---- | --------- |
| 0 | `Get-ChildItem docs/benchmarks/results` before the run | — | directory empty (nothing to delete) |
| 1 | `npm run bench` | **0** | `docs/benchmarks/results/phase6-20261205-234710-827.{json,md}` |
| 2 | `npm run bench -- --quick --concurrency 1,10,25` | **0** | `docs/benchmarks/results/phase6-20261205-234727-839.{json,md}` |

Both runs printed `Wrote docs/benchmarks/results/<basename>.json and .md` and the Markdown
table. Stderr carried the pre-existing `pg` deprecation warning (see Concerns). No harness
defect appeared, so `apps/api/scripts/bench/**` is untouched by this task.

## Artifact checks (both runs)

- Dataset guard passed: `environment.dataset.tasks = 2100`, `totalTasks = 2400`, project
  `Website Relaunch` (`01a2474d-263d-7c05-99c6-81b7aa6f04ea`), org `acme`, timezone UTC.
- `board-page-2` ran both times with 20 (full) / 5 (quick) requests and no GraphQL error; the
  harness throws on any `errors` array, so a zero exit means the page-2 cursor path works.
- `fetch-all-baseline.pagesPerTraversal = 21` and `perTraversal.requests = 21` in both JSONs;
  full run: 420 requests = 20 passes × 21 pages; quick: 105 = 5 × 21.
- JSON `environment` has `nodeEnv: "development"`, `logLevel: "fatal"`, `rateLimits`
  (1,000,000 per bucket), `cpus: 12`, `arch: "x64"`, `os: "win32 10.0.26200 (x64)"`,
  `node: "v24.13.0"`, `postgres: "18.7"`.
- Markdown headers read `payload B/req`, `sql stmts/req`, `sql selects/req`; the
  `fetch-all-baseline — one full traversal` table is internally coherent
  (21 × 13 = 273 statements, 21 × 9 = 189 selects, 21 × 55,434 ≈ 1,164,119 B).

## Headline results — MEASURED

Full run `npm run bench` (warmup 3 / 20 iterations / concurrency 1), artifact
`phase6-20261205-234710-827.json`:

| scenario | reqs | p50 ms | p95 ms | payload B/req | sql stmts/req | sql selects/req |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| board-page | 20 | 18.84 | 24.77 | 27,738 | 13 | 9 |
| board-page-2 | 20 | 19.73 | 22.84 | 27,827 | 13 | 9 |
| board-filtered | 20 | 17.85 | 19.40 | 27,700 | 13 | 9 |
| task-summary | 20 | 15.62 | 25.61 | 1,118 | 13 | 8 |
| fetch-all-baseline | 420 | 17.45 | 22.12 | 55,434 | 13 | 9 |

One full traversal (JSON → `perTraversal`): **21 pages, 362.72 ms, 1,164,119 B, 273 statements,
189 selects**.

Concurrency, same full run, 50 board-page requests at c=1: 53.12 req/s, p50 18.84 ms,
p95 21.00 ms.

Quick run `npm run bench -- --quick --concurrency 1,10,25`, artifact
`phase6-20261205-234727-839.json`: board-page p50 30.89 / p95 34.02 ms; board-page-2 30.96 /
37.83; board-filtered 28.29 / 32.83; task-summary 26.92 / 32.43; fetch-all 20.11 / 27.83 per
page, 21 pages / 424.94 ms / 1,164,119 B / 273 statements per traversal. Sweep: 60.26 req/s
(p95 21.24) at 1, 169.49 (66.43) at 10, 167.80 (188.86) at 25.

## Repeatability observation (order of magnitude only)

Same order of magnitude and same shape: page p50 18.84 vs 30.89 ms (1.6×), p95 24.77 vs
34.02 ms (1.4×); per-traversal 362.72 vs 424.94 ms (1.2×); payloads identical byte-for-byte
(27,738 B page, 1,164,119 B traversal) because dataset and query are fixed; SQL counts
identical. The quick run is uniformly slower (5 samples, one warmup, started seconds after the
full run on a shared Windows desktop). Not a statistical claim; no confidence intervals.

## Documentation delivered

- `docs/benchmarks/phase6-results.md` — environment, method (incl. `stats.ts` + its test,
  `pg` patch scope, nearest-rank, warmups, concurrency/SQL caveat), full-run tables,
  one-traversal table, quick-run table, relative interpretation (A9), reproduce sequence and
  "what this does not measure".
- `docs/PROGRESS.md` — Phase 6 → Done in the status table; Phase 6 section with commands,
  headline numbers, artifacts, the `a49e802` cursor fixes, gates; corrected the stale Phase 2
  claim that Phase 6 would replace the one-off EXPLAIN evidence (it does not — plan shape
  still lives in `docs/benchmarks/explain/`).
- `docs/FUTURE_WORK.md` — board-virtualization item now carries the measured page cost and
  stays deferred (no target p95 until Phase 7); pool item records the measured saturation
  curve and keeps the controlled pool-size comparison open; filtered-`totalCount` item records
  that Phase 6 did not select `totalCount`, so it stays open.
- `README.md` — status line now "Phases 0–6 done; Phases 7–8 next"; short Benchmarks section
  with both commands and a link to the results doc.

## Gates (after the doc changes)

| Gate | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | exit 0; `eslint . --max-warnings 0` printed no findings |
| Format | `npm run format:check` | exit 0; `All matched files use Prettier code style!` |
| Typecheck | `npm run typecheck` | exit 0; api + web `tsc --noEmit` clean |
| Tests | `npm test` | exit 0; API 22 files / 228 tests, web 5 files / 17 tests |
| Build | `npm run build` | exit 0; `✓ built in 554ms` (web 907.94 kB / 268.15 kB gzip) |
| Schema drift | `npm run schema:check` | exit 0; `part1/schema.sql matches the migrations.` |
| Prod audit | `npm audit --omit=dev --audit-level=high` | exit 0; `found 0 vulnerabilities` |
| Compose | `docker compose config --quiet` | exit 0; no output |

## Concerns

1. **Repeatability is order-of-magnitude only.** The quick run is 1.4–1.6× slower on latency;
   the 20-iteration run is the publication number. A second full run would strengthen this,
   but the brief asked for one full run plus a quick repeat.
2. **Single machine, environment-scoped (A9).** Windows 11 + Docker Desktop + Postgres in a
   container on the same host, loopback HTTP. No TLS, proxy, network, browser, cache tier or
   concurrent writers. Absolute numbers are not production SLOs.
3. **`pg` deprecation warning** once per harness process: `Calling client.query() when the
   client is already executing a query is deprecated and will be removed in pg@9.0`. Comes
   from concurrent DataLoader batches on one request client (pre-existing, also visible in the
   test suite). Correct today because `pg` queues; pg 9 will turn it into an error.
4. **SQL counts include transaction control and `set_config`**, so "13 statements" is every
   `pg` round trip for the request (BEGIN/COMMIT included), not "13 business queries". The
   results doc states this rather than silently re-labelling the number.
5. **Concurrency plateau is measured, not attributed.** Throughput stops improving past
   concurrency 10 (~168–169 req/s) while p95 keeps rising. Pool `max: 20` and one connection
   per request transaction are the likely causes; Phase 6 did not vary the pool, so the
   mechanism is a hypothesis. The controlled pool-size test (10/20/50) stays open in
   `docs/FUTURE_WORK.md`.
6. **`fetch-all-baseline` is fixed at 21 pages**, so its total payload (1.16 MB) is linear in
   task count and only comparable to this dataset. It measures one project holding 2,100 of
   2,400 tasks; tenant/project selectivity is not varied.
7. **Artifacts are untracked** (`?? docs/benchmarks/results/`) and must be committed together
   with the docs; `.prettierignore` already excludes them from the format gate.
