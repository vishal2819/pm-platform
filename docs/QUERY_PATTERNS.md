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

## My overdue tasks — single org (bind parameter)

`:today` is resolved before the query: `SELECT app.org_today($orgId)::text`.
Passing today as a bind parameter avoids a per-row correlated subquery
(SubPlan `loops=N` → `loops=1`).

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

---

## My overdue tasks — cross-org (CTE over organization_settings)

For cross-org queries (my-overdue-across-projects, cross-org taskSummary), compute
`org_today` once per organization via a CTE joined to `organization_settings`, not per row.
This avoids the 508 ms correlated-subquery anti-pattern and correctly handles timezone
boundaries where two orgs disagree on "today".

```sql
WITH org_today AS (
  SELECT os.organization_id,
         (now() AT TIME ZONE COALESCE(os.timezone, 'UTC'))::date AS today
  FROM organization_settings os
  WHERE os.organization_id IN (SELECT * FROM app.current_org_ids())
)
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
JOIN org_today ot ON ot.organization_id = t.organization_id
WHERE t.deleted_at    IS NULL
  AND t.completed_at  IS NULL
  AND t.assignee_id   = app.current_user_id()
  AND t.due_date      IS NOT NULL
  AND t.due_date      < ot.today
ORDER BY t.due_date, t.id
LIMIT :first;
```

Index used: `tasks_assignee_due_idx (org, assignee, due_date)` partial.
The CTE produces 2–3 rows (one per org the user belongs to); the join converts the
`organization_id` filter to an index leading key, so each org is an independent index scan.
MEASURED on pm_bench (250k tasks, user in 2 orgs, 15,893 matching rows):

- Single-org bind-param form (using `current_date`): 21.2 ms
- CTE cross-org form (per-org timezone): 20.0 ms

**Cross-org at a timezone boundary:** two orgs 20 hours apart (UTC+14 / UTC-10) disagree on
the calendar date at server `now()`. The CTE computes `today` per org from
`organization_settings.timezone`. Test: `tests/phase3-amendments.test.ts` →
`two-org timezone boundary at fixed timestamp`.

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

---

## Search contract — ILIKE with trigram index

The `search` filter (title case-insensitive search) is implemented as:

```sql
WHERE t.title ILIKE :pattern   -- :pattern = '%' || :term || '%', term is 2–100 chars, % _ \ escaped
```

Index used: `tasks_title_trgm_idx` (GIN with `pg_trgm`).

- The term is trimmed, 2–100 chars. `%`, `_`, `\` are escaped before building the pattern.
- Planner uses the GIN index with `SET enable_seqscan = off` (test in `phase3-amendments.test.ts`).
- `ILIKE` is the contract; `lower(title) LIKE ...` is not used (avoids function call on indexed column).

---

## `org_today` — invoker rights (SEC-2 fix)

`app.org_today(p_organization_id uuid)` is now an **invoker-rights** function (`LANGUAGE sql STABLE`, no `SECURITY DEFINER`).

- It reads `organization_settings` under RLS (SELECT policy = any member).
- A cross-tenant call by a non-member → RLS returns 0 rows → `COALESCE(..., 'UTC')` falls back to UTC.
- This prevents timezone leakage: a user in Org A cannot query Org B's timezone via `org_today(OrgB)`.
- Test: `tests/phase3-amendments.test.ts` → `org_today invoker rights`.
