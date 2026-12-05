# Query patterns reference

All statements below are what `apps/api/src/repositories/` will run: parameterized, `deleted_at IS NULL`
scoped, and inside a transaction that has called `SELECT set_config('app.current_user_id', $1, true)`.
RLS enforces tenant isolation automatically; the `organization_id` filters below are
belt-and-suspenders for index use, not the security boundary.

> **Overdue definition (ADR 0015):** `due_date < org_today AND completed_at IS NULL`.
> `org_today` is `(now() AT TIME ZONE org.timezone)::date`, resolved by calling
> `app.org_today($orgId)` once before the query and passing the result as `:today`.
> A completed-but-past-due task is not overdue.

---

## Board column — keyset pagination

```sql
-- Page 1
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id    = :p
  AND t.status_id     = :s
  AND t.deleted_at IS NULL
ORDER BY t.position, t.id
LIMIT :first;              -- first ≤ 100; fetch one extra to compute hasNextPage

-- Page N (cursor decoded to :pos, :id)
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id    = :p
  AND t.status_id     = :s
  AND t.deleted_at IS NULL
  AND (t.position, t.id) > (:pos, :id)
ORDER BY t.position, t.id
LIMIT :first;
```

Index used: `tasks_column_position_uq (project_id, status_id, position COLLATE "C")`.
No per-query `COLLATE "C"` needed; the column declares it. Incremental sort on the
pre-sorted `position` key, then `id` tiebreak. MEASURED timings (pm_bench, 100k-task column,
`postgres:18.7-alpine`, this machine, 2026-12-05):
page 1 cold 14.8 ms / warm 0.33 ms; SubPlan membership `loops=1`.

---

## My overdue tasks (cross-org)

`:today` is resolved before the query: `SELECT app.org_today($orgId)::text`.
For cross-org queries, the repository either uses the caller's primary org's timezone
or makes one per-org pass. Passing today as a bind parameter avoids a per-row correlated
subquery (SubPlan `loops=N` → `loops=1`).

```sql
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
WHERE t.deleted_at    IS NULL
  AND t.completed_at  IS NULL
  AND t.assignee_id   = app.current_user_id()
  AND t.due_date      IS NOT NULL
  AND t.due_date      < :today        -- :today = app.org_today($orgId), bound before query
ORDER BY t.due_date, t.id
LIMIT :first;
```

Index used: `tasks_assignee_due_idx (org, assignee, due_date)` partial
(`deleted_at IS NULL AND assignee_id IS NOT NULL AND completed_at IS NULL`).
Bitmap scan on 15,893 matching rows → top-N sort → 9.5 ms (MEASURED, pm_bench, with
15 k assignee matches, today as a constant).

**Cross-org at a timezone boundary:** two orgs in different timezones at a date boundary
disagree on "today". The repository calls `app.org_today($orgId)` per org. Test:
`tests/phase2-amendments.test.ts` → `uses per-org timezone`.

---

## `taskSummary`

One index-only pass per aggregate over `tasks_summary_idx (org, project) INCLUDE (status, priority, assignee, due)`:

```sql
SELECT status_id, count(*)   FROM tasks WHERE project_id = :p AND deleted_at IS NULL GROUP BY status_id;
SELECT priority,  count(*)   FROM tasks WHERE project_id = :p AND deleted_at IS NULL GROUP BY priority;
SELECT assignee_id, count(*) FROM tasks WHERE project_id = :p AND deleted_at IS NULL GROUP BY assignee_id;
SELECT count(*) FROM tasks   WHERE project_id = :p AND deleted_at IS NULL
  AND due_date IS NOT NULL AND completed_at IS NULL AND due_date < :today;
SELECT count(*) FROM tasks   WHERE project_id = :p AND deleted_at IS NULL;
```

MEASURED timings (pm_bench, 100k-task project): 23–47 ms index-only;
the overdue count at 100k does a Seq Scan (47 ms) because one project holds 40% of the
table — the same expected planner behaviour as Phase 2 at 240k.

---

## Activity feed

Keyset over `activity_task_idx (org, task_id, created_at DESC, id DESC)`:

```sql
SELECT a.id, a.action, a.field, a.old_value, a.new_value, a.created_at
FROM activity_log a
WHERE a.organization_id IN (SELECT app.current_org_ids())
  AND a.task_id = :taskId
  AND (a.created_at, a.id) < (:lastCreated, :lastId)
ORDER BY a.created_at DESC, a.id DESC
LIMIT :first;
```

MEASURED 1.5 ms (pm_bench). `task` may be NULL when the task was hard-deleted (ADR 0014).

---

## Plain task fetch

```sql
SELECT * FROM tasks
WHERE id = :id
  AND organization_id IN (SELECT app.current_org_ids());
```

Index used: `tasks_pkey`. MEASURED 0.29 ms (pm_bench).

---

## Why `organization_id IN (SELECT app.current_org_ids())` and not RLS alone

RLS applies `app.current_org_ids()` as a hashed SubPlan with `loops=1`; the explicit filter
in the query is belt-and-suspenders for index pushdown on the `tasks_summary_idx` leading
key `(organization_id, project_id)`. Without it, the planner can't narrow the index scan to
this org's rows early. With it, the summary scans remain index-only.
