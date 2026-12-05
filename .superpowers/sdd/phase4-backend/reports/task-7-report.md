# Task 7 — Role Matrix (extend `authorization.ts`) — Report

**Status:** DONE (working tree, not committed)
**Date:** 2026-12-05
**Module:** `apps/api/src/services/authorization.ts` (ADR 0008 names this file; no `policy.ts` created)

## What changed

| File                                       | Change                                                                                                                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/services/authorization.ts`   | Kept all exports/names (`canPerform`, `requireOrgMembership`, `authorizeOrgAction`, `ROLE_ALLOW_MAP`, 14 actions). Documentation of the matrix ↔ ADR rows. No new actions. |
| `apps/api/src/services/org-service.ts`     | `inviteMember` uses `member:invite`; ownership checks use `member:manage_owner`; last-owner trigger mapped to CONFLICT; reads use `org:read`.                              |
| `apps/api/src/services/task-service.ts`    | `deleteComment` uses the matrix (`delete_any` / `delete_own`) instead of inline role checks; reads use `org:read`.                                                         |
| `apps/api/src/services/project-service.ts` | `getProject` read uses `org:read`.                                                                                                                                         |
| `apps/api/tests/policy.test.ts`            | **New**: exhaustive matrix (4 roles × 14 actions), ownership cases, 13 service/DB integration checks.                                                                      |

## Matrix diff vs. the brief's 18-action vocabulary

The ADR table is authoritative; the brief's vocabulary was treated as guidance. **No actions were
added and none removed.** Rationale per candidate from the brief:

- `read:*` granular actions — not added. Every ADR read row (org, projects, tasks, comments,
  activity) grants the same cell to all four roles; `org:read` already exists and now **is
  consumed** by every read service path. Eight more actions would be four identical rows of dead
  cells.
- `create:organization` — not added. Organization creation is the bootstrap path
  (`app.create_organization` under RLS): the caller has no membership, so no role exists to
  consult. It is gated by authentication + rate limit, not by the role matrix.
- `touch:owner-membership` — already present as `member:manage_owner`; kept (rename churn was not
  worth it) and made **consumed** by `updateMemberRole` / `removeMember`.
- `read:invitations` — not added. Invitations are admin+ only (RLS `invitations_select`) and there
  is no read path in the frozen SDL; `org:read` explicitly excludes them.
- `write:activity` — not added. Activity rows are written inside the transaction of an already
  authorized change; there is no standalone activity mutation.

Resulting matrix: **14 actions × 4 roles = 56 cells**, all asserted. `comment:edit_own` and
`org:delete` remain as ADR product rules with no API path yet (SDL has no `updateComment` /
`deleteOrganization`); this is documented in the module so they are not mistaken for oversights.

## Gaps found by the audit and fixed

1. **Last-owner guard mapped the wrong SQLSTATE.** `enforce_last_owner` raises `23514`
   (check_violation); the service caught `P0001`, so demoting/removing the final owner surfaced as
   `INTERNAL` instead of `CONFLICT`. Both call sites now map `23514` → `CONFLICT`. The trigger
   remains the authoritative, race-safe backstop (`FOR UPDATE` on the organization row); a
   service-side count-then-write would be racy and require a repository change (out of scope).
2. **`deleteComment` did authorization inline and wrongly.** A viewer was rejected with
   `INVALID_INPUT`, and a member deleting their own comment bypassed the policy entirely. Now:
   `delete_any` OR `delete_own` with matching author; denial is `FORBIDDEN` (also the ADR rule for
   “resource you may read but not mutate”).
3. **`inviteMember` let members invite** whenever `members_can_invite` was on, contradicting the
   ADR table, PROGRESS §“Invitations are admin+ only”, and RLS — the insert would have failed in
   the database with a raw RLS error. Now gated by `member:invite` (owner/admin).
4. **`updateMemberRole` / `removeMember` re-derived ownership inline** (`role === 'owner'`), a
   second policy path. Both now use `canPerform(role, 'member:manage_owner')`. Covers “admin cannot
   promote self to owner”, “admin cannot edit/remove the owner”.
5. **`org:read` was a dead matrix cell.** Read paths (`listMembers`, `listProjects`, `getProject`,
   `getTask`, `listTasks`, `getTaskSummary`) now authorize `org:read`, so reads are matrix-checked
   rather than only membership-checked. Behavior is unchanged (all four roles read), and a future
   role that should not read now has a cell to turn off.

Verified as already correct: viewer is read-only; member writes tasks/comments; admin manages
labels, statuses, projects, settings, memberships, invitations; owner additionally controls
owner-membership; cross-tenant mutations return `NOT_FOUND` (tested for org and task).

## Tests

`apps/api/tests/policy.test.ts` — **75 tests, all passing**:

- 56 data-driven cells (`it.each`) asserting `canPerform(role, action, ownership)` for every
  role × action. The expectation table is typed `Record<PolicyAction, Record<MembershipRole, boolean>>`,
  so adding an action or role without a cell is a **typecheck** failure, not an untested path.
- Ownership: matching/mismatching/absent actor for `comment:edit_own` / `comment:delete_own`;
  viewer denied all comment writes even with matching ownership; only admin/owner may
  `comment:delete_any`.
- Integration against real Postgres (app role + RLS): viewer cannot create task/comment; member
  writes tasks but not labels; member deletes only own comment; admin moderates comments but
  cannot touch/promote/remove the owner; owner may demote another admin; **last-owner demote and
  remove both return `CONFLICT`**; member cannot invite; cross-tenant org and task mutations are
  `NOT_FOUND` (asserted, not `FORBIDDEN`).

## Gates (run this machine, 2026-12-05)

| Gate         | Command                                   | Result                                             |
| ------------ | ----------------------------------------- | -------------------------------------------------- |
| Lint         | `npm run lint`                            | 0 errors, 0 warnings                               |
| Format       | `npm run format:check`                    | clean                                              |
| Typecheck    | `npm run typecheck`                       | clean (api, web)                                   |
| Tests        | `npm test`                                | **177 passed** (API 160/13 files + web 17/5 files) |
| Build        | `npm run build`                           | api tsc + web vite pass                            |
| Schema drift | `npm run schema:check`                    | `part1/schema.sql matches the migrations`          |
| Prod audit   | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                  |

Test count before Task 7 was 84 (API 67 + web 17); the new file adds 75 (API 160 includes the
13 files from the parallel resolver work already in the tree).

## Concerns / follow-ups (not fixed here)

1. **`membersCanInvite` is now inert.** The setting is still persisted and exposed in GraphQL,
   but the ADR matrix (and RLS) make invitations admin+ only. Either the setting should be removed
   in Task 9 docs/schema work or the ADR amended — leaving it as a toggle that does nothing is a
   UX lie.
2. **`listComments` / `listActivity` have no explicit service-level check** — their signatures do
   not take a `userId` and the resolvers (out of scope for Task 7) do not pass one. RLS still
   scopes them to the caller’s organizations, and they are nested under an authorized `Task`. A
   future signature change should route them through `org:read`.
3. **`getTask` / `getProject` return `null`** for a resource outside the tenant rather than
   throwing `NOT_FOUND`. No existence leak (indistinguishable from “missing”), but stricter than
   the ADR wording. Left alone because the SDL fields are nullable and the behavior is deliberate.
4. **PROGRESS.md not updated** (docs are Task 9) and it currently says “4×18 role×action test
   matrix”. The delivered matrix is 4×14 by design (see above); the report is the source of truth
   for that deviation.
5. Working tree also contains unrelated web/docs/package-lock changes from parallel agents; none
   were touched by this task.
