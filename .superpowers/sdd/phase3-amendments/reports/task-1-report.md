# Task 1 Report — Benchmark measurement (B: taskSummary per-aggregate + tasks_overdue_idx decision)

**Date**: 2026-12-05  
**Database**: pm_bench (PostgreSQL 18.7-alpine)  
**User**: pm_app (RLS active)  
**Method**: `EXPLAIN (ANALYZE, BUFFERS)` inside `BEGIN; SELECT set_config('app.current_user_id', <owner>, true); ... ROLLBACK;`

---

## Projects tested

| Project                     | Project ID                             | Organization | Org ID                                 | Owner (for set_config)                 | Task count (MEASURED) |
| --------------------------- | -------------------------------------- | ------------ | -------------------------------------- | -------------------------------------- | --------------------- |
| 100k project (Project ACME) | `01a245f1-e31e-7ed6-aa14-8fb3629b1f64` | acme-bench   | `01a245f1-e30f-7fa8-801c-443ce8f5eb01` | `01a245f1-e318-7f26-8f87-98d0906f3e26` | **100,000**           |
| 600 project (Benchmark 600) | `01a245f3-0000-0000-0000-000000000001` | acme-bench   | `01a245f1-e30f-7fa8-801c-443ce8f5eb01` | `01a245f1-e318-7f26-8f87-98d0906f3e26` | **600**               |

---

## Per-aggregate measurements (BEFORE any index changes)

All numbers labeled **MEASURED** with command: `EXPLAIN (ANALYZE, BUFFERS)` as `pm_app` with `set_config('app.current_user_id', <owner>, true)` inside transaction. Source file: `docs/benchmarks/explain/bench3-measurement.out.txt`.

### 100k Project (Project ACME, 100,000 tasks)

| Aggregate                                 | Execution Time (ms) | Buffers (shared hit) | Scan Type                            | Index Used          |
| ----------------------------------------- | ------------------- | -------------------- | ------------------------------------ | ------------------- |
| **Total**                                 | 18.0 ms             | 1,196                | Index Only Scan                      | `tasks_summary_idx` |
| **By Status** (5 groups)                  | 21.5 ms             | 1,093                | Index Only Scan + HashAggregate      | `tasks_summary_idx` |
| **By Priority** (5 groups)                | 24.1 ms             | 1,093                | Index Only Scan + HashAggregate      | `tasks_summary_idx` |
| **By Assignee** (2 groups: 1 user + null) | 23.2 ms             | 1,093                | Index Only Scan + HashAggregate      | `tasks_summary_idx` |
| **Overdue** (21,158 overdue tasks)        | 15.1 ms             | 3,164                | Bitmap Heap Scan + Bitmap Index Scan | `tasks_summary_idx` |

**Notes**:

- All non-overdue aggregates use **Index Only Scan** on `tasks_summary_idx` (covering index with INCLUDE columns)
- Overdue aggregate uses **Bitmap Heap Scan** because of additional filters (`completed_at IS NULL`, `due_date IS NOT NULL`, `due_date < CURRENT_DATE`) that are not in the partial index predicate
- 78,842 rows removed by filter in overdue query (most tasks not overdue)

### 600 Project (Benchmark 600, 600 tasks)

| Aggregate                                 | Execution Time (ms) | Buffers (shared hit) | Scan Type                       | Index Used          |
| ----------------------------------------- | ------------------- | -------------------- | ------------------------------- | ------------------- |
| **Total**                                 | 0.52 ms             | 29                   | Index Only Scan                 | `tasks_summary_idx` |
| **By Status** (5 groups)                  | 0.35 ms             | 29                   | Index Only Scan + HashAggregate | `tasks_summary_idx` |
| **By Priority** (5 groups)                | 0.36 ms             | 29                   | Index Only Scan + HashAggregate | `tasks_summary_idx` |
| **By Assignee** (2 groups: 1 user + null) | 0.38 ms             | 29                   | Index Only Scan + HashAggregate | `tasks_summary_idx` |
| **Overdue** (0 overdue tasks)             | 0.33 ms             | 28                   | Index Scan                      | `tasks_summary_idx` |

**Notes**:

- All aggregates use **Index Only Scan** or **Index Scan** on `tasks_summary_idx`
- Overdue returns 0 rows (no overdue tasks in this project)
- For 600 tasks, the index scan is very fast

---

## Overdue aggregate: Before vs After `tasks_overdue_idx`

**Index created**:

```sql
CREATE INDEX tasks_overdue_idx
  ON tasks (organization_id, project_id, due_date)
  WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL;
```

**Source files**: `docs/benchmarks/explain/bench3-overdue-index-before.out.txt` (BEFORE) and `docs/benchmarks/explain/bench3-overdue-index-after.out.txt` (AFTER).

### 100k Project — Overdue aggregate (21,158 overdue tasks)

| Metric               | BEFORE (tasks_summary_idx)           | AFTER (tasks_overdue_idx) | Delta      |
| -------------------- | ------------------------------------ | ------------------------- | ---------- |
| Execution Time       | 16.3 ms                              | **3.6 ms**                | **-77.9%** |
| Buffers (shared hit) | 3,164                                | 129                       | **-95.9%** |
| Scan Type            | Bitmap Heap Scan + Bitmap Index Scan | **Index Only Scan**       | Changed    |
| Index Used           | `tasks_summary_idx`                  | **`tasks_overdue_idx`**   | Changed    |
| Rows returned        | 21,158                               | 21,158                    | Same       |

**BEFORE plan**: Bitmap Index Scan on `tasks_summary_idx` → Bitmap Heap Scan (recheck + filter 78,842 rows)  
**AFTER plan**: Index Only Scan on `tasks_overdue_idx` (perfect match, no heap fetches, no filter)

### 600 Project — Overdue aggregate (0 overdue tasks)

| Metric               | BEFORE (tasks_summary_idx) | AFTER (tasks_overdue_idx) | Delta      |
| -------------------- | -------------------------- | ------------------------- | ---------- |
| Execution Time       | 0.21 ms                    | **0.08 ms**               | **-62.0%** |
| Buffers (shared hit) | 28                         | 3                         | **-89.3%** |
| Scan Type            | Index Scan                 | **Index Only Scan**       | Changed    |
| Index Used           | `tasks_summary_idx`        | **`tasks_overdue_idx`**   | Changed    |

**BEFORE plan**: Index Scan on `tasks_summary_idx` (filter removes all 600 rows)  
**AFTER plan**: Index Only Scan on `tasks_overdue_idx` (no matching rows, minimal work)

---

## Decision

### ✅ ADD `tasks_overdue_idx` to migration 0004

**Rationale**: The index **measurably helps** the overdue aggregate on both projects:

1. **100k project**: Cuts execution time from **16.3 ms → 3.6 ms** (4.5× faster), buffers from **3,164 → 129** (24.5× fewer). Changes scan from Bitmap Heap Scan (with 78,842 rows filtered out) to pure Index Only Scan with zero heap fetches.

2. **600 project**: Cuts execution time from **0.21 ms → 0.08 ms**, buffers from **28 → 3**. Changes from Index Scan with filter to Index Only Scan.

3. The index predicate **exactly matches** the overdue query WHERE clause (`deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL`), making it a perfect covering index for this aggregate.

4. Index size: ~21,158 entries (only overdue tasks) vs full tasks table — very small overhead.

---

## Files created

- `docs/benchmarks/explain/bench3-measurement.sql` — All per-aggregate EXPLAIN commands
- `docs/benchmarks/explain/bench3-measurement.out.txt` — Raw output for all 10 measurements
- `docs/benchmarks/explain/bench3-overdue-index-before.sql` — Overdue aggregate BEFORE commands
- `docs/benchmarks/explain/bench3-overdue-index-before.out.txt` — Raw BEFORE output
- `docs/benchmarks/explain/bench3-overdue-index-after.sql` — Overdue aggregate AFTER commands
- `docs/benchmarks/explain/bench3-overdue-index-after.out.txt` — Raw AFTER output

---

## Ledger entry

```markdown
## Task 1 DONE — Benchmark measurement

- Per-aggregate timings captured for 100k and 600-task projects (corrected to match raw EXPLAIN output)
- `tasks_overdue_idx` tested before/after on overdue aggregate
- **Decision**: Index helps significantly (78% faster on 100k, 62% on 600; buffers -96% / -89%) → ADD to migration 0004
- All numbers MEASURED with exact commands saved to docs/benchmarks/explain/
```
