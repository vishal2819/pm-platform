# 0018 — Keyset pagination instead of offset

- **Status:** Accepted (Phase 4)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

Every list in the API is a GraphQL connection: board columns, the task list, comments, activity,
projects and memberships. All of them are read while other users insert, delete, move and
re-order rows. The board is the hard case: a drag changes a task's `position`, so the sort key
itself moves between requests.

`LIMIT/OFFSET` is the obvious implementation and is wrong here. An insert before the current
window shifts every later row by one, so page 2 repeats a row that was on page 1; a delete skips
one. The API also needs a stable total order: a sort key alone is not unique (many tasks share a
`due_date` or `created_at`), so ties must be broken by `id`.

## Options

1. **Offset/limit** — `ORDER BY … LIMIT n OFFSET m`. Simple, supports "jump to page N", but
   unstable under concurrent writes and costs O(m) to skip.
2. **Keyset on `(sortKey, id)` with an opaque cursor** — `WHERE (sortKey, id) > (?, ?) ORDER BY
sortKey, id LIMIT n`. Stable, index-friendly, no page-number arithmetic.
3. **Relay cursor specification** — full `edges`/`node`/`pageInfo` machinery with `before`,
   `after`, `first` and `last`. More contract than this product needs.
4. **Dense integer page numbers** — materialise a row number per query, then `BETWEEN`. Still
   unstable when rows move, and the numbering query is expensive.

## Comparison

| Option        | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Keyset        | 5           | 5        | 4       | 5    | 5        | 5     | **4.80** |
| Offset/limit  | 2           | 4        | 5       | 3    | 5        | 3     | 3.60     |
| Relay cursors | 5           | 5        | 2       | 4    | 4        | 5     | 4.15     |
| Page numbers  | 3           | 3        | 3       | 2    | 3        | 2     | 2.80     |

## Decision

**Keyset pagination over `(sortKey, id)`, with the position encoded in an opaque HMAC-signed
cursor** (format and integrity in ADR 0019).

- The predicate is the tuple comparison `(primary, id) > ($n, $n+1)` for ascending sorts and
  `<` for the descending comment/activity feeds. `buildKeysetWhere` in `lib/cursor.ts` generates
  it with explicit placeholder indices so it composes after arbitrary filter parameters.
- The repository fetches `first + 1` rows to decide `hasNextPage` without a second query;
  `first` is clamped to 1–100 and defaults to 50.
- Sort keys are an allowlist, never client SQL. Tasks default to `created_at ASC, id ASC`;
  `overdue` switches to `due_date ASC, id ASC`; a single `statusIds` filter switches to
  `position ASC, id ASC` (the board column). Comments and activity use
  `created_at DESC, id DESC`; projects use `created_at ASC, id ASC`; memberships use
  `created_at ASC, user_id ASC` because `user_id` is the member identity inside one
  organization.
- Board positions compare under `COLLATE "C"` (ADR 0011), so the database order and the cursor
  order agree across digits and letter case.
- Pagination is forward-only (`first`/`after`); the SDL exposes no `last`/`before`.
- `totalCount` is nullable and resolved with a separate `COUNT(*)` only when selected.

## Consequences

- **Good:** concurrent inserts and deletes cannot duplicate or skip a row inside a page; the
  predicate is a range scan on the `(sortKey, id)` index, so page depth does not change cost.
- **Good:** cursors are opaque, so the sort key and `id` are not part of the public contract and
  can change without a client release.
- **Cost:** no arbitrary page jump and no "page N of M". The UI can only load the next page; a
  real page-number control would need an offset endpoint or a snapshot.
- **Cost:** a cursor is only valid for the sort mode, direction and filters that produced it.
  Task cursors are mode-tagged (`created_at`, `due_date` or `position`) inside the signed payload,
  so replaying one under a different ordering returns `INVALID_INPUT` instead of a silently wrong
  page. Changing other filters within the same mode still restarts pagination from the first page
  by convention — accepted, because the result set changed.
- **Cost:** a cursor carries a position, not an authorization claim. Replaying one against a
  different tenant cannot leak rows — RLS still scopes the query — but it can produce a
  nonsensical starting position. Cursors are never a capability.

## When I would revisit this

- A requirement for page numbers, "jump to page", or an exported ordered snapshot → add an
  explicit offset endpoint rather than weakening the display pagination.
- Backward pagination or "previous page" in the board UI → add `before`/`last` with the same
  codec and a reversed predicate.
- Sorting by a mutable, non-indexed expression (relevance, custom score) → keyset needs a
  stable snapshot; consider a materialised ordering column.
