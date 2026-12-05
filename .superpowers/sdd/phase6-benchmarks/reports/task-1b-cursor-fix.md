# Task 1b report — created_at cursor fix

**Status: DONE** (changes left in the working tree; nothing committed). No benchmark files touched.

## Root cause

Two defects in `TaskService.listTasks`, both from round-tripping `timestamptz` through a JS `Date`:

1. **Signature/payload mismatch.** `pg` parses `timestamptz` into a `Date`. `encodeCursor` signed
   `` `${primaryKey}` `` (`Date.toString()`), but `JSON.stringify({ p: primaryKey })` stored
   `Date.toISOString()`. `decodeCursor` re-signed the stored ISO form, so every `endCursor` for
   `created_at`/`due_date` sort failed HMAC verification → `INVALID_INPUT`.
2. **Millisecond truncation.** `Date` keeps only milliseconds; `timestamptz` keeps microseconds.
   A keyset predicate built from the truncated value re-reads every row in the same millisecond,
   so a client following `endCursor` can loop forever.

`filter: { statusIds: [...] }` switches to `position` (a string) and hid both, which is why the
existing tests passed.

## Fix

- `apps/api/src/repositories/tasks.ts` — `findMany` selects the exact sort-key text for all three
  modes: `t.created_at::text`, `t.due_date::text`, `t.position` as `cursor_key`. Rows are typed
  `TaskCursorRow` (`TaskRow` + required `cursor_key`); `TaskRow.cursor_key` is optional.
- `apps/api/src/services/task-service.ts` — cursors are signed from `node.cursor_key` for every
  sort mode, so signature and payload are the same exact DB text.
- `apps/api/src/lib/cursor.ts` + `repositories/base.ts` — `buildKeysetWhere` takes an optional
  `primaryParamCast` appended to the placeholder only (`$n::timestamptz`, `$n::date`, none for
  `position`). The column side is never cast, so the `(created_at, id)` / `(due_date, id)` /
  `(position, id)` indexes stay usable. SQL stays parameterized.
- `apps/api/tests/helpers/fixtures.ts` — `createTask` accepts optional `createdAt`, inserted as
  `COALESCE($9::timestamptz, now())`.
- No GraphQL shape or API contract change.

## Regression test

`apps/api/tests/pagination.test.ts` → `created_at keyset pagination` inserts 4 tasks with explicit
`created_at` (`…123456`, `…123457`, `…123458`, `…124001`, same second), requests
`tasks(projectId, first: 2)` over real HTTP, follows `endCursor` to termination, and asserts the
page-1 cursor is accepted (no `errors`), every task is returned exactly once, order is correct,
and the traversal terminates in under 10 pages.

Failure before fix (service temporarily reverted to signing `String(node.created_at)`):
`3 failed (3)` in the file — page-2 requests returned `INVALID_INPUT: Invalid or tampered
pagination cursor`.

## Gates (all run from repo root, final state)

| Gate | Result |
| --- | --- |
| `npm run lint` | pass, 0 warnings |
| `npm run format:check` | `All matched files use Prettier code style!` |
| `npm run typecheck` | pass (api + web) |
| `npm test` | api 22 files / 219 tests passed; web 5 files / 17 tests passed |
| `npm run build` | pass (tsc + vite) |
| `npm run schema:check` | `part1/schema.sql matches the migrations.` |
| `npm audit --omit=dev --audit-level=high` | `found 0 vulnerabilities` |

Targeted: `npm run test --workspace @pm/api -- tests/pagination.test.ts` →
`Test Files 1 passed (1)`, `Tests 3 passed (3)`.

## Note

The same `Date`-round-trip pattern still exists for `comments`, `activity`, `projects` and
`memberships` cursors; out of scope here and unchanged. Remove `resealTaskCursor` from the harness
once its owner is ready.
