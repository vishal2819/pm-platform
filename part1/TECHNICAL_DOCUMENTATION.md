# Part 1.2 — Technical Documentation

Inputs: `part1/schema.sql`, `part1/schema.graphql` and `docs/adr/`. EXPLAIN evidence in
`docs/benchmarks/explain/` (seeded `pm`, 2,400 tasks; `pm_bench` 249,949 tasks across
27 orgs / 152 projects, skewed distribution, `postgres:18.7-alpine` via Docker Compose,
this machine, 2026-12-05). Full query patterns in `docs/QUERY_PATTERNS.md`.

## 1. Data model: rationale and entity relationships

The model centers tenancy on `organizations`: every tenant-carrying table holds
`organization_id`, and composite foreign keys (`(organization_id, task_id)` on
`activity_log`, `(organization_id, project_id)` on `tasks`) make cross-tenant child rows
impossible at the constraint level, not just the query level. `users` are global — a person
exists once and can sit in several organizations through `memberships`, which is what makes
"my tasks across projects" a single `WHERE assignee_id = <me>` rather than a per-org join.
Projects own their statuses (ADR 0010), so a board column is data, not code: the fixed
`StatusCategory` enum keeps analytics stable while display names stay per-project. Tasks
carry a fractional text `position` with `COLLATE "C"` (ADR 0011) so a drag-and-drop
writes one task row (plus an activity row) in one transaction; the `C` collation is set
on the column so every index and comparison inherits it without a per-query override.
Labels are an organization-scoped join table (ADR 0013) so they filter tasks across
projects. `activity_log` is append-only with a nullable `task_id` (ADR 0014), so deleting
a task never erases who did what. IDs are UUIDv7 (ADR 0009): time-ordered, so freshly
created tasks cluster in the same heap pages and in the same index ranges.
`organization_settings` has a 1:1 relationship with each organization (one settings row
per tenant, created atomically by `app.create_organization`).

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : has
  organizations ||--o{ projects : has
  organizations ||--|| organization_settings : "has 1:1"
  organizations ||--o{ labels : has
  organizations ||--o{ invitations : has
  projects ||--o{ project_statuses : has
  projects ||--o{ tasks : has
  project_statuses ||--o{ tasks : has
  users ||--o{ tasks : "assignee / author / actor"
  labels ||--o{ task_labels : has
  tasks ||--o{ task_labels : has
  tasks ||--o{ comments : has
  tasks ||--o{ activity_log : has
  users ||--o{ comments : "author"
```

## 2. Query patterns for common operations

Full SQL for all patterns lives in `docs/QUERY_PATTERNS.md`. Two queries are shown here
because their structure directly motivates the index decisions in §3.

**Overdue tasks assigned to me, across every project.** RLS limits the scan to my
organizations; "overdue" means `due_date < org_today AND completed_at IS NULL` (ADR 0015).
A completed-but-past-due task is not overdue. `org_today` is `(now() AT TIME ZONE
org.timezone)::date`, derived once per organization from `organization_settings.timezone`
and passed as a bind parameter `:today` so the index sees a constant, not a per-row
function call. Cross-org queries at a timezone boundary need a per-org `today` — two orgs
20 hours apart can disagree on the calendar date (see `tests/phase2-amendments.test.ts`).

```sql
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
WHERE t.deleted_at   IS NULL
  AND t.completed_at IS NULL
  AND t.assignee_id  = app.current_user_id()
  AND t.due_date     IS NOT NULL
  AND t.due_date     < :today          -- :today = app.org_today($orgId)
ORDER BY t.due_date, t.id
LIMIT :first;
```

**Board, one column, keyset pagination.** The first page orders by the fractional rank;
subsequent pages carry the last row's `(position, id)` in the HMAC-signed cursor and use
row-value comparison, which the unique index answers directly:

```sql
-- page 1
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = :p AND t.status_id = :s AND t.deleted_at IS NULL
ORDER BY t.position, t.id
LIMIT :first;

-- page N (cursor decoded to :pos, :id)
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = :p AND t.status_id = :s AND t.deleted_at IS NULL
  AND (t.position, t.id) > (:pos, :id)
ORDER BY t.position, t.id
LIMIT :first;
```

## 3. Indexing strategy and performance

`tasks` carries six purpose-built indexes plus a partial trigram index for search:

| Index                                                                                | Serves                                       |
| ------------------------------------------------------------------------------------ | -------------------------------------------- |
| `tasks_pkey` (id)                                                                    | task fetches, activity/comment FK lookups    |
| `tasks_column_position_uq` (project, status, position COLLATE "C") partial           | board column pages, rank uniqueness          |
| `tasks_summary_idx` (org, project) INCLUDE (status, priority, assignee, due) partial | `taskSummary` aggregates, index-only         |
| `tasks_assignee_due_idx` (org, assignee, due) partial — also excludes `completed_at` | "my overdue" and per-assignee overdue counts |
| `tasks_title_trgm_idx` (GIN trigrams) partial                                        | 2–100-char title search                      |
| `memberships_user_org_idx` (user, org)                                               | `app.current_org_ids()`                      |

`tasks_board_idx` (org, project, status, position, id) was dropped: after running ANALYZE
and re-measuring on `pm_bench`, `pg_stat_user_indexes` shows `idx_scan = 0` on that index
across all board queries. The planner uses `tasks_column_position_uq` instead; the tenant
filter is applied as an RLS check, not an index leading key. Carrying the larger index
costs write amplification with no plan benefit (noted in ADR 0011).

**What EXPLAIN (ANALYZE, BUFFERS) shows** (full plans in `docs/benchmarks/explain/`,
MEASURED on this machine, environment-scoped; VACUUM ANALYZE run before every series):

Seeded `pm` (2,400 tasks): every pattern is index-driven — board page 4.5 ms cold /
0.2 ms warm on `tasks_column_position_uq`; my-overdue 4.6 ms on `tasks_assignee_due_idx`;
summary 0.3–1.7 ms each as index-only scans with zero heap fetches; plain fetch 0.5 ms.

Bench `pm_bench` (249,949 tasks, 27 orgs, 152 projects, skewed — 100k in one project,
30k in another, the rest spread across 150 smaller projects): board page 1 cold 14.8 ms /
warm 0.33 ms (100k-task column); overdue single-org bind-param 9.5 ms for top-100 over
15,893 matches; cross-org CTE form 20.0 ms for same rows across 2 orgs (per-org timezone);
summary aggregates are index-only at 23–47 ms (100k project); activity feed 1.5 ms;
plain fetch 0.29 ms.

The overdue count in `taskSummary` does a Seq Scan at 100k scale (47 ms): with one
project holding 40% of the table, a single sequential pass is cheaper than 100k
index-only visits. This is expected planner behaviour, not a bug — the summary index
still pays whenever the project is a small slice of the table, which is the normal
multi-tenant shape.

**SubPlan membership**: `app.current_org_ids()` runs as a hashed SubPlan with `loops=1`
in every plan — once per statement, never per row. This confirms assumption A3 and ADR 0004. No plan contradicts either.

**Cross-org overdue with timezone-aware CTE** (Phase 3 amendment): the CTE pattern
computes `org_today` once per organization from `organization_settings.timezone`, joined
to the task scan. On pm_bench (user in 2 orgs, 15,893 matching rows):

- Single-org bind-param (server `current_date`): 21.2 ms
- CTE cross-org (per-org timezone): 20.0 ms

The CTE avoids the 508 ms correlated-subquery anti-pattern and correctly handles timezone
boundaries where two orgs (e.g., UTC+14 and UTC-10) disagree on the calendar date at
server `now()`. See `docs/benchmarks/explain/bench3-cross-org-overdue.out.txt` for full
plans.

## 4. Multi-tenancy isolation

Shared schema, RLS as the last line, service layer as the primary control (ADR 0004).
The API connects as `pm_app`: it owns nothing, is `NOBYPASSRLS`, and boots into a
transaction that sets `app.current_user_id` with `set_config(…, is_local = true)`, so the
identity reverts at COMMIT and cannot leak across pooled connections. Every tenant policy
reads through `app.current_org_ids()`, a `SECURITY DEFINER` helper owned by `pm_owner`
with a pinned `pg_temp`-last `search_path`; writes are split per command and gated by
`can_write` / `can_admin` / `is_owner` (ADR 0008). EXPLAIN confirms the helper runs as a
hashed subplan, `loops=1` — once per statement, not per row — which is the assumption
A3 protects. Cross-tenant access returns NOT_FOUND, invitations are admin+ only, and the
last-owner trigger makes demoting the sole owner impossible even via direct SQL.
Evidence: `docs/benchmarks/rls-evidence.md`.

## 5. Migration strategy

The runner (ADR 0006) is forward-only: filename-ordered, SHA-256 checksummed, one
transaction per migration, serialised by a session advisory lock. Zero-downtime rules
follow expand/contract: **expand** migrations only add — nullable or defaulted columns,
new indexes (`CREATE INDEX CONCURRENTLY` outside the transaction when the table is hot),
new enum values; they never rename or drop what live code reads. **Contract** migrations
remove the old path and run after every replica has moved on, in a separate numbered
file, weeks later if needed. **Backfills** are idempotent keyset loops
(`WHERE (id) > :last ORDER BY id LIMIT 10000`, one transaction per batch) so they resume
from any point and can coexist with writes. Because there are no down migrations,
rollback is either a **forward fix** — a new migration that undoes the semantics — or a
**restore** from the pre-migration backup; the checksum gate refuses to apply a file that
differs from the one the database already recorded, so a hand-edited "fix" cannot silently
diverge. `part1/schema.sql` is re-exported after every migration and diffed in CI, so
schema drift fails a gate instead of surfacing in production.

## Known limitations and next steps

- `taskSummary` overdue count is a sequential scan at single-tenant scale. The status-quo
  is sub-50 ms up to 100k tasks; the Phase 6 benchmark decides whether a materialized
  counter is warranted.
- The overdue query requires `:today` passed as a bind parameter. A correlated
  `organization_settings` subquery degrades to per-row execution (508 ms on 15k rows).
  Phase 4 repositories resolve `app.org_today($orgId)` before the query.
- The 249k-row bench set is ILLUSTRATIVE volume with MEASURED timings on one machine;
  the repeatable benchmark harness arrives in Phase 6.
- No schema change was required by this evidence: no plan contradicted ADR 0004 or A3.
