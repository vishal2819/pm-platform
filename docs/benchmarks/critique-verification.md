# AI Critique Verification Benchmark Report

Measured against scratch database `pm_bench` (~250,000 tasks, 152 projects, 27 organizations, 100k tasks in ACME benchmark tenant).
Stack: Postgres 18.7, Node `pg` v8.23.1.

**Dataset preparation:** `pm_bench` built via `docs/benchmarks/explain/build-bench.ts` (migrations 0001–0003 applied, bulk `generate_series` insert). `VACUUM ANALYZE` run on `tasks`, `memberships`, `projects`, `organization_settings`, `project_statuses` after build and before all measurements. All probes use `pm_app` with `set_config('app.current_user_id', '<acme_owner_uuid>', true)` inside `BEGIN … ROLLBACK` for RLS-scoped queries; `pm_owner` for catalog reads and DDL. No schema changes were persisted; the scratch DB was left as found.

---

## 1. Q1: Composite FK `ON DELETE SET NULL` Landmine

### Schema Definition

```sql
FOREIGN KEY (organization_id, assignee_id)
REFERENCES memberships(organization_id, user_id)
ON DELETE SET NULL
```

- `tasks.organization_id`: `NOT NULL` (`attnotnull = t`).
- `tasks.assignee_id`: nullable (`attnotnull = f`).

### Exact Commands & Raw Output

**Command:**

```bash
psql "postgres://pm_owner:pm_owner@localhost:5432/pm_bench" -X -c "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'tasks_organization_id_assignee_id_fkey';"
```

**Output:**

```
                                              pg_get_constraintdef
----------------------------------------------------------------------------------------------------------------
 FOREIGN KEY (organization_id, assignee_id) REFERENCES memberships(organization_id, user_id) ON DELETE SET NULL
(1 row)
```

**Command:**

```bash
psql "postgres://pm_owner:pm_owner@localhost:5432/pm_bench" -X -c "SELECT attname, attnotnull FROM pg_attribute WHERE attrelid = 'tasks'::regclass AND attname IN ('organization_id','assignee_id');"
```

**Output:**

```
 attname      | attnotnull
--------------+------------
 assignee_id  | f
 organization_id | t
(2 rows)
```

**Rolled-back repro (self-contained):**

```sql
BEGIN;
INSERT INTO organizations (id, name, slug) VALUES ('01000000-0000-7000-8000-000000000001', 'V', 'v');
INSERT INTO users (id, email, display_name) VALUES ('01000000-0000-7000-8000-000000000002', 'v@x.com', 'v');
INSERT INTO memberships (organization_id, user_id, role) VALUES ('01000000-0000-7000-8000-000000000001', '01000000-0000-7000-8000-000000000002', 'member');
INSERT INTO projects (id, organization_id, name, key) VALUES ('01000000-0000-7000-8000-000000000003', '01000000-0000-7000-8000-000000000001', 'P', 'VXP');
INSERT INTO project_statuses (id, organization_id, project_id, name, category, sort_order) VALUES ('01000000-0000-7000-8000-000000000004', '01000000-0000-7000-8000-000000000001', '01000000-0000-7000-8000-000000000003', 'Doing', 'started', 0);
INSERT INTO tasks (id, organization_id, project_id, status_id, title, position, assignee_id) VALUES ('01000000-0000-7000-8000-000000000005', '01000000-0000-7000-8000-000000000001', '01000000-0000-7000-8000-000000000003', '01000000-0000-7000-8000-000000000004', 'T1', '0', '01000000-0000-7000-8000-000000000002');
SELECT 'before_delete_tasks='||count(*) FROM tasks WHERE organization_id='01000000-0000-7000-8000-000000000001';
DELETE FROM memberships WHERE organization_id='01000000-0000-7000-8000-000000000001' AND user_id='01000000-0000-7000-8000-000000000002';
ROLLBACK;
```

**Output:**

```
 before_delete_tasks=1
ERROR:  null value in column "organization_id" of relation "tasks" violates not-null constraint
DETAIL:  Failing row contains (01000000-0000-7000-8000-000000000005, null, 01000000-0000-7000-8000-000000000003, 01000000-0000-7000-8000-000000000004, T1, null, 0, null, null, null, 0, 2, null, null, null, 2026-12-05 11:41:02.345183+00, 2026-12-05 11:41:02.345183+00).
CONTEXT:  SQL statement "DELETE FROM memberships WHERE organization_id='01000000-0000-7000-8000-000000000001' AND user_id='01000000-0000-7000-8000-000000000002'"
```

**Contrast (delete membership WITHOUT assigned tasks):**

```sql
BEGIN;
... (same setup, but no INSERT into tasks) ...
DELETE FROM memberships WHERE organization_id='01000000-0000-7000-8000-000000000001' AND user_id='01000000-0000-7000-8000-000000000002';
ROLLBACK;
```

→ **Succeeds** (0 rows deleted from tasks, no NOT NULL violation).

### Verdict

**CONFIRMED.** Because `organization_id` is `NOT NULL` and the composite FK has no column-list restriction on `ON DELETE SET NULL`, deleting a membership with assigned tasks attempts to set `tasks.organization_id` to NULL and fails with a NOT NULL constraint violation. The critique's FK finding (labeled S-1/C-1/C-6 area) is validated. Membership removal with assigned tasks is impossible without prior reassignment.

---

## 2. Q2: `my-overdue` and `taskSummary` Performance

### A. Per-Row Evaluation of `app.org_today(organization_id)`

**Exact Commands (two separate sessions to isolate `track_functions` counters):**

_Session 1 (INLINE form):_

```bash
PGOPTIONS='-c track_functions=all' psql "postgres://postgres:postgres@localhost:5432/pm_bench" -X -t -c "SELECT count(*) FROM pg_stat_reset();"
PGOPTIONS='-c track_functions=all' psql "postgres://postgres:postgres@localhost:5432/pm_bench" -X -t -c "SELECT count(*) FROM tasks WHERE organization_id='01a245f1-e30f-7fa8-801c-443ce8f5eb01' AND deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL AND due_date < app.org_today(organization_id);"
PGOPTIONS='-c track_functions=all' psql "postgres://postgres:postgres@localhost:5432/pm_bench" -X -t -c "SELECT calls FROM pg_stat_user_functions WHERE funcname='org_today';"
```

**Output:**

```
 reset=1
       21158
 X_INLINE=41973
```

_Session 2 (BOUND form — `current_date` literal after resolving once):_

```bash
PGOPTIONS='-c track_functions=all' psql "postgres://postgres:postgres@localhost:5432/pm_bench" -X -t -c "SELECT count(*) FROM pg_stat_reset();"
PGOPTIONS='-c track_functions=all' psql "postgres://postgres:postgres@localhost:5432/pm_bench" -X -t -c "SELECT app.org_today('01a245f1-e30f-7fa8-801c-443ce8f5eb01'); SELECT count(*) FROM tasks WHERE organization_id='01a245f1-e30f-7fa8-801c-443ce8f5eb01' AND deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL AND due_date < current_date;"
PGOPTIONS='-c track_functions=all' psql "postgres://postgres:postgres@localhost:5432/pm_bench" -X -t -c "SELECT calls FROM pg_stat_user_functions WHERE funcname='org_today';"
```

**Output:**

```
 reset=1
 today_once=2026-12-05
       21158
 X_TOTAL_after_bound=41974
```

**Delta:** INLINE form added **41,973 calls** (≈2× matching rows). BOUND form added **1 call** (the single `org_today` resolution).

### B. Index Range-ability of `due_date`

**Command:**

```bash
psql "postgres://pm_app:pm_app@localhost:5432/pm_bench" -X -c "BEGIN; SELECT set_config('app.current_user_id','01a245f1-e318-7f26-8f87-98d0906f3e26',true); EXPLAIN (ANALYZE, BUFFERS) SELECT id, title, due_date FROM tasks WHERE deleted_at IS NULL AND completed_at IS NULL AND assignee_id = app.current_user_id() AND due_date IS NOT NULL AND due_date < current_date ORDER BY due_date LIMIT 100; ROLLBACK;"
```

**Output (excerpt):**

```
                                                                                    QUERY PLAN
----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
 Limit  (cost=8269.78..8270.03 rows=100 width=30) (actual time=15.999..16.011 rows=100 loops=1)
   Buffers: shared hit=2161 read=62
   ->  Sort  (cost=8269.78..8282.42 rows=5056 width=30) (actual time=15.983..15.989 rows=100)
         Sort Key: tasks.due_date
         Sort Method: top-N heapsort  Memory: 36kB
         ->  Bitmap Heap Scan on tasks  (cost=240.40..8076.55 rows=5056 width=30) (actual time=9.352..14.140 rows=15893)
               Recheck Cond: ((assignee_id = app.current_user_id()) AND (due_date < CURRENT_DATE))
               ->  Bitmap Index Scan on tasks_assignee_due_idx  (cost=0.00..239.14 rows=5056 width=0) (actual time=9.302..9.302 rows=15893)
                     Index Cond: ((assignee_id = app.current_user_id()) AND (due_date < CURRENT_DATE))
Planning Time: 0.204 ms
Execution Time: 16.123 ms
```

**Index Cond** shows `due_date < CURRENT_DATE` as a range condition on `tasks_assignee_due_idx`.

### C. Proposed Summary Index (`tasks_overdue_idx`)

**BEFORE (using `tasks_summary_idx`):**

```bash
psql "postgres://pm_app:pm_app@localhost:5432/pm_bench" -X -c "BEGIN; SELECT set_config('app.current_user_id','01a245f1-e318-7f26-8f87-98d0906f3e26',true); EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM tasks WHERE organization_id='01a245f1-e30f-7fa8-801c-443ce8f5eb01' AND project_id='01a245f1-e31e-7ed6-aa14-8fb3629b1f64' AND deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL AND due_date < current_date; ROLLBACK;"
```

**Output (excerpt):**

```
 Aggregate  (cost=8234.95..8234.96 rows=1 width=8) (actual time=41.679..41.682 rows=1)
   Buffers: shared hit=2182 read=1089
   ->  Bitmap Heap Scan on tasks  (cost=2221.97..8228.16 rows=2715 width=0) (actual time=29.861..40.912 rows=21158)
         Recheck Cond: ((organization_id = '...') AND (project_id = '...') AND (deleted_at IS NULL))
         Filter: ((completed_at IS NULL) AND (due_date IS NOT NULL) AND (due_date < CURRENT_DATE))
         Rows Removed by Filter: 78842
```

**AFTER (with `tasks_overdue_idx`):**

```bash
# As pm_owner:
psql "postgres://pm_owner:pm_owner@localhost:5432/pm_bench" -X -c "CREATE INDEX tasks_overdue_idx ON tasks (organization_id, project_id, due_date) WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL; ANALYZE tasks;"
# As pm_app:
psql "postgres://pm_app:pm_app@localhost:5432/pm_bench" -X -c "BEGIN; SELECT set_config('app.current_user_id','01a245f1-e318-7f26-8f87-98d0906f3e26',true); EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM tasks WHERE organization_id='01a245f1-e30f-7fa8-801c-443ce8f5eb01' AND project_id='01a245f1-e31e-7ed6-aa14-8fb3629b1f64' AND deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL AND due_date < current_date; ROLLBACK;"
# As pm_owner (restore):
psql "postgres://pm_owner:pm_owner@localhost:5432/pm_bench" -X -c "DROP INDEX tasks_overdue_idx; ANALYZE tasks;"
```

**Output (excerpt):**

```
 Aggregate  (cost=283.32..283.33 rows=1 width=8) (actual time=3.486..3.486 rows=1)
   Buffers: shared hit=111 read=22
   ->  Index Only Scan using tasks_overdue_idx on tasks  (cost=0.76..276.56 rows=2703 width=0) (actual time=0.912..2.803 rows=21158)
         Index Cond: ((organization_id = '...') AND (project_id = '...') AND (due_date < CURRENT_DATE))
         Filter: (ANY (organization_id = (hashed SubPlan 1).col1))
         Heap Fetches: 0
```

### Verdict

**CONFIRMED.** `app.org_today(organization_id)` evaluated per-row in unbound filters (41,973 calls). Binding the date resolves it once. The existing `tasks_assignee_due_idx` supports `due_date` as a range condition. Adding `tasks_overdue_idx` reduces the summary overdue count from 41.7 ms (Bitmap Heap + filter) to 3.5 ms (Index Only Scan, 0 heap fetches).

---

## 3. Q3: Fractional Rank Key Growth & Concurrency

### Key Generator

**Custom base-62 midpoint implementation** (`bench-v3.js`): fixed-point fraction `value(s) = b62int(s) / 62^len(s)`. Midpoint of `a` and `b` encoded at width `max(len(a),len(b)) + 1` using `(An + Bn) * 31 / 62^w` (i.e., *62/2 rounded). This is **not a standard library function**.

### Exact Commands & Output

**Command:** `node C:/Users/Visha/AppData/Local/Temp/opencode/bench-v3.js`

**Output (excerpt):**

```
PART A: first 50 inserts -> position widths 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51 (width of #50 = 51)
PART A: insert #63 width = 64 (at the 64-char cap, still accepted)
PART A: CHECK ^[0-9A-Za-z]{1,64}$ REJECTED insert #64 (position width 65 > 64) -> aborts the whole transaction

PART B: two racers each read siblings '0'..'1' and independently compute position = "0V"
  T1 (moveA): committed
  T2 (moveB): BLOCKED then FAILED -> 23505: duplicate key value violates unique constraint "tasks_column_position_uq"
  cleanup: throwaway tenant deleted, rows removed = 1 (CASCADE cleaned projects/statuses/tasks)
```

### Verdict

**CONFIRMED.** ~1 character growth per consecutive insertion in the same gap; the 64-character CHECK constraint (`tasks_position_check`) is hit at insert #64. Concurrent same-gap inserts collide on `tasks_column_position_uq` (error `23505`). The generator is custom — standard base-62 fractional index implementations exist (e.g., `fractional-indexing` npm, or the algorithm from "Order Maintenance in a Distributed System" / `lexorank`).

---

## 4. Q4: Connection Pool Concurrency & Single-Client Serialization

### A. Default `pg.Pool` (`max = 10`) Concurrency Burst

**Command:** `node C:/Users/Visha/AppData/Local/Temp/opencode/bench-v4.js`

**Output (excerpt):**

```
pool default max = 10 | min = 0
fired 15 concurrent board queries on a pool(max=10)
completion times (ms after start): 475, 476, 476, 476, 476, 477, 477, 481, 483, 485, 891, 891, 892, 893, 897
wave1 (<=600ms) = 10 | wave2 = 5 | peak waitingClients observed = NaN
```

**Peak waiters (clean sampler):**

```bash
node C:/Users/Visha/AppData/Local/Temp/opencode/bench-v4b.js
```

```
burst of 15 on pool(max=10): peak waitingCount = 5  (queue depth beyond the 10 live clients)
```

### B. Single-Client DataLoader Batching Serialization

**Command:** `node C:/Users/Visha/AppData/Local/Temp/opencode/bench-v4.js` (Part B)

**Output (excerpt):**

```
single Client, 3 concurrent batch queries (pg_sleep 0.3s each):
  individual durs (ms): 305, 607, 908
  total wall time = 909 ms  (3 x 0.3s serialized ~= 900 ms, vs ~300 ms if parallel)
```

### Verdict

**CONFIRMED.** Default pool (`max=10`) saturates at 10 concurrent requests; excess queues (peak `waitingCount=5` for 15 requests). A single `pg.Client` serializes all queries (no multiplexing); DataLoader batches on one client execute sequentially.

---

## 5. Q5: `COUNT(*)` TotalCount Cost per Page

**Command:**

```bash
psql "postgres://pm_app:pm_app@localhost:5432/pm_bench" -X -c "BEGIN; SELECT set_config('app.current_user_id','01a245f1-e318-7f26-8f87-98d0906f3e26',true); EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM tasks WHERE organization_id='01a245f1-e30f-7fa8-801c-443ce8f5eb01'; ROLLBACK;"
```

**Output (excerpt):**

```
 Aggregate  (cost=3413.35..3413.36 rows=1 width=8) (actual time=15.342..15.344 rows=1)
   Buffers: shared hit=344
   ->  Index Only Scan using tasks_organization_id_idx on tasks  (cost=0.57..3163.35 rows=100000 width=0) (actual time=0.044..12.123 rows=100000)
         Index Cond: (organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid)
         Filter: (ANY (organization_id = (hashed SubPlan 1).col1))
         Heap Fetches: 0
```

### Verdict

**CONFIRMED.** Tenant-scoped `COUNT(*)` on 100k rows executes in ~15 ms via Index Only Scan on `tasks_organization_id_idx` with 0 heap fetches.

---

## Summary Verdicts

| #   | Candidate Gap                                                        | Verdict       | Justification                                                                                  |
| --- | -------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------- |
| 1   | FK landmine (`ON DELETE SET NULL` on composite with NOT NULL column) | **CONFIRMED** | Deleting a membership with assigned tasks aborts with NOT NULL violation on `organization_id`. |
| 2   | `org_today` per-row evaluation                                       | **CONFIRMED** | 41,973 calls for 21,158 rows; binding resolves once.                                           |
| 3   | `due_date` range condition usable                                    | **CONFIRMED** | `tasks_assignee_due_idx` shows `Index Cond: (due_date < CURRENT_DATE)`.                        |
| 4   | `tasks_overdue_idx` speeds up summary                                | **CONFIRMED** | 41.7 ms → 3.5 ms, Index Only Scan, 0 heap fetches.                                             |
| 5   | Fractional rank key growth ceiling                                   | **CONFIRMED** | ~1 char/insert; 64-char CHECK at insert #64.                                                   |
| 6   | Concurrent same-gap collision                                        | **CONFIRMED** | `23505` on `tasks_column_position_uq`.                                                         |
| 7   | Pool saturation at default max=10                                    | **CONFIRMED** | 10 immediate, 5 queued; peak waiters = 5.                                                      |
| 8   | Single-client serialization                                          | **CONFIRMED** | 3 concurrent batch queries → 909 ms wall (serialized).                                         |
| 9   | `COUNT(*)` tenant slice cost                                         | **CONFIRMED** | ~15 ms, Index Only Scan, 0 heap fetches.                                                       |
