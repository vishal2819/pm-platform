# RFC: a task board that stays fast at 2,000+ tasks

- **Status:** Proposed — reference implementation in this repository
- **Audience:** engineering + product
- **Scope:** board read path, board write path (drag-and-drop), rollout

## 1. Decision

Replace the single full-project fetch with **server-side, per-column keyset pagination, server-side
filters, one summary request and optimistic moves**. The shape is already implemented (`tasks`,
`taskSummary`, `moveTask` in
[`../apps/api/src/graphql/schema.ts`](../apps/api/src/graphql/schema.ts)) and measured in Phase 6.
Keep it, add a per-organization flag, adopt §5.

**Ask of the PM:** approve option B and its budgets. Option C (a materialised realtime read model) is
deferred until concurrent editing, not payload size, dominates.

## 2. Problem statement

**REPORTED (assignment brief).** At 500+ organizations the board is unusable for projects with
2,000+ tasks: 6–8 s page loads, one query fetching every task, full client-side rendering, and a
refetch on every filter change and drag. Not reproduced here; that describes the pre-fix
implementation.

**MEASURED (Phase 6, `phase6-20261205-234710-827.json`).** On a 2,100-task project, one board page of
50 tasks costs p50 18.84 ms / p95 24.77 ms, 27,738 B and 13 statements (9 SELECTs); one full
traversal costs 21 requests, 362.72 ms, 1,164,119 B and 273 statements — **19× the wall time, 42× the
payload and 21× the statements, one page versus one traversal**. The board mounts one query per
column, so a 5-column first paint is ≈5 × 27,738 B ≈ 139 kB and ≈65 statements: **≈8× less payload and
≈4× fewer statements than the traversal**, right direction, not 42×.

Cost scales with `rows fetched`, not `rows visible` — ILLUSTRATIVE: 6 columns × 50 cards ≈ 300 rows,
not 2,100. Three triggers compound it: first paint, every filter commit and status change, and a
refetch that re-pays the whole payload. At 500+ organizations the expensive path is the common path —
**ASSUMED** from the brief's repeated incidents, not measured project-size data.

## 3. Options

| Option                                                                          | What changes                             | Trade-off                                                                                     |
| ------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| **A. Full fetch + client virtualization**                                       | One query; render visible cards, memoise | ~1.16 MB and 273 statements before first paint; fixes paint, not transfer.                    |
| **B. Per-column keyset + server filters + summary aggregate + optimistic move** | One query per column; move mutation      | Removes the rows-not-shown cost; flat page cost. More requests, new cursor contract.          |
| **C. Materialised read model + realtime patches**                               | Per-project projection pushed to clients | Best steady-state latency; highest ops cost (projection, ordering, reconciliation, backfill). |

A+B hybrid: paginate **and** virtualize, plus gzip/ETag. The 1.16 MB traversal compresses to roughly
270 kB (ILLUSTRATIVE, ~4.3× for JSON), which weakens but does not erase the payload argument —
statements and requests stay at traversal scale.

### Decision matrix (1 = poor, 5 = best; weights in %)

| Criterion (weight)                      |        A |        B |        C |
| --------------------------------------- | -------: | -------: | -------: |
| First-load latency (25)                 |        1 |        5 |        5 |
| Payload per page (15)                   |        1 |        5 |        5 |
| Database work per view (10)             |        1 |        4 |        3 |
| Correctness under concurrent edits (25) |        4 |        4 |        3 |
| Implementation cost (10)                |        4 |        2 |        1 |
| Operational cost (10)                   |        5 |        4 |        2 |
| Ceiling at 10k tasks (5)                |        2 |        5 |        5 |
| **Weighted score**                      | **2.50** | **4.25** | **3.60** |

B still wins after docking a point for concurrent-edit correctness (risk 1); A leaves the expensive
axis untouched, and C is worth it only once realtime is a product requirement.

## 4. Recommended solution and implementation plan

### API contract (additive)

- `tasks(projectId, filter, first, after)`: `first` defaults to 50, clamped 1–100 service- and
  repository-side.
- `taskSummary(projectId, filter)`: totals, overdue count and `byStatus` in one HTTP request carrying
  one aggregate statement plus the `org_today` lookup; 1,118 B measured.
- `moveTask(taskId, input: { statusId, placement, siblingTaskId, expectedVersion })`: status and
  fractional rank in one transaction.

### Cursor rules

Opaque base64url envelopes signed with HMAC-SHA256 truncated to 96 bits, version `2`, kind `task`,
exact sort-key text, row id and a signed sort mode —
[ADR 0019](../docs/adr/0019-cursor-format.md). A cursor replayed under another mode returns
`INVALID_INPUT`. The signature covers position, not filter; RLS still scopes every query, so a
replayed cursor cannot reach another tenant. Page size is capped at 100; `first + 1` rows decide
`hasNextPage`.

### Sort modes and indexes

| Mode         | Trigger                              | Order                                      | Index                                            |
| ------------ | ------------------------------------ | ------------------------------------------ | ------------------------------------------------ |
| `position`   | single `statusIds` filter (a column) | `position ASC, id ASC` under `COLLATE "C"` | `tasks_column_position_uq`                       |
| `due_date`   | `overdue: true`                      | `due_date ASC, id ASC`                     | none usable (partial index requires an assignee) |
| `created_at` | default list                         | `created_at ASC, id ASC`                   | none dedicated — project scan + sort             |

Only `position` is index-backed today. `tasks_assignee_due_idx` is
`(organization_id, assignee_id, due_date)` partial on `assignee_id IS NOT NULL AND completed_at IS
NULL`, so it cannot serve a project-scoped overdue sort: the measured plan is a Seq Scan of the
2,100 project rows plus a top-N Sort, 0.57 ms warm (one-off EXPLAIN, 2026-12-06; a reviewer run
measured 1.95 ms).
Page 2 is flat because the project is small enough to scan and sort, not because of an index. Before
10k tasks, add both `(project_id, created_at, id)` and `(project_id, due_date, id)` (partial on
`deleted_at IS NULL AND completed_at IS NULL`), built `CONCURRENTLY`.

The predicate is `(key, id) > ($n, $n+1)` for ascending sorts, generated by `buildKeysetWhere`; sort
keys are an allowlist in [`../apps/api/src/repositories/tasks.ts`](../apps/api/src/repositories/tasks.ts).

### Per-column query and Apollo cache

Each `BoardColumn` owns a `GET_BOARD_COLUMN_TASKS` query and calls `fetchMore` with `endCursor`. The
cache keys on `['projectId', 'filter']` and merges by cursor
([`../apps/web/src/lib/apollo.ts`](../apps/web/src/lib/apollo.ts)); DataLoaders keep a column page at
a fixed statement count. Changing a filter resets pagination by design. **Known defect:** an
optimistic move inserts a synthetic `optimistic:<id>` cursor that is never replaced, so a later
`fetchMore` can append a duplicate edge; dedupe by task id on merge, or refetch that column after a
confirmed move.

### Optimistic move with rollback

`moveTask` sends `expectedVersion`; `optimisticResponse` bumps `version` and `status`, and the cache
update moves the edge between columns in position order and adjusts `byStatus`
([`../apps/web/src/lib/board-cache.ts`](../apps/web/src/lib/board-cache.ts)). Apollo restores the
snapshot on rejection; `expectedVersion` turns a stale drag into `CONFLICT`, not a lost update.

### Permissions and RLS

Each request opens a transaction and sets the user with transaction-local
`set_config('app.current_user_id', $1, true)`; membership RLS scopes every row, the app role cannot
bypass it, and the service enforces the role matrix (viewers cannot move). Cross-tenant access returns
`NOT_FOUND`, never `FORBIDDEN`. `viewerRole` only decides what to render.

### Adoption order without this code

1. Measure the board end to end (requests, bytes, p50/p95) — the pre-rollout baseline.
2. Add the cursor codec and keyset predicate behind a flag; keep the existing fetch path.
3. Split the board into per-column queries; ship server filters and `taskSummary`.
4. Add optimistic `moveTask` with `expectedVersion` and rollback.
5. Re-measure and set budgets. Phases 4–6 did these steps here.

## 5. Performance targets (PROPOSED; reference column is MEASURED)

| Target                           | Budget                  | How measured            | Reference         |
| -------------------------------- | ----------------------- | ----------------------- | ----------------- |
| First board page, server p95     | ≤ 200 ms                | staging probe, 1 h p95  | 24.77 ms loopback |
| Filter change to fresh page p95  | ≤ 300 ms                | probe, filter then page | not measured      |
| Payload per 50-task page         | ≤ 35,000 B raw          | response bytes          | 27,738 B          |
| `taskSummary`                    | p95 ≤ 200 ms, ≤ 2,048 B | summary probe           | 25.61 ms, 1,118 B |
| Load-more page p95               | ≤ 30 ms staging         | page-2 probe            | 22.84 vs 24.77 ms |
| DnD optimistic feedback          | ≤ 100 ms to paint       | browser marks           | not measured      |
| DnD commit p95                   | ≤ 400 ms                | mutation RUM            | not measured      |
| Statements per page              | ≤ 15 (9 SELECTs)        | harness SQL counter     | 13 / 9            |
| Board interactive (6 × 50 cards) | p75 ≤ 2.0 s on 4G       | browser RUM             | not measured      |

The first row is ~8× the localhost baseline: a real request crosses TLS, a proxy, a network and a
colder cache, so it is a staging budget, not a production SLO. "Not measured" is an honest gap —
Phase 6 excludes browser render and the mutation path.

## 6. Rollout

- **Flag.** `board.perColumnPagination` needs one additive `organization_settings` column, exposed in
  the workspace query and evaluated per organization (then per project for large tenants).
- **Ship order.** (1) ship the settings column and expose the flag; (2) ship the client's
  `INVALID_INPUT` → reset-to-page-1 handler — cursor v2 is already live and the web app has none, so
  this is a client release item; (3) enable server-side.
- **Legacy path.** Here the paginated shape is the only path (`first` defaults to 50, clamps 1–100).
  A migrating team must _build_ the dual path for clients that omit `first`/`after`, keep it until
  old-client traffic is below 1%, then deprecate with a dated notice.
- **Canary.** Largest-project cohort first (1–5 projects, internal/first customer) — ascending task
  count never exercises the 2,000-task path — then 1% → 10% → 100% of organizations, 24 h per step.
- **Guardrails.** Roll back if page p95 exceeds the §5 first-page budget (200 ms) for two consecutive
  hours against the pre-rollout production baseline from step 1, or if 5xx > 0.5%, cursor
  `INVALID_INPUT` > 1%, move `CONFLICT` > 2%, or statements per page > 18. Rollback is a flag flip.
- **Telemetry.** Per-resolver p95, statements per request, response bytes, cursor-invalid rate,
  optimistic-rollback count, board-interactive p75, per-org task-count histogram.
- **Migration and comms.** Indexes (`CONCURRENTLY`) plus one additive settings column; no destructive
  change, no backfill. An admin note and support macro name the rollback command.

## 7. Risks and open questions

1. **Rank stability under concurrent moves.** The sort key _is_ the thing that moves: keyset prevents
   duplicates inside a page, but a card dragged across the cursor boundary by someone else can be
   missing until refresh. Version conflicts soften it; a snapshot read model (C) is the real fix —
   hence B's 4.
2. **Cursor invalidation.** Filter changes restart at page 1 by convention; mode changes return
   `INVALID_INPUT`. The UI must reset or users see an error.
3. **Summary staleness.** `taskSummary` is live at read time; the client copy is not, and optimistic
   moves can drift from another user's edits. Refetch on focus and after a mutation burst.
4. **Per-column fan-out.** 6–8 concurrent requests on first paint. The measured curve (60.26 req/s at
   concurrency 1, 169.49 at 10, 167.80 at 25; p95 21.24 → 66.43 → 188.86 ms) shows throughput
   plateauing as latency climbs. Defer offscreen columns; re-measure with real fan-out.
5. **Pool saturation.** The plateau fits the `max: 20` pool — each request holds a connection for its
   transaction — but that attribution is **not proven**. Pool-size variants and PgBouncer are open
   work.
6. **Single-machine benchmark limits.** Windows 11, Docker Desktop, loopback HTTP, no TLS, no proxy,
   no browser, no concurrent writers (A9). Absolute numbers are not SLOs.
7. **Multi-tab.** Two tabs hold independent caches; a move in one is invisible in the other until
   refetch, and both can submit stale `expectedVersion` values. Refetch on focus short term.

**Open questions.** Production p95 by tenant size? Filtered `totalCount` cost (a separate
`COUNT(*)`, unmeasured)? At 10,000 tasks, is C's projection cheaper than 6 columns × 20 pages?

## Appendix — measurement method and scope

The Phase 6 harness boots the real hardened app on an ephemeral loopback port, mints a dev token for
the `acme` owner, and POSTs GraphQL over HTTP; auth, RLS, transactions and JSON serialisation are
inside the wall time. Windows 11, Postgres 18.7 in Docker Desktop on the same host,
12 CPUs, Node 24.13.0, one project holding 2,100 of 2,400 tasks. Percentiles are nearest-rank over 20
iterations after 3 warmups; payloads are UTF-8 wire bytes; statement counts patch `pg` in the harness
only. No browser, network, TLS or concurrent writer is involved, so these numbers are relative to
this machine only (A9). Method and reproduce steps:
[`../docs/benchmarks/phase6-results.md`](../docs/benchmarks/phase6-results.md).
