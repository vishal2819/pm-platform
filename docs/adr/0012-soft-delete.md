# 0012 — Delete semantics (soft delete)

- **Status:** Accepted (Phase 1)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

Tasks and comments are deleted by humans, sometimes by mistake. The board must not show a
deleted card, activity history should still make sense, and the schema must not accumulate
unbounded tombstones without a plan. Projects are archived rather than deleted in normal use.

## Options

1. **Hard delete** everywhere.
2. **Soft delete (`deleted_at timestamptz`)** on tasks and comments, hard delete for the rest.
3. **Archive flag only** (`archived_at`) for every entity.
4. **Event-sourced deletion** — deletion is an event, current state is a projection.

## Comparison

| Option         | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| -------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Soft delete    | 5           | 4        | 4       | 3    | 5        | 4     | **4.20** |
| Hard delete    | 3           | 4        | 5       | 4    | 5        | 3     | 4.00     |
| Archive only   | 3           | 4        | 4       | 4    | 5        | 4     | 3.85     |
| Event sourcing | 3           | 4        | 2       | 3    | 3        | 5     | 3.05     |

## Decision

**`deleted_at` on `tasks` and `comments`; `archived_at` on `projects`; hard delete elsewhere.**

- Every board/list query filters `deleted_at IS NULL`; the filtering indexes are **partial**
  (`WHERE deleted_at IS NULL`), so tombstones cost almost nothing to skip.
- Unique constraints that must ignore tombstones are partial too (e.g. task rank per column).
- Deleting a task cascades its comments and activity via FK (hard), so the activity log never
  references an invisible task with no deletion marker. The task's own deletion is recorded by
  setting `deleted_at` and writing an activity row first.
- Organization deletion is a hard `ON DELETE CASCADE` — the GDPR path. Soft delete is an undo
  aid, not a retention policy.

## Consequences

- **Good:** an accidental delete is recoverable, and the activity trail stays coherent.
- **Good:** partial indexes mean the hot board query does not pay for tombstones.
- **Cost:** every query must remember the predicate. Mitigated by keeping the predicate in a
  small number of repository functions and testing that a deleted task disappears from board,
  search and aggregates.
- **Cost:** counts (`taskSummary`) and uniqueness need the same partial predicate; missing one
  is a subtle bug. Covered by tests in Phase 4.
- **Cost:** storage grows; a retention job (e.g. purge after 30 days) is deferred and listed in
  `FUTURE_WORK.md`.

## When I would revisit this

- Compliance requires immediate irreversible deletion → add a `purge` job and consider
  `deleted_at` with a crypto-shredding key per org.
- Tombstones exceed ~10% of rows → partition or purge on a schedule.
- Users expect a trash bin with restore UI → expose `deleted_at` through a dedicated query
  rather than loosening the board predicate.
