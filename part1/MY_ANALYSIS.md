<!-- Draft generated from the scaffold's G1-G8 notes and repo evidence; candidate to review and own before submission. -->

# Part 1.3 — My Analysis

## 1. Where I agree, and why

N-2 was "reasoned"; the code confirms it: `Task.comments` and `Task.activity` are per-task connections (`part1/schema.graphql:203-204`), and the resolver calls `listComments`/`listActivity` once per parent (`apps/api/src/graphql/schema.ts:522-568`, `apps/api/src/services/task-service.ts:524-550`). `loaders.ts` (23-34) batches users, projects, statuses and labels, but not comments or activity, so 100 cards mean 100+100 queries.

S-1 follows from the DDL: `tasks_summary_idx` keys on `(organization_id, project_id)` with `due_date` only `INCLUDE`d (`0001_init.sql:190-192`), and `completed_at` lives only in the assignee index's partial predicate (`0003_phase2_amendments.sql:59-63`). Neither column can be skipped for the project summary, so the scan is what the schema predicts.

SEC-1 was real: `invitations_select` is `can_admin` (`0002_row_level_security.sql:281`) and `memberships_insert` requires `can_admin` (`0002:168-172`), which an invitee is not; 0006/0007 added the definer, the right shape. C-2 was real too — `tasks_delete` used `can_write` (`0002:225-226`) against ADR 0012's soft delete — and 0006:19-21 tightens it. I-5's mechanism is right, but its regression did not happen: the repository pins `t.title ILIKE` (`apps/api/src/repositories/tasks.ts:217`).

## 2. Where I disagree or would downgrade

N-4 is over-rated. `MAX_ORGS_PER_USER = 10` is enforced on create and accept (`apps/api/src/services/org-service.ts:29,111,272`), so the list is ten orgs at most, and `labels` is capped by its parent. Low, not Medium.

S-4 is a deferral: ADR 0014 already names partitioning as the 100× answer, and doing it now buys partition maintenance for no current pressure. C-5 cannot occur — there is no restore mutation, only `archiveProject` (`schema.graphql:447`) and soft delete. S-2 is closed: `projectId` is required (`schema.graphql:410`).

## 3. What the critique missed

Three survive. G4: `app.accept_invitation` resolves the user by `users.email = v_invitation.email` (`0007:27-30`), not by the caller, while `users_update_self` lets any user change their own email with only the global unique constraint in the way (`0002:159-161`). The service uses `userId` only for the org-count check, then returns a membership for `acceptedUserId` (`org-service.ts:265-291`). If the invitee has no account, someone else can move their email onto the invited address and accept; if they do, any token holder can add them. The caller is never compared.

G6: `activity_log.old_value` and `new_value` are plain `jsonb` with no length CHECK (`0001:259-260`). `tasks.description` is capped at 20,000 characters (`0001:147`), so one edit can write roughly 40KB of audit, and the table has no UPDATE or DELETE policy. A retention multiplier, not a correctness bug.

G7: `projects.archived_at` exists (`0001:111`) and is set (`apps/api/src/repositories/projects.ts:115-129`), but `findByOrganization` and `countByOrganization` (76-96) never filter it, and `schema.graphql:167` exposes no filter. Archived projects stay in every list and their tasks in the cross-project feed.

Five guesses did not survive. G1 is wrong as stated: the lock fires only on owner demotion or delete, not "any owner-role change". G2 was backwards — an `INCLUDE` column can be read but never used to skip. G3 is closed by `ILIKE`; G5 by the ten-org cap (`ROWS 10` at `0002:43` is accurate until that cap rises); G8 by boundary tests, including UTC−12 and UTC+14 (`apps/api/tests/phase2-amendments.test.ts:228-315`).

## 4. What I would fix first

1. Bind invitation acceptance to the authenticated caller — the only item that can grant access to the wrong principal.
2. Add the overdue summary index on `(organization_id, project_id, due_date)`, partial on not-deleted and not-completed — one index for the scanned aggregate.
3. Batch comments and activity by `task_id` — the resolver already issues per-card queries, and `labelsByTaskId` is the pattern to copy.

I would not fix partitioning, the audit size cap or rank restore now: the first is a documented 100× move; the other two should ship with retention and the trash UI.

## 5. Trade-offs I accept

Definer-based acceptance gives up "every write goes through RLS as `pm_app`"; drift between function and service is invisible to RLS tests (ADR 0004/0008, 0007 header).

Soft delete plus the ten-org cap gives up hard-delete simplicity and unbounded membership; it bites when a customer needs more than ten orgs, which also invalidates `ROWS 10` (schema header, ADR 0016).

Deferring partitioning gives up predictable vacuum and storage at 100×; it bites at the first 100× tenant (ADR 0014, FUTURE_WORK).
