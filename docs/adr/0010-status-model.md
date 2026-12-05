# 0010 — Task status model

- **Status:** Accepted (Phase 1)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

The assignment requires **customizable statuses per project** with a category that carries
meaning (backlog / started / done), and a stable ordering for board columns. Statuses are read
on nearly every board query and referenced by `tasks.status_id`.

## Options

1. **`project_statuses` table per project** — rows with `name`, `category`, `sort_order`.
2. **Global status table** shared by all projects, customisable by adding rows.
3. **A single enum** (`backlog`, `todo`, `in_progress`, `done`, `canceled`) on `tasks`.
4. **JSONB status list on `projects`** — no FK from tasks.

## Comparison

| Option            | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ----------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Per-project table | 5           | 4        | 4       | 4    | 5        | 4     | **4.35** |
| Enum              | 3           | 4        | 5       | 5    | 5        | 4     | 4.20     |
| Global table      | 3           | 4        | 3       | 4    | 5        | 4     | 3.65     |
| JSONB             | 2           | 4        | 4       | 3    | 5        | 3     | 3.40     |

The enum is cheapest and fastest, but it cannot satisfy "customizable per project" without a
migration per rename. JSONB loses referential integrity entirely: a task could point at a
status that no longer exists.

## Decision

**`project_statuses (id, organization_id, project_id, name, category, sort_order)`**, with a
composite FK from tasks that pins the status to the task's project and organization.

- `category` is a **fixed enum** (`backlog`, `unstarted`, `started`, `completed`, `canceled`).
  This is the stable vocabulary that analytics and "is this done" logic depend on; the
  user-facing `name` is free text.
- `sort_order` is an integer, unique per project and `DEFERRABLE` so a reorder can swap values
  inside one transaction without a temporary violation.
- Deleting a status is `ON DELETE RESTRICT` from tasks: `deleteStatus` must reassign every task
  to a destination status in the same transaction (or return `CONFLICT` when none is given).
  Statuses are never silently orphaned, and the project's last status cannot be deleted.

## Consequences

- **Good:** projects can rename/reorder/add statuses without schema changes; board columns are
  data, not code.
- **Good:** `Task.status` resolves through a real FK, and `taskSummary` can group by
  `category` (stable) instead of by display name.
- **Cost:** every board query joins `project_statuses` (small, cached in shared buffers).
- **Cost:** "completed" consistency — `tasks.completed_at` must follow the status category, and
  a CHECK cannot see another table. Enforced in the service layer and covered by a test.
- **Cost:** a status row is project-scoped, so cross-project reporting groups by category, not
  by status id.

## When I would revisit this

- Workspace-level reusable workflow templates → statuses belong to a template that projects
  clone, keeping the same FK shape.
- Per-status automation (SLAs, required fields) → separate `status_rules` table.
- Analytics needs historical category transitions → the activity log already records status
  changes; a slowly-changing dimension can be derived later.
