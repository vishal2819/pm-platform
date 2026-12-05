# 0020 — Aggregation: live SQL instead of materialised counters

- **Status:** Accepted (Phase 4)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

`TaskSummary` drives the board header and the summary panel: total tasks, overdue count, and
counts by status, priority and assignee for one project. It is selected on first board load and
after a move, so it is read far more often than it is written at the project level, but every
write path — create, move, complete, assign, delete — changes at least one of its inputs.

Two constraints shape the choice:

- **ADR 0016 requires `projectId`.** The aggregate is always one project, never "all projects
  the caller can see". That bounds the scan and removes the need for a cross-tenant cache key.
- **The data must agree with the list.** A board that shows 42 tasks while the column query
  returns 43 is a product bug, not a stale-cache cosmetic. The web client also applies optimistic
  `byStatus` updates, so a server response that disagrees with the visible edges is noticeable.

## Options

1. **Live SQL aggregate per request** — one statement over a filtered CTE: totals, overdue and
   three `GROUP BY` aggregates. Strongly consistent, no extra schema.
2. **Materialised counter table maintained by triggers** — one row per project with counters,
   updated in the same transaction as each task write.
3. **Materialised view with async refresh** — refresh on a schedule or after N writes.
4. **Application cache** — memoise the summary per project with a short TTL.

## Comparison

| Option            | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ----------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Live SQL          | 5           | 5        | 5       | 4    | 5        | 3     | **4.75** |
| Counter triggers  | 4           | 4        | 3       | 5    | 3        | 5     | 3.90     |
| Materialised view | 2           | 4        | 4       | 5    | 4        | 4     | 3.65     |
| Application cache | 2           | 4        | 4       | 5    | 4        | 3     | 3.60     |

## Decision

**Live SQL, one statement per `taskSummary` request.** No counter table and no cache yet.

- `TaskRepository.getSummary` builds one filtered CTE and computes `total`, `overdue`,
  `by_status`, `by_priority` and `by_assignee` from it. Filters are applied before aggregation,
  so a filtered board and its summary describe the same set.
- `overdue` uses `app.org_today(project.organization_id)` — the organization's calendar date,
  not the server's (Phase 2 amendment; ADR 0016).
- The supporting index is `tasks_summary_idx (organization_id, project_id) INCLUDE (status_id,
priority, assignee_id, due_date) WHERE deleted_at IS NULL`. The four grouping/total aggregates
  are index-only in the benchmark; the overdue count also reads `completed_at`, so it is the
  planner-sensitive one.
- `projectId` is mandatory (ADR 0016), which is the real cap: the query never scans more than
  one project.

### Evidence

MEASURED, `docs/QUERY_PATTERNS.md`, pm_bench, 100k-task project: **23–47 ms per aggregate**
(`docs/benchmarks/explain/bench3-measurement.out.txt`). The overdue count is the 47 ms case: it
becomes a sequential scan at that size because one project holds ~40% of the table — the planner
is correct, not estimate-blind. At the seeded 2,400-task scale every aggregate is 0.3–1.8 ms
(Phase 2, `docs/PROGRESS.md`).

This is fast enough for a board load and a post-move refresh. It is not a claim that live
aggregation scales forever.

### Why not counters now

- **Write amplification:** a counter row must be touched by create, hard delete, soft delete,
  restore, move, status change, priority change, assignee change, due-date change and label
  changes. Every one becomes a second write and a hot-row lock on the project counter.
- **Reconciliation:** the counter is derived state and will drift after a bug, a manual SQL fix
  or a failed transaction. It needs a backfill job, a drift check and an owner.
- **Consistency:** refreshing asynchronously reintroduces the "42 vs 43" bug; refreshing in the
  same transaction is consistent but moves cost to the write path and serialises edits on a
  busy project.
- **Nothing needs it yet:** 23–47 ms on a 100k-task project is within the board's budget and is
  paid only when the summary is selected.

## Consequences

- **Good:** summary and list read the same rows in the same transaction — no cache invalidation,
  no reconciliation job, no eventual-consistency window.
- **Good:** the implementation is one repository method and one index; a reviewer can run the
  EXPLAIN and see the scan.
- **Cost:** the aggregate is O(rows in project) and grows with the project. A very large project
  or a summary selected on every keystroke will eventually make it the slowest field on the
  board.
- **Cost:** no cross-project summary. That use case needs either a capped endpoint or the
  counter table, and was explicitly deferred by ADR 0016.

## When I would revisit this

- p95 for `taskSummary` on the largest supported project crosses **~100 ms**, or the summary is
  selected on every interaction rather than on load/move → introduce a counter table updated in
  the same transaction, with a backfill and a drift check.
- A cross-project or organization dashboard is required → materialised counters become the
  natural owner of that read, since a live scan cannot be bounded by a single `projectId`.
- Write volume on one project makes same-transaction counter updates contend → split into an
  async projection with an explicit staleness contract in the SDL.
