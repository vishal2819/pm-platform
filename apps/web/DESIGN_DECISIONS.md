# Web board — design decisions

Part 2.2 · ~250 words of prose

---

## State architecture

All cross-cutting board state lives in `useTaskBoard`: organization and project selection,
the shared `BoardFilterState`, mutation error messages, and accessibility announcements.
Components receive only the slices they need, keeping the dependency graph readable and
test mocking targeted.

Per-column task lists are **not** lifted into the top-level hook. Each `ConnectedBoardColumn`
issues its own `GET_BOARD_COLUMN_TASKS` query, keyed on `{ projectId, filter, statusId }`.
Independent column queries mean a single slow column does not block the others from rendering, and the
`fetchMore` keyset cursor lives exactly where it is used.

## Cache update strategy

`moveTask` performs an optimistic update via `applyMoveTaskToCache`: it removes the dragged
task from the source column's edge list, inserts it into the destination, and adjusts the
two affected `byStatus` counters in `taskSummary` — all without a round-trip. Apollo rolls
back all three writes on a server error (e.g. `CONFLICT`), and the board snaps back while
the error banner appears. The `keyArgs` policy on `Query.tasks` partitions the cache by
`[projectId, filter]`, which prevents pages from different columns bleeding together.

## Drag-and-drop

Each task card is a `useDraggable`; each column is a `useDroppable` whose `id` is the
status UUID. A `DragEndEvent` fires once the pointer is released, identifies the target
column from `over.id`, and calls `onMoveTask`. The status selector is the
keyboard-accessible alternative (WCAG 2.1 AA). Both paths run through the same mutation
and optimistic cache update.

## Loading, error, and empty states

Every reachable state has an explicit component: skeleton columns on initial load;
per-column error banners with retry; a full-board error state for `UNAUTHENTICATED`
(redirects to sign-in) and `FORBIDDEN` (shows role message); and empty states that
distinguish "no tasks in this project" from "no tasks match your filters". Applying a
filter while a column is loading is safe because Apollo treats new query variables as a
fresh cache key and leaves the prior page visible until the new one arrives.
