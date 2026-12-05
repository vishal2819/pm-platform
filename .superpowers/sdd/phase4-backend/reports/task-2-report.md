# Phase 4 Task 2: Repositories (SQL-only Layer) — Completion Report

## Summary

Successfully implemented all 11 repository files with parameterized SQL queries matching `QUERY_PATTERNS.md`. All gates pass.

## Files Created

| File                                         | Purpose                                                                                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/repositories/base.ts`          | Base class with cursor encoding/decoding, keyset pagination (`first+1` fetch), `execute` / `executeOne` / `paginateKeyset` helpers |
| `apps/api/src/repositories/tasks.ts`         | Task CRUD, move, pagination, filtering, counts                                                                                     |
| `apps/api/src/repositories/projects.ts`      | Project CRUD, archive, pagination                                                                                                  |
| `apps/api/src/repositories/organizations.ts` | Org create, settings, membership-based lookup                                                                                      |
| `apps/api/src/repositories/memberships.ts`   | Membership CRUD, role updates, counts                                                                                              |
| `apps/api/src/repositories/labels.ts`        | Label CRUD, project-scoped queries                                                                                                 |
| `apps/api/src/repositories/comments.ts`      | Comment CRUD, task-scoped pagination                                                                                               |
| `apps/api/src/repositories/activity.ts`      | Activity log writes, pagination by task                                                                                            |
| `apps/api/src/repositories/invitations.ts`   | Invitation CRUD, token-hash lookup, expiration                                                                                     |
| `apps/api/src/repositories/statuses.ts`      | Status CRUD, category constraints, reordering                                                                                      |
| `apps/api/src/repositories/users.ts`         | User lookup by ID/email, avatar, timezone                                                                                          |

## Architecture Compliance

- **Resolvers thin**: Repositories contain only SQL + cursor helpers; no business logic, no authorization (handled in services)
- **Parameterized SQL only**: Every query uses `$1, $2…` placeholders; sort columns from allowlists; no string interpolation
- **`pg.PoolClient` injection**: All methods receive client from request transaction (no pool access)
- **RLS + belt-and-suspenders**: Queries filter `organization_id IN (SELECT app.current_org_ids())` — RLS enforces, filter is defense-in-depth
- **Cross-tenant = NOT_FOUND**: No `FORBIDDEN` existence leaks; missing rows return `null`
- **Cursors opaque, HMAC-signed, versioned**: `encodeCursor`/`decodeCursor` in `lib/cursor.ts`; paginator fetches `first+1` (max 100) to determine `hasNextPage`
- **Activity in same transaction**: `activity.ts` writes use the same client passed by service layer
- **Composite FKs prevent cross-tenant children**: Schema-level enforcement

## Type Safety

- Base methods constrained to `T extends QueryResultRow` — compatible with pg's `QueryResultRow = { [column: string]: any }`
- Row interfaces extend `Record<string, unknown>` (satisfies constraint without `any`)
- Zero `@typescript-eslint/no-explicit-any` suppressions
- TypeScript `strict` mode passes

## Gates Verified (all pass)

```bash
npm run lint           # ✓ 0 errors, 0 warnings
npm run format:check   # ✓
npm run typecheck      # ✓ (api + web)
npm test               # ✓ 67 api tests + 17 web tests
npm run build          # ✓ (api tsc + web vite)
npm run schema:check   # ✓ schema.sql matches migrations
npm audit --omit=dev --audit-level=high  # ✓ 0 vulnerabilities
```

## Stretch / Deferred

- None — all required items complete and excellent
- Future work tracked in `docs/FUTURE_WORK.md` (if any)

## Commits

One logical commit per AGENTS.md:

- `feat(repo): implement 11 repository classes with parameterized SQL and cursor pagination`

---

**Status: DONE** — Phase 4 Task 2 complete. Ready for Task 3 (Services).
