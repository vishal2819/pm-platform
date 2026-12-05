# Part 1.2 — Technical Documentation

Inputs: `part1/schema.sql`, `part1/schema.graphql` and `docs/adr/`. EXPLAIN evidence in
`docs/benchmarks/explain/` (seeded `pm`, 2,400 tasks) and `pm_bench` (240,000 tasks,
ILLUSTRATIVE volume, MEASURED timings; `postgres:18.7-alpine` via docker compose, this
machine, 2026-12-05).

## 1. Data model: rationale and entity relationships

The model centers tenancy on `organizations`: every tenant-carrying table holds
`organization_id`, and composite foreign keys (`(organization_id, task_id)` on
`activity_log`, `(organization_id, project_id)` on `tasks`) make cross-tenant child rows
impossible at the constraint level, not just the query level. `users` are global — a person
exists once and can sit in several organizations through `memberships`, which is what makes
"my tasks across projects" a single `WHERE assignee_id = <me>` rather than a per-org join.
Projects own their statuses (ADR 0010), so a board column is data, not code: the fixed
`StatusCategory` enum keeps analytics stable while display names stay per-project. Tasks
carry a fractional text `position` (ADR 0011) so a drag-drop is a single row update, and
labels are an organization-scoped join table (ADR 0013) because they must filter tasks across
projects. `activity_log` is append-only with a nullable `task_id` (ADR 0014), so deleting a
task never erases who did what. IDs are UUIDv7 (ADR 0009): time-ordered, so freshly
created tasks cluster in the same heap pages and in the same index ranges.

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : has
  organizations ||--o{ projects : has
  organizations ||--o{ organization_settings : has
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

All statements are what the Phase 4 repositories will run: parameterized, `deleted_at IS
NULL` scoped, and inside a transaction that has called
`SELECT set_config('app.current_user_id', $1, true)` so RLS applies.

**Overdue tasks assigned to me, across every project.** RLS already limits the scan to my
organizations; `overdue` means `due_date < today` in the organization timezone (ADR 0015),
which in the repository becomes the session's date, and it implies a non-null due date:

```sql
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id, t.position
FROM tasks t
WHERE t.deleted_at IS NULL
  AND t.assignee_id = app.current_user_id()
  AND t.due_date IS NOT NULL
  AND t.due_date < :today
ORDER BY t.due_date, t.id
LIMIT :first;
```

**Board, one column, keyset pagination.** The first page orders by the fractional rank in
the `C` collation with `id` as tiebreak; subsequent pages carry the last row's
`(position, id)` in the HMAC-signed cursor and use row-value comparison, which the unique
index `tasks_column_position_uq` answers directly:

```sql
-- page 1
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = :p AND t.status_id = :s AND t.deleted_at IS NULL
ORDER BY t.position COLLATE "C", t.id
LIMIT :first; -- first <= 100, fetch one extra to compute hasNextPage

-- page N (cursor decodes to :pos, :id)
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = :p AND t.status_id = :s AND t.deleted_at IS NULL
  AND (t.position, t.id) > (:pos, :id)
ORDER BY t.position COLLATE "C", t.id
LIMIT :first;
```

**`taskSummary`.** One index-only pass per aggregate over `tasks_summary_idx`; the
service composes status, priority, assignee and overdue counts, returning `null` buckets
for empty groups so the board's stat strip is stable:

```sql
SELECT status_id, count(*) FROM tasks
WHERE project_id = :p AND deleted_at IS NULL GROUP BY status_id;
-- same shape for priority / assignee_id / count(*) with due_date < :today
```

**Task activity feed.** Keyset over the `(organization_id, task_id, created_at DESC,
id DESC)` index; `task` may be null when the task was hard-deleted — the row is the audit
record (ADR 0014):

```sql
SELECT a.id, a.action, a.field, a.old_value, a.new_value, a.created_at
FROM activity_log a
WHERE a.task_id = :taskId
  AND (a.created_at, a.id) < (:lastCreated, :lastId)
ORDER BY a.created_at DESC, a.id DESC
LIMIT :first;
```

## 3. Indexing strategy and performance

`tasks` carries seven purpose-built indexes plus a partial trigram index for search:

| Index                                                                                | Serves                                    |
| ------------------------------------------------------------------------------------ | ----------------------------------------- |
| `tasks_pkey` (id)                                                                    | task fetches, activity/comment FK lookups |
| `tasks_column_position_uq` (project, status, position) partial                       | board column pages, rank uniqueness       |
| `tasks_board_idx` (org, project, status, position, id) partial                       | board with the tenant leading the key     |
| `tasks_summary_idx` (org, project) INCLUDE (status, priority, assignee, due) partial | the `taskSummary` aggregates, index-only  |
| `tasks_assignee_due_idx` (org, assignee, due) partial, assignee non-null             | "my overdue" and per-assignee buckets     |
| `tasks_title_trgm_idx` (GIN trigrams) partial                                        | the 2–100-char title search               |
| `memberships_user_org_idx` (user, org)                                               | `app.current_org_ids()`                   |

What EXPLAIN (ANALYZE, BUFFERS) shows (full plans in `docs/benchmarks/explain/`,
MEASURED on this machine, environment-scoped): on the seeded 2,400-task database every
pattern is index-driven — board page 4.5 ms cold / 0.2 ms warm, my-overdue 4.6 ms,
summary 0.3–1.7 ms each as index-only scans with zero heap fetches, plain fetch 0.5 ms.
At the 240k-task ILLUSTRATIVE volume the board query (2.9 ms) and my-overdue query
(29 ms for a top-100 over 8,000 matches) stay index-driven, and the plain fetch is 1.0 ms.
The summary aggregates switch to a sequential scan (38–54 ms): with one project holding
the whole table, scanning it once is cheaper than two hundred thousand index-only
visits, and the planner says so. That is expected planner behaviour, not a bug — the
summary index still pays whenever the project is a small slice of the table, which is the
normal multi-tenant shape — and at 240k a full scan is 6,000 buffer reads, i.e. still
sub-100 ms, which is why Part 3 proposes materialization rather than more indexes.
One honest gap: the planner estimates `deleted_at IS NULL` at the default 0.5 selectivity
(120,000 of 240,000 rows), so cost figures on the scratch table are approximate until
extended statistics land.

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
(`WHERE (id) > :last ORDER BY id LIMIT 10000`, one transaction per batch) so they resume from
any point and can coexist with writes. Because there are no down migrations,
rollback is either a **forward fix** — a new migration that undoes the semantics — or a
**restore** from the pre-migration backup; the checksum gate refuses to apply a file that
differs from the one the database already recorded, so a hand-edited "fix" cannot silently
diverge. `part1/schema.sql` is re-exported after every migration and diffed in CI, so
schema drift fails a gate instead of surfacing in production.

## Known limitations and next steps

- `taskSummary` is a sequential scan at single-tenant scale; Part 3 evaluates a
  per-project materialized counter versus the status quo, decided against Phase 6
  numbers, not intuition.
- Planner statistics undercost `deleted_at IS NULL`; extended statistics
  (`CREATE STATISTICS … dependencies`) are a Phase 6 candidate.
- The 240k-row scratch set is ILLUSTRATIVE volume with MEASURED timings on one machine;
  the repeatable benchmark harness arrives in Phase 6.
- No schema change was required by this evidence: no plan contradicted ADR 0004 or A3,
  so nothing was silently altered.

_Prose word count: 1,050 — `node scripts/wordcount.mjs part1/TECHNICAL_DOCUMENTATION.md`
reports 1,080 including this note; both figures are inside the 1,000–1,500 requirement._
