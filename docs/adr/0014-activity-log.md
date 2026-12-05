# 0014 — Activity log shape

- **Status:** Accepted (Phase 1)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

"Who changed what, when" must be queryable per task and readable in a UI. Every mutation writes
activity in the same transaction as the change (project standard). The write path is
latency-sensitive; the read path is a paginated feed.

## Options

1. **Row per changed field** — `(action, field, old_value, new_value)`.
2. **One row per change with a JSONB diff** — `{title: {from, to}, status: {...}}`.
3. **Full row snapshot per change** — store the whole task as JSONB.
4. **Event sourcing** — events are the source of truth, current state is a projection.

## Comparison

| Option         | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| -------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Row per field  | 4           | 4        | 4       | 4    | 5        | 4     | **4.10** |
| JSONB diff     | 3           | 4        | 5       | 4    | 5        | 4     | 3.85     |
| Snapshot       | 3           | 4        | 4       | 2    | 5        | 3     | 3.45     |
| Event sourcing | 3           | 4        | 2       | 3    | 3        | 5     | 3.05     |

## Decision

**`activity_log` with one row per changed field**, plus an action code:

```sql
activity_log (
  id, organization_id, task_id, actor_id,
  action text,            -- 'task.created' | 'task.moved' | 'task.updated' | 'comment.deleted'
  field text,             -- null for lifecycle actions, 'status_id' for field changes
  old_value jsonb, new_value jsonb,
  created_at timestamptz
)
```

- `task_id` is **nullable** and its composite FK uses `ON DELETE SET NULL (task_id)`. A hard
  delete of a task therefore keeps its audit rows, with the tenant still on the row for RLS
  and access review; the UI renders a null task as "deleted task". The normal API delete is a
  soft delete, so this is the backstop for direct SQL and GDPR tooling.
- `actor_id` must be the caller, or NULL for system events, enforced by the INSERT policy.
  A service bug cannot attribute an edit to a teammate.

- `jsonb` values keep the column type-agnostic while still being queryable (`->>`); a typed
  column per field would mean a schema change per trackable field.
- A `task.moved` action always writes one row (from status / to status in `old_value`/
  `new_value`), so the board's drag operation is one task update + one activity insert in one
  transaction.
- `actor_id` references `users(id) ON DELETE SET NULL`: deleting an account must not erase the
  audit trail, and a null actor renders as "Deleted user".
- Index `(organization_id, task_id, created_at DESC, id DESC)` serves the task feed and its
  keyset pagination; `(organization_id, created_at DESC)` is deferred until an org-wide feed
  exists.

## Consequences

- **Good:** the UI can render "Alice changed Priority from Low to High" without parsing a diff;
  each field is one row with a stable action vocabulary.
- **Good:** writing N fields produces N rows — predictable and cheap at this write volume.
- **Cost:** a 10-field edit writes 10 rows. Acceptable for a PM tool; a bulk import should use
  a single `task.created` row instead of per-field rows.
- **Cost:** the table grows faster than tasks. Partitioning or monthly retention is the 100x
  answer, listed in `FUTURE_WORK.md`.
- **Cost:** `old_value`/`new_value` as JSONB have no schema, so a typo in a field name is not
  caught by the database. The action/field vocabulary is defined in one TypeScript union and
  validated by Zod before insert.

## When I would revisit this

- Activity volume dominates storage → partition by month (`RANGE (created_at)`).
- The UI needs "diff grouped by edit session" → add a `change_group_id` (uuid) to rows written
  in the same mutation.
- Full audit/event sourcing requirements arrive → this table is already append-only; promote it
  to the source of truth rather than adding a second stream.
