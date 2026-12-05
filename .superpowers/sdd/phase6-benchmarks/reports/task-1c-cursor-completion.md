# Task 1c report — cursor correctness completion

**Status: DONE** — changes left uncommitted in the working tree. Nothing under `apps/web/**`,
`package-lock.json`, `apps/api/scripts/bench/**` or `docs/benchmarks/results/**` was touched.

## Changed files

| File | Change |
| --- | --- |
| `apps/api/src/lib/cursor.ts` | `KeysetParamCast` allowlist union; `mode` on `encodeCursor`/`DecodedCursor`, included in the HMAC; `buildKeysetWhere` cast typed; `buildKeysetWhereBefore` deleted |
| `apps/api/src/repositories/base.ts` | Forwards `mode`; typed cast parameter |
| `apps/api/src/repositories/tasks.ts` | Exported `TaskSortMode` + `taskSortMode` (single source of truth); one `TASK_SORT_SPECS` table drives column/order/cursor-key/cast |
| `apps/api/src/services/task-service.ts` | Mode-aware cursor decode + `INVALID_INPUT` on sort-mode change; encodes mode; signs comments/activity cursors from `cursor_key` |
| `apps/api/src/repositories/comments.ts` | `CommentCursorRow`, `created_at::text AS cursor_key`, `::timestamptz` cast |
| `apps/api/src/repositories/activity.ts` | `ActivityCursorRow`, `created_at::text AS cursor_key`, `::timestamptz` cast |
| `apps/api/src/repositories/projects.ts` | `ProjectCursorRow`, `created_at::text AS cursor_key`, `::timestamptz` cast |
| `apps/api/src/repositories/memberships.ts` | `MembershipCursorRow`, `created_at::text AS cursor_key`, `::timestamptz` cast |
| `apps/api/src/services/org-service.ts` | Signs project cursor from `node.cursor_key`; membership from `node.cursor_key` with `user_id` as the tiebreak id |
| `apps/api/tests/cursor.test.ts` | HTTP-replayed task cursors now pass their sort mode (`position` / `created_at`) |
| `apps/api/tests/pagination.test.ts` | Five new traversal/replay regression tests + one traversal helper |

## Per-fix rationale

### 1. Same `Date` round-trip for the other four keyset cursors

`comments`, `activity`, `projects` and `memberships` still did `SELECT *` and signed
`node.created_at`, which `pg` returns as a JS `Date`. The payload therefore stored
`Date.toISOString()` (millisecond precision) while the HMAC was computed over
`Date.toString()`, so the returned `endCursor` always failed verification on the next request
(`INVALID_INPUT`), and microseconds were lost besides.

Each repository now selects the DB's own text as `cursor_key` (`SELECT *, created_at::text AS
cursor_key`), returns a `…CursorRow` type with a required `cursor_key` (mirroring
`TaskCursorRow`), and passes `'::timestamptz'` so only the parameter is cast. The services sign
from `cursor_key`. Membership keeps `user_id` as the id component. SQL stays parameterized.

### 2. Sort-mode tagging of task cursors

The payload recorded the key but not the ordering, so a `position` cursor replayed without the
status filter hit `'000001'::timestamptz` (a 500), and a `created_at` cursor replayed under
`overdue` silently returned a page for the wrong ordering.

`encodeCursor(kind, key, id, mode?)` stores `m` and signs it (`mode ?? ''`), so it cannot be
tampered with. `decodeCursor` recovers `mode?` and verifies mode-less cursors with the empty
mode, leaving old comment/activity/project/membership cursors valid.

`taskSortMode(projectId, filter)` is now the only predicate deciding the ordering; both
`findMany` and `TaskService.listTasks` call it. A task cursor whose recorded mode differs from
the current mode throws `invalidInput('Sort order changed; restart pagination')` (4xx
`INVALID_INPUT`, not a 500 and not a silently wrong page).

Consequence: task cursors minted before this change carry no mode and are rejected with
`INVALID_INPUT`; without the mode recorded the server cannot know which ordering they describe,
so rejecting is the only safe option.

### 3. Typed cast

`primaryParamCast` is `KeysetParamCast = '' | '::timestamptz' | '::date'` in both
`lib/cursor.ts` and `BaseRepository`, so an arbitrary string cannot reach the SQL template.

### 4. Deleted `buildKeysetWhereBefore`

Zero callers, did not forward the cast, latent trap.

### 5. Comment accuracy

The `buildKeysetWhere` doc comment no longer claims the cast "keeps the index usable". It now
says the column side is left uncast so whatever index applies stays eligible, and states that
only the `position` ordering is actually index-backed.

## Regression tests (`apps/api/tests/pagination.test.ts`)

All via the real HTTP app and existing owner fixtures, page size ≤ 2, following `endCursor` to
termination and asserting every intermediate request has no `errors` (so the page-N cursor is
demonstrably accepted). `traverse` fails if pagination exceeds 10 pages.

| Test | Coverage |
| --- | --- |
| `due_date keyset pagination` | 3 tasks with `dueDate` 2026-01-01/02/03 inserted out of order, `filter: { overdue: true }` (the due-date sort path), `first: 2`; exact order, no duplicates, termination |
| `task cursor sort-mode tagging` | `position` cursor obtained with `filter: { statusIds: [...] }`, replayed without the filter; asserts `INVALID_INPUT` (explicitly not `INTERNAL`) |
| `comment keyset pagination` | 3 comments, two sharing `…100001` microseconds, DESC order; exact order (id tiebreak), no duplicates, termination |
| `activity keyset pagination` | 3 activity rows with distinct microseconds, DESC; exact order, no duplicates, termination |
| `project keyset pagination` | 3 projects with explicit `created_at`, ASC plus the setup project created "now"; exact order, no duplicates, termination |
| `membership keyset pagination` | 3 extra members with explicit `created_at`, ASC plus the fixture owner created "now"; exact order via `user.id`, no duplicates, termination |

Rows needing explicit timestamps are inserted directly through the existing owner pool in the
test; no new fixture helper was needed.

## Pre-fix failure evidence (MEASURED)

Method: stashed only the touched `apps/api/src` files (`git stash push -- <paths>`), which
returned them to `HEAD` (the pre-`created_at`-fix behaviour), ran the new tests, then
`git stash pop`. Web work and benchmark files were never stashed or modified.

- **Comments traversal** — `npm run test --workspace @pm/api -- tests/pagination.test.ts -t "comment keyset pagination"`:
  `1 failed | 8 skipped`, `AssertionError: expected [ { …(3) } ] to be undefined`
  at `tests/pagination.test.ts:220:25` (the `expect(body.errors).toBeUndefined()` inside
  `traverse`, called from `tests/pagination.test.ts:328:19`). Server log:
  `INVALID_INPUT — Invalid or tampered pagination cursor`, thrown by
  `decodeCursorStrict` for the page-1 cursor signed from a `Date`.
- **due_date traversal** — same command with `-t "due_date keyset pagination"`:
  `1 failed | 8 skipped`, `AssertionError: expected [ { …(3) } ] to be undefined`
  at `tests/pagination.test.ts:220:25` (called from `tests/pagination.test.ts:265:19`). Server
  log: `INVALID_INPUT — Invalid or tampered pagination cursor` from `TaskService.listTasks`,
  because the cursor was signed from `String(node.due_date)`.

After restoring, both pass.

## Targeted run (final state, MEASURED)

```
npm run test --workspace @pm/api -- tests/pagination.test.ts
Test Files  1 passed (1)
     Tests  9 passed (9)

npm run test --workspace @pm/api -- tests/pagination.test.ts tests/cursor.test.ts
Test Files  2 passed (2)
     Tests  18 passed (18)
```

## Gates (final state, MEASURED)

| Gate | Result |
| --- | --- |
| `npm run lint` | pass, 0 warnings |
| `npm run format:check` | `All matched files use Prettier code style!` |
| `npm run typecheck` | pass (`@pm/api` + `@pm/web`) |
| `npm test` | `@pm/api`: 22 files / 225 tests passed; `@pm/web`: 5 files / 17 tests passed |
| `npm run build` | pass (tsc + vite) |
| `npm run schema:check` | `part1/schema.sql matches the migrations.` |
| `npm audit --omit=dev --audit-level=high` | `found 0 vulnerabilities` |

## Uncovered / concerns

- No GraphQL schema or API-contract change; cursors remain opaque strings, so the added `m`
  field is internal only.
- All four newly fixed cursor kinds were exercised over HTTP; nothing was skipped.
- `cursor.test.ts` builds task cursors through `encodeCursor` and therefore had to start passing
  a mode. Its tenant-isolation assertions are unchanged in intent.
- Microsecond ties are covered for comments only; activity/project/membership use distinct
  timestamps. The tie-break mechanism is shared (`buildKeysetWhere`), so this is representative,
  not exhaustive.
- The `position` sort is the only ordering with a matching index for these keyset predicates;
  the comment now says so instead of implying otherwise.

## Review fixes

Applied the four `APPROVE WITH FIXES` items in the working tree (still uncommitted).

### 1. Cursor version 2 and ADR updates

- `CURSOR_VERSION` is now `'2'`. The signed input is `version|kind|primaryKey|id|mode`, so
  mode-less cursors sign with a trailing `|`. Version-1 cursors minted by the previous build are
  rejected fail-closed as `INVALID_INPUT`; no migration.
- `docs/adr/0019-cursor-format.md`: payload documented as `v,k,p,i,m?,s`; signature covers
  `v|k|p|i|m`; `m` is optional and absent for non-task kinds; verification requires `v === "2"`
  and a string `m` when present; added the version-2 no-downgrade paragraph; rewrote the two
  passages that said the signature covers only the position.
- `docs/adr/0018-keyset-pagination.md`: cost note now says task cursors are mode-tagged and a
  mode mismatch returns `INVALID_INPUT`; the accepted same-mode filter-change gap is unchanged.
- `apps/api/tests/cursor.test.ts`: round-trip expects version `'2'`; the unknown-version case
  uses `'3'`; added an explicit version-1 rejection test.

### 2. Wall-clock independence

- due-date/overdue test derives its three due dates from `app.org_today($orgId) - 5/4/3` — the
  same clock the overdue filter uses — so it is overdue on any date.
- projects test inserts seeds with `CURRENT_TIMESTAMP - $n::interval` (3/2/1 days); the
  `now`-created setup project still sorts last.
- memberships test inserts seeds with `CURRENT_TIMESTAMP - $n::interval` (3/2/1 days); the
  `now`-created owner membership still sorts last.
- The comments test keeps its explicit microsecond-tied `created_at` values (order-only, no
  wall-clock comparison).

### 3. Missing mode-binding tests

- Codec: `binds the sort mode to the signature` mints a `position` task cursor, strips `m`, then
  flips it to `due_date` — both without re-signing — and asserts `decodeCursor` returns `null`
  (plus `INVALID_INPUT` via `decodeCursorStrict`).
- HTTP: `rejects a created_at cursor replayed under the overdue (due_date) sort` obtains an
  unfiltered `created_at` cursor and replays it with `filter: { overdue: true }`, asserting
  `INVALID_INPUT` (the existing `position → created_at` test is kept).

### 4. Same-`due_date` tie

The overdue traversal now has 4 tasks: one earliest date, **two sharing the middle date**, one
latest date, inserted in shuffled order, page size 2. Expected order is earliest, then the two
tied ids ascending (id tiebreak), then latest; the tie is split across pages, and a set-size
assertion proves each row appears exactly once.

### Pre-fix evidence for the two new tests (MEASURED)

- Codec mode binding — temporarily made `encodeCursor`/`verifySignature` ignore `mode`, then
  `-t "binds the sort mode"`: `1 failed | 10 skipped`,
  `AssertionError: expected { version: '2', kind: 'task', …(2) } to be null` at
  `tests/cursor.test.ts:75:55` (the stripped-`m` assertion).
- `created_at → due_date` replay — temporarily removed the sort-mode guard in `listTasks`, then
  `-t "created_at cursor replayed under the overdue"`: `1 failed | 9 skipped`,
  `AssertionError: expected undefined to be 'INVALID_INPUT'` at
  `tests/pagination.test.ts:344:55` — i.e. pre-fix the request silently returned a page instead
  of erroring.

Both temp edits were restored; `git stash list` is empty and the working tree matches the
pre-evidence state.

### After fixes (MEASURED)

Targeted: `npm run test --workspace @pm/api -- tests/pagination.test.ts tests/cursor.test.ts` →
`Test Files 2 passed (2)`, `Tests 21 passed (21)`.

| Gate | Result |
| --- | --- |
| `npm run lint` | pass, 0 warnings |
| `npm run format:check` | `All matched files use Prettier code style!` |
| `npm run typecheck` | pass (`@pm/api` + `@pm/web`) |
| `npm test` | `@pm/api`: 22 files / 228 tests passed; `@pm/web`: 5 files / 17 tests passed |
| `npm run build` | pass (tsc + vite) |
| `npm run schema:check` | `part1/schema.sql matches the migrations.` |
| `npm audit --omit=dev --audit-level=high` | `found 0 vulnerabilities` |
