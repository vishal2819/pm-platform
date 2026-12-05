# Task 3 — Apply critique fixes (C-2, C-1, SEC-1, SEC-2, SEC-3, I-5, ADR decisions)

**Context**: All these changes go into a single migration `0004_phase3_amendments.sql`. Update tests and ADRs.

## C-2: tasks DELETE policy → can_admin (or deny)

- Change `0002` policy `tasks_delete` from `USING (app.can_write(organization_id))` to `USING (app.can_admin(organization_id))` (or drop the policy entirely → deny-by-default). The service layer only ever soft-deletes via `UPDATE tasks SET deleted_at = now()`.
- Add negative RLS test: as a plain member (`can_write=true, can_admin=false`), `DELETE FROM tasks WHERE id = ...` returns 0 rows (RLS USING failure) or raises RLS error (WITH CHECK). The test should assert the member cannot delete. As admin, DELETE works.
- File: `apps/api/tests/phase3-amendments.test.ts` (or extend rls-rbac.test.ts? → new test file).

## C-1: activity_log org FK ON DELETE CASCADE

- Add: `ALTER TABLE activity_log ADD FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;`
- All existing rows are live-tenant rows → no data loss.
- Add to migration 0004 (DDL, additive).

## SEC-1: app.accept_invitation SECURITY DEFINER function

- Function signature: `app.accept_invitation(p_token_hash text) RETURNS membership_id uuid` (or the membership row).
- Owned by `pm_owner`, `SECURITY DEFINER`, `SET search_path = pg_catalog, public, pg_temp` (pg_temp last).
- Transaction body:
  1. Find pending + unexpired invitation by `token_hash = p_token_hash`.
  2. Resolve user by `invitation.email` → `users.id`.
  3. Insert `memberships (organization_id, user_id, role='member')`.
  4. Update invitation `state = 'accepted', accepted_at = now()`.
  5. Write activity_log row (actor = the invitee user, action = 'accept_invitation', etc.).
  6. Return the new membership id.
- Tests (pm_app with GUC set to the invitee user):
  - Valid token → success, membership created, activity row.
  - Expired token → failure (uniform error, no membership).
  - Already-accepted token → failure.
  - Token hash for wrong email (user doesn't match) → failure.
- Test file: `apps/api/tests/phase3-amendments.test.ts`.

## SEC-2: org_today — invoker rights (or membership gate)

- Option A (preferred): drop `SECURITY DEFINER`, keep `SET search_path = pg_catalog, public, pg_temp`, `LANGUAGE sql STABLE`. As invoker, it reads `organization_settings` under RLS (SELECT policy = any member). Cross-tenant call by a non-member → RLS returns 0 rows → `COALESCE(..., 'UTC')` picks UTC. This is the fix from the critique.
- Option B: keep SECURITY DEFINER but add `AND p_organization_id = ANY (app.current_org_ids())` inside.
- Implement Option A. Recreate the function without SECURITY DEFINER.
- Test: as globex owner, call `app.org_today(acme-org-id)` → must return UTC date (or 0 rows / COALESCE to UTC), NOT acme's timezone date. Add test to `phase3-amendments.test.ts`.

## SEC-3: Revoke DML on schema_migrations from pm_app

- `REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM pm_app;`
- (The migration runner uses `pm_owner`, so only SELECT remains for pm_app.)
- Add to migration 0004.

## I-5: Search contract = ILIKE + plan test

- Update `docs/QUERY_PATTERNS.md` and the schema header contract: search is `title ILIKE $1` (case-insensitive). NOT `lower(title) LIKE ...`.
- Add a plan test: `EXPLAIN (ANALYZE, BUFFERS) SELECT ... WHERE title ILIKE '%mobile%'` with `SET enable_seqscan = off;` — must show GIN `tasks_title_trgm_idx` is used, no seq scan. Test in `phase3-amendments.test.ts`.

## ADR decisions

- **S-2 / N-4**: Decide and record in a new ADR (next number = 0016). Two decisions:
  1. `taskSummary(projectId:)` — make `projectId` REQUIRED in the GraphQL SDL (drop "across the caller's projects when omitted"). Cross-org aggregates served by a future materialized counter (Part 3) or a hard-capped endpoint. Update `part1/schema.graphql` and `docs/QUERY_PATTERNS.md`.
  2. `Query.organizations` and `Organization.labels` — bound them:
     - `organizations`: hard service cap of 10 orgs per user (service-layer check in `createOrganization`, not DB). Document in ADR + SDL header.
     - `labels`: service cap of 100 labels per org (or 50). Document in ADR.
     - These caps are product limits, enforced in service layer (not DB constraints), so they don't require migrations. But record them in ADR 0016.

**Deliverables**:

- `apps/api/src/db/migrations/0004_phase3_amendments.sql` — all DDL/function changes.
- `apps/api/tests/phase3-amendments.test.ts` — all negative tests, boundary tests, plan tests.
- `docs/adr/0016-bounded-queries.md` — new ADR.
- Updated `part1/schema.graphql` (taskSummary projectId required, SDL header caps noted).
- Updated `docs/QUERY_PATTERNS.md` (search = ILIKE, org_today invoker note).

**Global constraints**: Postgres 18.7-alpine, `pm_app` RLS, all migrations forward-only. Tests must pass on a reset-and-re-migrated dev DB (`npm run db:migrate` on `pm`). All gates green.
