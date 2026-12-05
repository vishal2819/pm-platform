# Task 2 — Execute and publish benchmark results

## Goal

Run the Task 1 harness at full settings, confirm repeatability, and publish a results
document that Phase 7's RFC can cite.

## Steps

1. Ensure the seed exists (`npm run db:seed` is idempotent). Confirm the harness prints the
   dataset guard line with ≥ 2,000 tasks.
2. Run the full benchmark: `npm run bench` (default warmup 3 / iterations 20 / concurrency 1).
   Then run `npm run bench -- --quick` a second time to show the numbers are in the same
   order of magnitude (repeatability note, not a statistical claim).
3. Inspect the generated JSON/Markdown under `docs/benchmarks/results/`. Keep both the full
   and the quick artifact (unique timestamps).
4. Write `docs/benchmarks/phase6-results.md`:
   - Environment (machine, OS, Node, Postgres, dataset: 2,100 task project, total tasks).
   - Method: what is measured (end-to-end HTTP), warmup/iterations, nearest-rank p50/p95,
     payload bytes, SQL statements, and that SQL counting patches `pg` in the harness process
     only.
   - Results table: `board-page`, `board-page-2`, `board-filtered`, `task-summary`,
     `fetch-all-baseline` (pages/requests, total ms, total payload, total SQL), concurrency
     rows if measured.
   - Interpretation: pagination vs fetch-all delta (latency, payload, requests), second-page
     keyset cost, filter cost, summary cost. State clearly that this is one machine and
     relative conclusions only (ASSUMPTIONS A9).
   - Reproduce: `docker compose up -d && npm run db:migrate && npm run db:seed && npm run bench`.
5. Update `docs/PROGRESS.md`:
   - Phase 6 status → **Done** in the status table.
   - Add a Phase 6 section with the commands, the headline MEASURED numbers, and the artifact
     paths.
6. Update `docs/FUTURE_WORK.md`:
   - Mark the pool-saturation and filtered-`totalCount` items as measured (or record what is
     still open if the harness covers only part).
   - Remove/update statements that Phase 6 would replace one-off EXPLAINs.
7. Update the root `README.md` with a short "Benchmarks" section pointing at the command and
   results doc (if a README exists; if not, skip and say so).

## Rules

- Every number in the doc must come from an artifact produced in this run; label MEASURED
  and include the command. No invented numbers, no copy-paste from earlier `EXPLAIN` files
  unless labelled with their own source.
- Do not modify the harness except to fix a defect found while running; if you do, say why.
- Do not touch Phase 5 web files or `package-lock.json`.
- Do not commit; leave changes in the working tree.

## Report

Write `.superpowers/sdd/phase6-benchmarks/reports/task-2-report.md`: commands run, artifact
paths, headline table, repeatability observation, concerns.

## Gates

`npm run lint && npm run format:check && npm run typecheck && npm test && npm run build && npm run schema:check && npm audit --omit=dev --audit-level=high`
