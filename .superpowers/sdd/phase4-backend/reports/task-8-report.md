# Task 8 — Comprehensive Tests (Phase 4 Backend)

Date: 2026-12-05
Scope: add the missing tests from `briefs/task-8-tests.md`; no commits.

## Summary

- 8 new test files + 2 shared test helpers (`tests/helpers/http.ts`, `tests/helpers/fixtures.ts`).
- **52 new API tests** (existing API suite: 160 → now **212 tests / 21 files**).
- 1 production bug found and fixed with a one-line root-cause change (details below).
- `rate-limit.test.ts` deliberately not created: `tests/hardening.test.ts` already covers all
  three required budgets.

## Coverage table

| Brief item                  | Status                        | Where / reason                                                                                                                                                                                                                                                          |
| --------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Cross-tenant negatives   | **New**                       | `tests/cross-tenant.test.ts` (13 tests). All operations from the brief table, plus nested `task → project → organization` and `organization → projects`.                                                                                                                |
| 2. N+1 query count          | **New**                       | `tests/n-plus-one.test.ts` (3 tests). 100 tasks × assignee + 3 labels + status + project = exactly 5 business statements; 10 vs 100 rows is identical; project-filtered path bounded at 7.                                                                              |
| 3. Cursor tamper            | **New**                       | `tests/cursor.test.ts` (9 tests). Round-trip, flipped signature, wrong version, wrong kind, malformed input, cross-tenant replay over HTTP. TTL skipped: not implemented in `lib/cursor.ts`.                                                                            |
| 4. Pagination across ranks  | **New**                       | `tests/pagination.test.ts` (2 tests) through the real GraphQL keyset path over `'0','1','A','a'` (C byte order). `tests/phase2-amendments.test.ts` already covers the same ranks with hand-written SQL; this adds the API/cursor path.                                  |
| 5. Conflict paths           | **New**                       | `tests/conflict.test.ts` (5 tests): stale update/move, concurrent move (one winner), deleteStatus with tasks, last-owner removal. Service-level versions already exist in `policy.test.ts` / `phase1-amendments.test.ts`; this exercises HTTP + error mapping.          |
| 6. Aliased abuse            | **New**                       | `tests/alias-abuse.test.ts` (2 tests). 100 `taskSummary` aliases → `INVALID_INPUT`; nested `first` multiplication → `INVALID_INPUT` (complexity) while the small form is accepted.                                                                                      |
| 7. Auth edge cases          | **New**                       | `tests/auth-edge.test.ts` (8 tests): missing header, expired, bad signature, wrong issuer, wrong audience, deleted user, malformed Bearer, control. Unit-level versions exist in `src/lib/auth.test.ts`; this proves the uniform `UNAUTHENTICATED` behaviour over HTTP. |
| 8. Search/filter validation | **New**                       | `tests/filters.test.ts` (10 tests): search 1 char / 101 chars, boundary 2 and 100, literal `%` / `_` / `\`, unassignedOnly+assigneeIds, invalid UUIDs in three filter arrays.                                                                                           |
| 9. Rate limiting            | **Skipped (already covered)** | `tests/hardening.test.ts` already asserts per-IP `RATE_LIMITED` + `retryAfterMs`, per-user `RATE_LIMITED`, and the hourly `createOrganization` budget via `consumeOrgCreateRateLimit`. Copying it would add no coverage.                                                |

### Brief deviations (actual contract beats the table)

- Nullable SDL fields return `null`, not an error: `task(id:)`, `project(id:)`, `organization(id:)`.
  The tests assert `null` and no leaked row; non-null fields and mutations assert `NOT_FOUND`.
  This matches ADR 0004 (“no existence leaks”) while respecting the frozen SDL nullability.
- `tasks(projectId: OrgBProjectId)` is `NOT_FOUND` (the project lookup is RLS-scoped); an
  Org B `statusIds` filter without `projectId` returns an empty connection. Both behaviours are
  asserted.
- `MAX_ALIAS_AMPLIFICATION` is 20 and `taskSummary` costs 25 + nested `total`; 100 aliases trip
  the static cost budget (20 × 26 > 500) before the alias counter. The test accepts either
  `complexity exceeds` or `expensive-field/alias`, both `INVALID_INPUT`, as the brief requires.

## Test-only hook (N+1)

`pg` has no pool-level query event. The smallest reliable hook is a temporary wrapper on
`Client.prototype.query` (every pooled client is a `Client`), installed in
`n-plus-one.test.ts` and restored in `afterAll`. Production code is untouched. The wrapper
records SQL text; transaction control, `set_config`, and the pre-execution auth lookup
(`SELECT * FROM users WHERE id = $1`) are filtered out because they do not grow with page size.
The test asserts both exactly 5 business statements and that the 10-row and 100-row requests
produce the same count and one batch query per relation.

## Production bug found and fixed

`apps/api/src/repositories/tasks.ts` used `SELECT app.rank_initial_positions(1)[1]`, which is
invalid PostgreSQL syntax (array subscript needs parentheses around a function expression).
Consequences: creating a task in an empty column, or moving a task into an empty column, threw
`syntax error at or near "["`; the retry path then hit an aborted transaction and masked it as
`INTERNAL`. The conflict test exposed it on the first `moveTask` to an empty status.

Fix (one line, no behaviour change beyond making the existing path work):

```ts
'SELECT (app.rank_initial_positions(1))[1] AS initial',
```

This is the only production file changed. Documented here per the task rules.

## Commands and results (MEASURED, this machine)

| Gate         | Command                                   | Result                                                                           |
| ------------ | ----------------------------------------- | -------------------------------------------------------------------------------- |
| Lint         | `npm run lint`                            | pass, 0 errors / 0 warnings                                                      |
| Format       | `npm run format:check`                    | pass, all files use Prettier style                                               |
| Typecheck    | `npm run typecheck`                       | pass (api + web)                                                                 |
| Tests        | `npm run test --workspace @pm/api`        | **212 passed / 21 files**, 35.89 s                                               |
| Build        | `npm run build`                           | pass (api tsc; web Vite 907.94 kB / 268.15 kB gzip, existing chunk-size warning) |
| Schema drift | `npm run schema:check`                    | `part1/schema.sql matches the migrations.`                                       |
| Prod audit   | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                                                |

Per-file new-test counts: cross-tenant 13, N+1 3, cursor 9, pagination 2, conflict 5,
alias-abuse 2, auth-edge 8, filters 10 — **52 new tests**.

## Notes / residual items

- Node prints one `pg` deprecation warning during the N+1 test (“client.query() while already
  executing a query”) because four loader batches flush concurrently on the same request
  client. This is existing production behaviour (pg queues them); the test does not mask it.
- No web files, docs, ADRs, or `ai-transcript/` were modified. Changes are left uncommitted.
- Pre-existing working-tree changes from other tasks (web, docs, progress, package-lock) were
  not touched.
