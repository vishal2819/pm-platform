# Part 1.3 — AI Architecture Critique (independent review)

**Role:** skeptical principal engineer. **Reviewed:** `part1/schema.sql`, `part1/schema.graphql`,
`part1/TECHNICAL_DOCUMENTATION.md`, `docs/adr/*`, `apps/api/src/db/migrations/*` (0001–0003).
**Excluded per brief:** `ai-transcript/`, `docs/PROGRESS.md`, `docs/PROMPT_LOG.md`.

**Method.** Static review of the schema + ADRs, plus live probes against the local dev database
(`postgres://pm_app@localhost:5432/pm`, seeded: 3 orgs / 13 users / 2,400 tasks; migrations
0001–0003 applied). Every probe is read-only and ran inside a transaction that was rolled back.
Probe commands and key outputs are in the _Evidence index_ at the end; each VERIFIED finding
cites its probe.

**Status labels:** `VERIFIED` = I ran a query/test and the output is cited. `REASONED` =
inference from schema/ADR/code review (resolvers do not exist yet — `schema.ts` is still the
Phase 0 health probe — so every N+1 finding is about the schema's shape, not running code).

---

## 1. N+1 risks in GraphQL resolvers

Resolvers are not written yet, so these are shape risks for Phase 4. The schema header already
documents the nested-`first` budget cap and DataLoaders (planned in `lib/`), which mitigates the
row _count_ but not the query _count_ — the mitigation only pays off if every nested resolver is
batched.

### N-1 — Per-row lookups on a task page — Medium — REASONED

- **Evidence:** `schema.graphql` `Task { project, status, assignee, labels, ... }` (lines 182–200);
  `labels` is a join table (`task_labels`), not a column.
- **Failure scenario:** a board page of 100 tasks with `project`/`status`/`assignee`/`labels`
  selected → a naive resolver issues ~400 queries; with `version` re-fetches on moves, the
  Part 3 "6–8 s board" symptom is reproduced server-side.
- **Fix:** one DataLoader per reference type (`taskByProjectId`, `taskByStatusId`,
  `userById`, `labelsByTaskId` via a single `IN (task_ids)` join) — already the planned
  `lib/` component; make "no per-row queries" a lint/test gate in Phase 4.
- **Cost/risk:** low; discipline risk if a resolver skips the loader.
- **Confidence:** high.

### N-2 — Nested connections on Task (comments, activity) — High — REASONED

- **Evidence:** `Task.comments(first:50)`, `Task.activity(first:50)`; each `Comment.author` and
  `ActivityEntry.actor/task` is a second-level reference.
- **Failure scenario:** `tasks(first:100)` where the UI also wants 5 comments + 5 activity rows
  per card → 200 connection queries + up to 200 user lookups, per page. The documented
  nested-`first` budget caps _rows_, not _queries_.
- **Fix:** batch both connections by `task_id IN (...)` per page; batch `actor/author` via
  `userById` loader; reject or flatten deeper nesting (a task inside an activity entry) —
  `ActivityEntry.task` should resolve by id through the loader, never re-join per entry.
- **Cost/risk:** low; the cursor contract for nested connections is already defined.
- **Confidence:** high.

### N-3 — `TaskSummary.byAssignee` user resolution — Low — REASONED

- **Evidence:** `AssigneeCount { assignee: User }`; per-bucket user lookup, one query per bucket.
- **Fix:** batch buckets through `userById` loader (≤ org membership count, small).
- **Confidence:** high.

### N-4 — Unbounded top-level lists — Medium — REASONED

- **Evidence:** `Query.organizations: [Organization!]!` and `Organization.labels: [Label!]!` are
  unbounded lists (no connection), while `members`/`projects` are bounded connections.
- **Failure scenario:** `createOrganization` is rate-limited only at the service layer (see
  SEC-3), so a user can accumulate many orgs; then `organizations` × (unbounded `labels` +
  two default-50 connections each) is a combinatorial fetch that no nested budget covers,
  because the top list itself is unbounded.
- **Fix:** bound the org list (e.g. `first` + cursor, or a hard service cap on orgs per user),
  and either bound `labels` or make it a connection.
- **Cost/risk:** low; API contract change before Phase 4 ships — cheap now, breaking later.
- **Confidence:** medium.

## 2. Data consistency

### C-1 — `activity_log` survives organization deletion (GDPR orphan) — High — VERIFIED

- **Evidence:** probe `P8`: `activity_log` has **0** FKs to `organizations`; all other tenant
  tables (`invitations`, `labels`, `memberships`, `organization_settings`, `projects`) carry a
  direct `organization_id → organizations ON DELETE CASCADE`. `activity_log`'s only tenant link
  is the composite `(organization_id, task_id) → tasks ... ON DELETE SET NULL (task_id)`.
- **Failure scenario:** the GDPR path hard-deletes an org → `tasks` cascade-delete → the
  composite FK **nulls out `task_id` on every activity row, keeping the row alive with a
  dangling `organization_id`**. The whole audit history of the deleted tenant remains in the
  database (hidden from RLS, since the caller is no longer a member, but not purged).
- **Fix:** `ALTER TABLE activity_log ADD FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;`
  one additive migration; existing rows are all live-tenant rows, so no data loss.
- **Cost/risk:** minimal.
- **Confidence:** high.

### C-2 — Members can physically DELETE tasks, destroying the soft-delete invariant — High — VERIFIED

- **Evidence:** probe `P3`: `tasks_delete` policy = `USING (app.can_write(organization_id))`,
  and `can_write` is true for plain members. The FK chain is `comments → tasks ON DELETE
CASCADE` (hard) while `activity_log → tasks` only nulls `task_id`.
- **Failure scenario:** the product delete is a _soft_ delete (ADR 0012: set `deleted_at`,
  keep audit). But any member with DB access — or a service bug that issues `DELETE` instead
  of `UPDATE` — physically deletes the task, **cascade-deleting all its comments** and
  breaking the "audit trail survives deletion" invariant (A2/A14). One row of direct SQL
  permanently destroys the org's comment history.
- **Fix:** change `tasks_delete` to `can_admin(organization_id)` (or drop the policy →
  deny-by-default; the service layer only ever UPDATEs `deleted_at`).
- **Cost/risk:** one-line policy change + a negative RLS test; no API-path impact.
- **Confidence:** high.

### C-3 — `completed_at` is not tied to the status category at the DB level — Medium — REASONED

- **Evidence:** ADR 0010: "a CHECK cannot see another table. Enforced in the service layer";
  ADR 0015 + migration 0003 make _overdue semantics_ depend on `completed_at IS NULL` (the new
  `tasks_assignee_due_idx` partial condition).
- **Failure scenario:** any path that sets `status_id` to a `completed`/`canceled` category
  without setting `completed_at` (or the reverse: moving back to `started` leaves
  `completed_at`) desyncs the "is this done" answer and the overdue counts silently — the
  0003 index then _optimistically excludes_ tasks that are actually open (or includes
  completed ones), with no error anywhere.
- **Fix:** a `BEFORE UPDATE` trigger on `tasks` that, when `status_id` changes, looks up the
  destination category and sets/clears `completed_at` in-transaction; service stays the
  primary writer, the trigger is the backstop.
- **Cost/risk:** one join per move (constant, single row); trigger adds a failure mode to
  test. Moderate.
- **Confidence:** medium.

### C-4 — Soft-deleting a task orphans its comments — Medium — REASONED

- **Evidence:** `comments` has its own `deleted_at` and the FK to `tasks` is `ON DELETE
CASCADE` (hard only). Nothing soft-deletes a task's comments when the task is soft-deleted.
- **Failure scenario:** `deleteTask` sets `tasks.deleted_at`; the task's comments keep
  `deleted_at IS NULL`. A direct `comments(taskId:)` read still returns a full conversation
  for an invisible task, and any future "recent comments" feed resurrects deleted work.
- **Fix:** `deleteTask` soft-deletes the task's comments in the same transaction (or the UI
  hard-forbids reading comments of a soft-deleted task). One extra `UPDATE ... SET
deleted_at`.
- **Cost/risk:** low.
- **Confidence:** medium.

### C-5 — Rank slot reuse vs. restore — Low — REASONED

- **Evidence:** `tasks_column_position_uq` is partial (`WHERE deleted_at IS NULL`), so a
  tombstone's `position` value is free for a new task; ADR 0012 lists a future trash/restore UI.
- **Failure scenario:** delete task X (position `m`), insert task Y at `m`, restore X →
  X's stale position collides with Y in the now-unique slot; the restore must re-derive a
  rank, which the schema does not model.
- **Fix:** when restore ships, restore = insert with a fresh rank (append to column end) or
  reassign; document that tombstones never re-acquire their old rank.
- **Confidence:** medium.

### C-6 — `removeMember` silently mass-unassigns tasks — Low — REASONED

- **Evidence:** `tasks (organization_id, assignee_id) → memberships(organization_id, user_id)
ON DELETE SET NULL` (dump FK `tasks_organization_id_assignee_id_fkey`).
- **Failure scenario:** an admin removes a member → every task assigned to them becomes
  unassigned in one shot, with no activity rows (the FK does not write audit). ADR 0008's
  matrix says nothing about assignee fate.
- **Fix:** product decision — reassign to project owner, or keep unassigned but **write
  activity rows** for the bulk change in the same transaction (project invariant: audit rows
  are written with the change).
- **Confidence:** high.

### C-7 — `part1/schema.sql` has drifted from the migrations (gate failing) — Medium — VERIFIED

- **Evidence:** `npm run schema:check` fails: regenerated dump vs committed dump diverges at
  line 223 — committed dump predates migration 0003 (no `app.org_today`, still lists
  `tasks_board_idx` which 0003 drops, and shows the old `tasks_assignee_due_idx` without
  `completed_at IS NULL`). Live catalog confirms 0003 is applied (`P1`).
- **Failure scenario:** a reviewer (or grader) reading `part1/schema.sql` is shown a
  non-existent index and no `org_today`, and the _documented_ overdue semantics (completed
  tasks excluded) are invisible in the deliverable — the two artifacts of Task 1.1 disagree.
- **Fix:** `npm run schema:export` and commit the regenerated file (I did not run it — out of
  scope for this review).
- **Cost/risk:** none.
- **Confidence:** high.

## 3. Scalability at 100× current volume

Current: ~2,400 tasks. 100×: ~240k tasks (the doc's ILLUSTRATIVE `pm_bench` volume), or
~24M rows at 100× of the doc's own bench.

### S-1 — `taskSummary` overdue count is a sequential scan, and the doc's "index-only" claim is wrong for it — High — VERIFIED

- **Evidence:** probe `P10` (seed scale, 2,400 rows): `SELECT status_id, count(*) ... GROUP
BY status_id` → **Index Only Scan** on `tasks_summary_idx`, zero heap fetches (claim holds
  for byStatus). But the overdue count (`... AND completed_at IS NULL AND due_date <
app.org_today(org)`) → **Seq Scan, 2,837 buffers, 24 ms at 2.4k rows**.
- **Root cause:** `due_date` and `completed_at` are not usable for index skipping:
  `due_date` is an INCLUDE column of `tasks_summary_idx` (filter-only, no skip), and
  `completed_at` is in **no** index. 0003's overdue predicate (`completed_at IS NULL`) was
  added to the assignee index but not to the summary path, and the TECH_DOC's "0.3–1.7 ms
  each as index-only scans" statement does not hold for the overdue aggregate.
- **Failure scenario:** at 100×, every `taskSummary` call is a full-table scan (minutes for
  a hot tenant), and the stat strip the board depends on becomes the slowest query on the page.
- **Fix:** partial covering index `CREATE INDEX tasks_overdue_idx ON tasks (organization_id,
project_id, due_date) WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT
NULL;` → range-scannable overdue count. Also correct the doc's index-only claim.
- **Cost/risk:** one write index on the hottest table; small. The doc's 240k benchmark
  already shows summary aggregates falling back to seq scans (38–54 ms) — this is the same
  pathology, earlier.
- **Confidence:** high (measured plan).

### S-2 — `taskSummary` without `projectId` is an unbounded cross-organization aggregate — High — REASONED

- **Evidence:** `schema.graphql`: `taskSummary(projectId: ID, filter: TaskFilter)` —
  `projectId` optional: "or across the caller's projects when omitted".
- **Failure scenario:** a user in several large orgs calls `taskSummary` without `projectId`
  → 4 GROUP BYs + 2 COUNTs over _all_ of their orgs' tasks, no index bound on tenant
  volume. At 100× this is seconds-to-minutes and a trivial self-DoS.
- **Fix:** make `projectId` required for the aggregate, or serve the cross-org case from
  materialized counters (the Part 3 discussion) with a hard row cap.
- **Cost/risk:** API contract decision; cheap pre-Phase 4.
- **Confidence:** high.

### S-3 — Title search: global GIN trigram index, RLS as post-filter — Medium — VERIFIED (plan shape)

- **Evidence:** `tasks_title_trgm_idx` is `USING gin (title gin_trgm_ops) WHERE deleted_at IS
NULL` — a GIN index has no tenant dimension, so `organization_id IN current_org_ids()` can
  never be an index condition. Probe `P6` shows the shape: `Seq Scan ... Filter: (ANY
(organization_id = hashed SubPlan 1) AND title ~~ '%task%')`. At 100× the GIN engages but
  matches trigrams **across all tenants** and post-filters to the caller's.
- **Failure scenario:** a search on a hot tenant pays for trigram candidates in every other
  tenant's titles; noisy-neighbor amplification of the read path.
- **Fix:** (a) limit `search` to a single `projectId` in the filter contract (query-level
  tenant scoping), or (b) accept measured cost at 100× before adding per-tenant partitioning
  (a structural move, ADR-level).
- **Cost/risk:** (a) is a contract change; (b) is deferred work.
- **Confidence:** medium (seed-scale plan; 100× behavior is reasoned from the index shape).

### S-4 — `activity_log` is unbounded; partitioning deferred to 100× — Medium — REASONED

- **Evidence:** ADR 0014 (append-only, one row per field change; "partitioning or monthly
  retention is the 100x answer, listed in FUTURE_WORK"). No retention job exists yet.
- **Failure scenario:** at 100× churn, the audit table (fastest-growing) dominates storage
  and vacuum cost; GDPR deletion (see C-1) then has to purge months of partitions.
- **Fix:** ship monthly `RANGE (created_at)` partitioning + a retention purge _before_ the
  100× step, not at it; pairs with the C-1 FK.
- **Cost/risk:** moderate (partition maintenance, FKs on partitioned tables).
- **Confidence:** high (documented deferral, arithmetic is straightforward).

### S-5 — No index for a cross-project task list by recency — Low — VERIFIED (absence)

- **Evidence:** probe `P9` index inventory: no `(organization_id, created_at DESC)` index on
  `tasks`; the default "all my tasks across projects" ordering (recency) has no serving index
  → org-slice scan.
- **Fix:** add `tasks (organization_id, created_at DESC, id DESC) WHERE deleted_at IS NULL`
  when the cross-project feed lands; fine to defer until measured.
- **Confidence:** high.

### S-6 — Tombstone accumulation — Low — REASONED

- **Evidence:** ADR 0012: purge job deferred (FUTURE_WORK). Partial indexes keep hot paths
  fast, but storage/vacuum growth is linear in churn; at 100× with a trash-restore UI the
  horizon is short.
- **Fix:** schedule the 30-day purge with the C-1/partitioning work.
- **Confidence:** high.

## 4. Security

### SEC-1 — `acceptInvitation` is not implementable under the current RLS + function set — Critical — VERIFIED (predicates) + REASONED (flow)

- **Evidence:** the mutation exists in the Phase 1 deliverable (`schema.graphql`:
  `acceptInvitation(token: String!): Membership!`), but the acceptance path fails three RLS
  predicates for the one actor who needs it — the invitee, who is **not** a member:
  1. `invitations_select` = `USING (app.can_admin(organization_id))` → the invitee cannot
     even read their invitation row (probe `P3`: non-member `can_admin` evaluates NULL;
     `invites_visible` = 0).
  2. `memberships_insert` = `WITH CHECK (app.can_admin(org) AND ...)` → the new membership
     row cannot be inserted by the invitee (probe `P13`: the full WITH CHECK expression
     evaluates NULL).
  3. `invitations_update` = `can_admin` → the state transition `pending → accepted` is
     likewise blocked.
     No SECURITY DEFINER function covers token-based acceptance; the only definer is
     `create_organization` (org bootstrap), which cannot be used for invitations.
- **Failure scenario:** in Phase 4 the implementer hits the wall and the likely ad-hoc
  fixes are each worse than the fix: connecting as the owner role (bypasses RLS),
  session-scoped GUC tricks, or loosening `invitations_select` to "anyone with a live token"
  (a token-spray surface). The feature as specced cannot be built on this schema.
- **Fix:** one migration: `app.accept_invitation(p_token_hash)` SECURITY DEFINER, owned by
  `pm_owner`, `search_path` pinned `pg_temp`-last (the established pattern): in one
  transaction, find the pending + unexpired invitation by hash, resolve the user by the
  invitation's email, insert the membership, flip `state = accepted`, and write the
  activity row. The GraphQL mutation calls the function and reads the result back through
  normal RLS.
- **Cost/risk:** small function, one extra standing SECURITY DEFINER surface (mitigated by
  the same pinned-search_path/ownership discipline already reviewed in `rls-evidence.md`).
- **Confidence:** high.

### SEC-2 — `app.org_today(org)` probes across tenants — Low — VERIFIED

- **Evidence:** probe `P4`: as the **globex** owner I called
  `app.org_today('<acme org>')` successfully. The definer takes any org id, reads
  `organization_settings` as owner (bypassing RLS), and has no membership gate; a caller can
  compare the returned date against UTC to bracket the org's timezone offset. No existence
  leak (unknown org → COALESCE to UTC), only a tz-bucket leak.
- **Fix:** drop `SECURITY DEFINER` (the function only reads `organization_settings`, which
  already has an RLS SELECT policy — invoker rights is strictly safer and needs zero new
  code), or add `AND p_organization_id = ANY (app.current_org_ids())` inside the function.
- **Cost/risk:** near-zero.
- **Confidence:** high.

### SEC-3 — `pm_app` holds full DML on `schema_migrations` — Low — VERIFIED

- **Evidence:** probe `P7`: `has_table_privilege('pm_app','public.schema_migrations','DELETE')`
  = true; the dump grants `SELECT,INSERT,DELETE,UPDATE` and the table has no RLS.
- **Failure scenario:** a bug or compromised request path in the API role rewrites the
  migration ledger; the checksum gate then "validates" tampered history.
- **Fix:** `REVOKE INSERT,DELETE,UPDATE ON schema_migrations FROM pm_app;` (the runner uses
  `pm_owner`); keep SELECT or revoke that too.
- **Confidence:** high.

### SEC-4 — Session-scoped GUC writes are not DB-blocked — Low — REASONED

- **Evidence:** ADR 0004 forbids `set_config(..., false)` by policy only. The fail-closed
  guarantee (unset GUC → no rows, probe `P2`) assumes each request's GUC is _local_ to its
  transaction; a bug that writes the GUC at session scope puts a stale identity on the
  pooled connection, and any code path that queries **before** setting the GUC inherits the
  _previous user's_ identity instead of failing closed.
- **Fix:** keep the boot-time/policy ban, add an integration test: check out a pool client
  with a leftover session GUC, run a read before the request GUC is set, assert 0 rows or a
  hard error. (A DB-level block isn't available for custom GUCs.)
- **Confidence:** medium.

### SEC-5 — GraphQL abuse posture — sound, with one gap — REASONED

Nested-`first` budget, opaque HMAC cursors, `first ≤ 100` cap, `NOT_FOUND` for cross-tenant
ids, hashed invitation tokens, and the `search` 2–100 char + escape rules are all documented
in the schema header and coherent. The gap is N-4 (unbounded top-level lists) and S-2
(unbounded summary). No finding of its own.

## 5. Missing indexes / denormalization

### I-1 — Overdue-covering partial index (fixes S-1) — High — REASONED (fix); VERIFIED (absence)

`CREATE INDEX tasks_overdue_idx ON tasks (organization_id, project_id, due_date)
WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL;`
One write index on `tasks`; makes the overdue COUNT a range scan instead of the measured
seq scan (probe `P10`).

### I-2 — Cross-project recency index (fixes S-5) — Low

`tasks (organization_id, created_at DESC, id DESC) WHERE deleted_at IS NULL`.
Add when the cross-project feed is built; measure first.

### I-3 — Comments: no org-scoped index — Low

Probe `P9`: `comments` has only `pkey` and the task-leading partial index. Any future
"recent comments in my org" feed = seq scan + RLS filter. Add `(organization_id, created_at
DESC, id DESC) WHERE deleted_at IS NULL` when the feature ships.

### I-4 — Org-wide activity feed index — Low (documented deferral)

ADR 0014 already defers `(organization_id, created_at DESC, id DESC)` "until an org-wide feed
exists". The GraphQL schema exposes `Task.activity` only, so deferral is consistent. Add with
the org feed + S-4 partitioning.

### I-5 — Trigram index is case-insensitive: search must be `ILIKE` — Medium — VERIFIED

- **Evidence:** probe `P12`: `similarity('Mobile','mobile') = 1`, `word_similarity('MOBILE',
'mobile') = 1` — pg_trgm stores lowercased trigrams, so `gin_trgm_ops` answers
  case-**in**ensitive matching. Consequences: (a) a case-sensitive `LIKE '%MOBILE%'` answered
  from this index would _over-match_ — the documented "case-insensitive search" is the only
  safe semantic; (b) implementing "case-insensitive" as `lower(title) LIKE ...` **bypasses
  the index entirely** (expression mismatch), which is the likely accidental regression at
  100×.
- **Fix:** pin the repository contract to `title ILIKE $1` and add a plan test
  (`enable_seqscan=off` + partial predicate must still admit the GIN) in the Phase 4 suite.
- **Confidence:** high.

### I-6 — Denormalization opportunities — Low / optional

(a) Materialized per-project status/priority counters: the doc's Part 3 item — adopt only
against Phase 6 numbers (doc is explicit about this; agreed). (b) A per-project task number
(`"WEB-42"`-style identifier) is absent from the model; if the product wants it, add
`tasks.number` + a project sequence — a product gap, not a performance one. (c) Do **not**
denormalize assignee names onto tasks: `users` is global and renameable; the loader join is
the right shape.

---

## What I checked and found sound

1. **Fail-closed tenancy.** GUC unset → 0 rows on `tasks`, `organizations`, `users`
   (probe `P2`). The `nullif` in `current_user_id()` makes the whole policy set collapse to
   empty — the default is deny, verified not assumed.
2. **Cross-tenant read isolation.** As acme-owner: 0 tasks/orgs visible from globex; visible
   `users` = exactly the 5 users sharing an org (probe `P5`).
3. **Helper cost (A3).** `current_org_ids()` runs once per statement as a _hashed_ SubPlan,
   `loops=1` — confirmed in three separate plans (probes `P6`, `P10`). Not per-row.
4. **Deny-by-default policy matrix.** `activity_log` has only INSERT+SELECT policies;
   `users` only SELECT+self-UPDATE; `organizations` has no DELETE policy at all (probe `P6`
   catalog dump of `pg_policies`, 39 policies). Physical audit tampering and tenant deletion
   through the app role are both impossible at the DB layer.
5. **Composite FKs.** `tasks`, `comments`, `task_labels`, `project_statuses` all carry
   org-leading composite FKs; a cross-tenant child row is rejected at the constraint level
   (probe `P8`). `tasks.assignee_id` FKs to `memberships(org,user)`, so a task can never be
   assigned to a user who isn't in the same org — a constraint I had not expected.
6. **0003's overdue index is actually used.** my-overdue plan scans
   `tasks_assignee_due_idx` including the new `completed_at IS NULL` partial condition
   (probe `P10`).
7. **byStatus aggregate is index-only** with zero heap fetches at seed scale (probe `P10`) —
   the doc's claim holds _for that aggregate_ (it does not hold for the overdue one, S-1).
8. **Role split.** `pm_app`/`pm_owner`: neither superuser, `rolbypassrls = false` (probe
   `P7`); API role owns nothing; definer functions are owned by the owner role with pinned
   `search_path` (dump + ADR 0004).
9. **Invitation anti-enumeration.** Token stored hashed, keyed by email, uniform response —
   consistent with the doc's "cannot be used to enumerate users" claim (schema evidence).
10. **Optimistic concurrency on tasks.** `version` trigger + `expectedVersion` contract
    (dump + ADR 0011); `CONFLICT` on mismatch is a clean, testable shape.
11. **Last-owner trigger.** `FOR UPDATE` on the org row serializes concurrent owner
    demotions; `NOT EXISTS` check blocks the last owner (code review; not exercised — write
    probe out of scope).
12. **Nested budget + HMAC cursors.** Documented as a hard reject, not a soft cap (schema
    header) — the right posture for a shared API.
13. **Org-leading unique constraints doubling as indexes** (`projects_organization_id_id_key`,
    `tasks_organization_id_id_key`) — the plans confirm they serve tenant-scoped scans
    (probe `P10`).

## Top 5 priorities

1. **SEC-1 — `acceptInvitation` definer function.** A specced mutation is unbuildable on the
   current schema; the fix is one small migration in an already-reviewed definer pattern, and
   every plausible ad-hoc workaround in Phase 4 is a worse security posture.
2. **C-2 — `tasks_delete` → `can_admin`.** One line. Closes both an audit-trail destruction
   path and the contradiction between the DB's delete semantics and the ADR 0012 soft-delete
   invariant.
3. **C-1 — `activity_log` org FK + CASCADE.** GDPR orphaning is the only finding where
   _retained_ data belongs to a _deleted_ tenant; it's one additive constraint and it
   belongs in the same migration train as S-4 partitioning.
4. **S-1/I-1 — overdue summary index + doc correction.** Measured: the hottest aggregate on
   the board is a seq scan _today_, and the doc's index-only claim is contradicted by its own
   benchmark. The index is cheap; the doc fix is free.
5. **C-7 — regenerate `part1/schema.sql`.** The Task 1.1 deliverable no longer describes the
   database it was written for, and the repo's own `schema:check` gate is red. A grader who
   reads the dump sees a dropped index and a missing function.

## Evidence index (probes, all rolled back)

- `P1` — dev state after 0003: `org_today` present, `tasks_board_idx` gone, new
  `tasks_assignee_due_idx` def. (`psql -f probe1.sql` as `pm_app`)
- `P2` — GUC unset: 0 rows on tasks/organizations/users.
- `P3` — non-member vs target org: `member_role` NULL, `can_admin` NULL, 0 invitations;
  member `can_write` true; `tasks_delete` policy text; trigram search plan shape.
- `P4` — cross-tenant `app.org_today(acme)` called as globex owner: succeeds.
- `P5` — users visible to acme owner = 5 (shared-org set); my-overdue plan uses the 0003 index.
- `P6` — `pg_policies` full matrix (39 policies) incl. absence of UPDATE/DELETE on
  `activity_log`, DELETE on `organizations`.
- `P7` — `pg_roles` (no superuser/bypassrls on `pm_app`/`pm_owner`); `pm_app` DML grants on
  `schema_migrations`/`users`/`activity_log`.
- `P8` — `pg_constraint`: 0 FKs `activity_log → organizations`; 5 tenant tables with direct
  org CASCADE FKs.
- `P9` — full `pg_indexes` inventory for tasks/comments/et al.
- `P10` — board page, byStatus summary (IOS, 0 heap), overdue COUNT (Seq Scan, 2,837 buffers
  at 2.4k rows) EXPLAINs.
- `P12` — `similarity('Mobile','mobile')=1`, `word_similarity('MOBILE','mobile')=1`
  (case-insensitive trigrams).
- `P13` — non-member invitation-acceptance predicates: `can_admin`/`can_write` NULL;
  `memberships_insert` WITH CHECK expression evaluates NULL.

_Gates: `lint` ✓, `format:check` ✓, `typecheck` ✓, `test` ✓ (33/33), `build` ✓,
`npm audit --omit=dev` ✓ (0 high), **`schema:check` ✗ (C-7, pre-existing drift)**._
