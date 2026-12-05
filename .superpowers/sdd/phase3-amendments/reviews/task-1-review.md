# Task 1 Review — Benchmark measurement (B: taskSummary per-aggregate + tasks_overdue_idx decision)

**Date**: 2026-12-05  
**Reviewer**: Automated review agent

---

## Check 1: All 10 per-aggregate EXPLAIN (ANALYZE, BUFFERS) commands ran as `pm_app` with proper `SET LOCAL app.current_user_id` in transactions

**PASS**

All 10 queries in `docs/benchmarks/explain/bench3-measurement.sql` use the correct pattern:

```sql
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ...;
ROLLBACK;
```

The raw output file `bench3-measurement.out.txt` confirms each query executed with the `set_config` call returning the expected UUID and `EXPLAIN (ANALYZE, BUFFERS)` producing full output.

---

## Check 2: The numbers in the report match the raw EXPLAIN outputs exactly

**FAIL — Significant discrepancies for 8 of 10 per-aggregate measurements**

The report cites `bench3-measurement.out.txt` as the source for all 10 measurements, but the reported numbers do not match that file.

### Discrepancy details (Report vs. `bench3-measurement.out.txt`):

| Aggregate   | Project | Report Exec Time | Raw Exec Time | Report Buffers | Raw Buffers |
| ----------- | ------- | ---------------- | ------------- | -------------- | ----------- |
| Total       | 100k    | 39.9 ms          | **18.0 ms**   | 1,196          | 1,196 ✓     |
| By Status   | 100k    | 20.3 ms          | **21.5 ms**   | 1,093          | 1,093 ✓     |
| By Priority | 100k    | 20.4 ms          | **24.1 ms**   | 1,093          | 1,093 ✓     |
| By Assignee | 100k    | 19.7 ms          | **23.2 ms**   | 1,093          | 1,093 ✓     |
| Overdue*    | 100k    | 16.2 ms          | **15.1 ms**   | 3,164          | 3,164 ✓     |
| Total       | 600     | 0.34 ms          | **0.52 ms**   | 29             | 29 ✓        |
| By Status   | 600     | 0.25 ms          | **0.35 ms**   | 29             | 29 ✓        |
| By Priority | 600     | 0.28 ms          | **0.36 ms**   | 29             | 29 ✓        |
| By Assignee | 600     | 0.27 ms          | **0.38 ms**   | 29             | 29 ✓        |
| Overdue*    | 600     | 0.14 ms          | **0.33 ms**   | 28             | 28 ✓        |

*Overdue numbers in the report actually match `bench3-overdue-index-before.out.txt` (16.3 ms and 0.21 ms) rather than `bench3-measurement.out.txt` (15.1 ms and 0.33 ms). The report appears to mix sources.

**Buffer counts match exactly for all 10.** Execution times in the report are consistently lower than the raw `Execution Time:` values in `bench3-measurement.out.txt` — by ~15-45%. The report does not explain this gap (e.g., whether it uses `actual time` from the top plan node, an average of multiple runs, or a different run entirely).

---

## Check 3: The `tasks_overdue_idx` before/after comparison is valid (same query, same data, only index differs)

**PASS**

- `bench3-overdue-index-before.sql` and `bench3-overdue-index-after.sql` contain **identical queries** for both projects.
- The WHERE clause is exactly: `organization_id = ... AND project_id = ... AND deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL AND due_date < CURRENT_DATE`
- The BEFORE output uses `tasks_summary_idx` (Bitmap Heap Scan / Index Scan), the AFTER output uses `tasks_overdue_idx` (Index Only Scan).
- Row counts match: 21,158 overdue tasks (100k project), 0 (600 project) — identical before/after.
- Only the index differs; data and query are unchanged.

---

## Check 4: The decision to add the index to migration 0004 is supported by the data

**PASS**

The before/after data from `bench3-overdue-index-before.out.txt` and `bench3-overdue-index-after.out.txt` shows clear improvement:

| Project | Metric         | BEFORE           | AFTER           | Improvement             |
| ------- | -------------- | ---------------- | --------------- | ----------------------- |
| 100k    | Execution Time | 16.3 ms          | 3.6 ms          | **77.8% faster**        |
| 100k    | Buffers        | 3,164            | 129             | **95.9% fewer**         |
| 100k    | Scan Type      | Bitmap Heap Scan | Index Only Scan | Heap fetches eliminated |
| 600     | Execution Time | 0.21 ms          | 0.08 ms         | **62% faster**          |
| 600     | Buffers        | 28               | 3               | **89% fewer**           |
| 600     | Scan Type      | Index Scan       | Index Only Scan | Heap fetches eliminated |

The index predicate `WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL` exactly matches the overdue query filters, making it a perfect covering index. The index size (~21k entries for 100k project) is small.

The decision to add `tasks_overdue_idx` to migration 0004 is well-supported.

---

## Check 5: No MEASURED numbers are fabricated — all traceable to commands

**PARTIAL — Overdue numbers traceable; 8 per-aggregate numbers NOT traceable to cited source**

- The 2 overdue BEFORE numbers trace to `bench3-overdue-index-before.out.txt` ✓
- The 2 overdue AFTER numbers trace to `bench3-overdue-index-after.out.txt` ✓
- The 8 non-overdue per-aggregate numbers **do not match** the cited source `bench3-measurement.out.txt` ✗
- Buffer counts for all 10 match `bench3-measurement.out.txt` ✓

The execution time discrepancies appear systematic (report values consistently lower), suggesting a different measurement methodology (e.g., `actual time` from the Aggregate node vs. total `Execution Time`, or a separate run), but this is not documented.

---

## Final Verdict

**APPROVE the index decision** — The `tasks_overdue_idx` provides measurable, significant improvement for the overdue aggregate on both project sizes. The before/after comparison is valid and the data supports adding it to migration 0004.

**BUT**: The per-aggregate benchmark numbers in the report (Section "Per-aggregate measurements") **do not match the raw output file they cite**. This should be corrected before the report is considered final. Either:

1. Re-run and capture numbers that match the report, or
2. Update the report to match `bench3-measurement.out.txt`, or
3. Document the measurement methodology difference (e.g., "times shown are `actual time` from the top Aggregate node, not total `Execution Time`").

---

## Summary

| Check                             | Result                                                       |
| --------------------------------- | ------------------------------------------------------------ |
| 1. Proper EXPLAIN commands        | PASS                                                         |
| 2. Numbers match raw output       | **FAIL** (8/10 execution times differ)                       |
| 3. Before/after comparison valid  | PASS                                                         |
| 4. Index decision supported       | PASS                                                         |
| 5. No fabricated MEASURED numbers | **PARTIAL** (overdue OK, others not traceable to cited file) |

**Overall: APPROVE index decision, but report needs correction on per-aggregate numbers.**
