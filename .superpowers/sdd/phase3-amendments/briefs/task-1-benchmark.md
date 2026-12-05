# Task 1 — Benchmark measurement (B: taskSummary per-aggregate + tasks_overdue_idx decision)

**Context**: pm_bench DB already has 249,949 tasks across 27 orgs / 152 projects, with a 100k-task project (40%). Need per-aggregate measurements for the 100k project AND a ~600-task project in the same table. Test the proposed `tasks_overdue_idx` before/after. Only add the index if it measurably helps.

**Requirements**:

1. `VACUUM ANALYZE` pm_bench before measuring (planner stats must be current).
2. Measure each taskSummary aggregate individually (status, priority, assignee, overdue) for:
   - Project `01a245f1-e31e-7ed6-aa14-8fb3629b1f64` (100k tasks, the largest)
   - A ~600-task project — if none exists, CREATE one in org `01a245f1-e30f-7fa8-801c-443ce8f5eb01` (acme-bench) and insert ~600 tasks, then ANALYZE. Record its project_id.
3. For each aggregate on each project: run `EXPLAIN (ANALYZE, BUFFERS)` as `pm_app` with `set_config('app.current_user_id', <owner-of-that-org>, true)` inside a transaction. Save full plans + exact commands to `docs/benchmarks/explain/bench3-*.sql/.out.txt`.
4. Test the candidate index:
   ```
   CREATE INDEX tasks_overdue_idx
     ON tasks (organization_id, project_id, due_date)
     WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL;
   ```
   Run before/after plans for the overdue aggregate on both projects. Record.
5. Decision: does the index cut the overdue aggregate from seq scan to index/bitmap scan with lower buffers/time? If yes → add to migration 0004. If no → do not add, document the finding.
6. Report: per-aggregate timings (ms), buffers, scan type, index used. Note the 100k project's exact task count, the ~600 project's exact count, and whether the index helped.

**Deliverables**:

- `docs/benchmarks/explain/bench3-measurement.sql` (the exact commands)
- `docs/benchmarks/explain/bench3-measurement.out.txt` (raw output)
- `docs/benchmarks/explain/bench3-overdue-index-before.sql/.out.txt` (if tested separately)
- `docs/benchmarks/explain/bench3-overdue-index-after.sql/.out.txt`
- A decision note in the ledger entry.

**Global constraints**: Postgres 18.7-alpine, `pm_app` user, RLS active, transaction with `set_config(..., true)`. All numbers are MEASURED (label with command used).
