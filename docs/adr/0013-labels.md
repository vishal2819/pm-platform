# 0013 — Label modelling

- **Status:** Accepted (Phase 1)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

Tasks carry labels. Labels are organization-wide (reusable across projects), rendered as chips,
and may become a filter later. Membership must not be able to reference a label from another
organization.

## Options

1. **Join table** `labels` + `task_labels`.
2. **`uuid[]` column on tasks** referencing label ids.
3. **`text[]` column on tasks** with label names inlined.
4. **JSONB array** of `{name,color}` on tasks.

## Comparison

| Option     | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ---------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Join table | 5           | 4        | 4       | 4    | 5        | 4     | **4.35** |
| `uuid[]`   | 3           | 4        | 5       | 4    | 4        | 4     | 3.95     |
| `text[]`   | 2           | 4        | 4       | 4    | 5        | 3     | 3.55     |
| JSONB      | 2           | 4        | 4       | 3    | 5        | 3     | 3.40     |

Arrays avoid a join but cannot express a foreign key, so a renamed or deleted label leaves
dangling ids, and Postgres cannot enforce that the label belongs to the same organization.
`text[]` also duplicates the colour everywhere and makes renaming a label a mass update.

## Decision

**`labels` (organization-scoped) + `task_labels` join table** with composite foreign keys:

```sql
task_labels (organization_id, task_id, label_id)
  PK (task_id, label_id)
  FK (organization_id, task_id)  → tasks  (organization_id, id) ON DELETE CASCADE
  FK (organization_id, label_id) → labels (organization_id, id) ON DELETE CASCADE
```

- `labels` has `UNIQUE (organization_id, id)` so it can be the target of a composite FK, and
  `UNIQUE (organization_id, name)` (citext) so names are unique regardless of case.
- Both sides of the join carry `organization_id`, so a task label can never point at another
  tenant's label — the database rejects it even if a service bug allows the id through.
- `task_labels` has a reverse index `(organization_id, label_id)` for "tasks with this label",
  the shape a future label filter needs.

## Consequences

- **Good:** referential integrity, one place to rename a label, colour changes propagate.
- **Good:** adding labels to a task is one `INSERT … ON CONFLICT DO NOTHING` inside the same
  transaction as the task write.
- **Cost:** listing a page of tasks requires one extra join; batched by a DataLoader-style
  repository call in Phase 4, so it does not become N+1.
- **Cost:** label filters need the reverse index and a semi-join; not required by the assignment,
  so it is not in the initial filter input.
- **Cost:** no per-project label scoping. If projects need private labels, add
  `project_id nullable` and widen the unique index.

## When I would revisit this

- Labels become project-scoped → nullable `project_id` with a partial unique index.
- Label filters become hot at 100x → consider a GIN index on an `int[]`/`uuid[]` denormalisation
  maintained by trigger, or a materialised task-label view.
- Labels need ordering or grouping in the UI → add `sort_order` to `labels`.
