# 0011 — Task ordering (drag-and-drop rank)

- **Status:** Accepted (Phase 1)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

The board sorts tasks inside a status column and must support "move task between two neighbours"
without rewriting all siblings — Part 3 explicitly calls out that reordering should not touch
other rows. Ordering must also be a stable keyset pagination key.

## Options

1. **`integer position`** — order index per column, renumber on insert/swap.
2. **Fractional text rank** (`base62`, LexoRank-style, `COLLATE "C"`).
3. **Floating-point position** — midpoint between neighbours.
4. **Linked list (`prev_id`/`next_id`)** — pointer-based ordering.

## Comparison

| Option           | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ---------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Fractional text  | 4           | 4        | 4       | 5    | 5        | 5     | **4.30** |
| Integer position | 4           | 4        | 5       | 4    | 5        | 3     | 4.25     |
| Float position   | 3           | 4        | 4       | 4    | 5        | 4     | 3.85     |
| Linked list      | 2           | 4        | 2       | 3    | 5        | 2     | 3.10     |

Integer positions win on simplicity but every insert between two rows rewrites O(n) siblings,
which is exactly the write amplification the RFC wants to remove. Floats drift into precision
collapse after repeated midpoints. A linked list makes "the first N in order" an N+1 problem.

## Decision

**`tasks.position text COLLATE "C"` holding a base62 fractional index.**

- New task at the end: `append(lastPosition)`; between `A` and `B`: `midpoint(A, B)`.
- Moving one task writes its task row (position, status and `version`) plus one activity row in
  one transaction. That is constant work in the number of siblings. If the rank space between
  the chosen neighbours is exhausted, a column rebalance updates that column's rows, which is
  the documented exception to "constant rows", not the normal path.
- Uniqueness is enforced per `(project_id, status_id, position)` among non-deleted tasks, so a
  duplicate rank is a bug rather than a silent tie.
- Keyset pagination orders by `position` (C collation) and carries `id` as a tiebreak in the
  cursor, even though positions are unique in practice.
- `tasks.version` is bumped by a trigger on every update. `moveTask`/`updateTask` require the
  caller's `expectedVersion` in the WHERE clause; zero rows means `CONFLICT`, so a stale board
  drag cannot silently overwrite a newer edit.
- The database validates the alphabet (`^[0-9A-Za-z]{1,64}$`) but does not generate the rank;
  the algorithm lives in `apps/api/src/lib/fractional-index.ts` with unit tests.

## Consequences

- **Good:** drag-and-drop cost is constant in the number of siblings — the pivot for Part 3.
  Moving one task writes that task row (position, status and `version`) plus one activity row
  in one transaction, regardless of how many siblings exist.
- **Good:** a text rank is stable under concurrent moves; two clients inserting at the same
  midpoint collide on the unique index and one retries with a fresh read.
- **Good:** `tasks_board_idx` (org, project, status, position, id) was dropped after Phase 2
  measurements showed `pg_stat_user_indexes.idx_scan = 0` for that index across all board
  queries. The planner uses `tasks_column_position_uq` instead; the tenant filter is applied
  as an RLS hashed SubPlan, not an index leading key. Dropping it removes write amplification.
- **Cost:** rank strings can grow on repeated midpoint inserts. Bounded by 64 chars; a
  background rebalance (renumber a column) is documented in `FUTURE_WORK.md`.
- **Cost:** `COLLATE "C"` is mandatory — the default locale collation would order `aB` before
  `Ab` differently and silently break ordering. It is set on the column, so indexes and
  comparisons inherit it without a per-query override.
- **Cost:** rank generation is application code that must be unit-tested (append, midpoint,
  first, collision retry).

## When I would revisit this

- Rank length approaches the 64-char limit in practice → scheduled rebalance job.
- Ordering must be per-user per-column (personal sort) → move the rank to a `board_positions`
  table keyed by user.
- Real-time multi-user drag → keep this rank but add server-side conflict resolution and
  last-write-wins metadata.
