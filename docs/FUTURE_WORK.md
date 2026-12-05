# Future work

Deliberately deferred. Required deliverables come first; each item below names when it would
become worth doing.

## Product / UX

- **Drag-and-drop** (dnd-kit) with optimistic move + rollback, keyboard-accessible. Priority
  stretch for Phase 5, shipped only if all required states and tests are green.
- **Board virtualization** — measured in Phase 6 (2026-12-05): a 50-task column page on the
  2,100-task project is p50 18.84 ms / p95 24.77 ms, 27,738 B, 13 statements (9 SELECTs)
  (`docs/benchmarks/results/phase6-20261205-234710-827.json` — see
  `docs/benchmarks/phase6-results.md`).
  Per-column pagination keeps page cost flat (page 2 is within 0.9 ms of page 1), and the
  second-page keyset walk shows no depth penalty. No target p95 exists yet — Phase 7 sets it —
  so virtualisation stays deferred until a target is defined and a measured page misses it.
- **Realtime board** — subscriptions or a sync engine once concurrent editing matters.
- **Saved filters / views**, bulk edit, task detail drawer, mentions.

## Backend

- Keyset pagination for comments and activity feeds (same cursor codec, different sort key).
- Materialised summary counters if `taskSummary` becomes a hot path; must come with a
  reconciliation job (the consistency trade-off is recorded in the Phase 4 ADR).
- Read replica routing for heavy aggregate queries.
- Outbox/event table for webhooks and notifications instead of writing them inline.
- OIDC/JWKS auth with refresh-token rotation and session revocation.

## Operations

- PgBouncer in transaction mode (needs the session-GUC audit described in ADR 0004).
- OpenTelemetry traces, pino redaction audit, dashboards for p95 by resolver.
- Load testing beyond the single-project benchmark (Phase 6) to find the noisy-neighbour
  threshold.
- Backup/restore drill and point-in-time recovery runbook.

## Known limitations at submission

- Benchmarks are single-machine, Windows + Docker Desktop; relative conclusions only.
- No multi-region or data-residency story.
- Activity log is row-per-field; high-frequency edits will grow it faster than a diff model.

---

## Phase 4 deferred items (from follow-up verification)

These were identified during the Phase 3 → Phase 4 handoff but are not Phase 3 scope.

### 1. FK SET NULL on assignee_id + removeMember with activity rows

- **What**: Change `tasks.assignee_id` FK from `NO ACTION` to `ON DELETE SET NULL`. When a member is removed from an org, their assigned tasks should keep the task but clear assignee (not fail). `removeMember` mutation should write activity rows for each affected task.
- **Status**: **Done (service path, Phase 4 Task 3, `7e15a6e`).** `removeMember` calls `unassignMemberTasks`, which clears the assignee and writes one `task.updated` activity row per task (field `assignee_id`) in the same transaction, before deleting the membership. The FK stays `NO ACTION` deliberately: the service owns the ordering, so a direct membership delete cannot silently orphan assignment history.
- **Remaining**: a DB-level `ON DELETE SET NULL` would be defence in depth for out-of-band SQL; not needed while the service is the only write path.
- **When**: revisit with any direct-SQL admin tooling.

### 2. Rank retry/rebalance (error code 23505)

- **What**: When fractional rank rebalance produces a duplicate `position` (23505 unique_violation), retry with a wider gap instead of surfacing `CONFLICT` to the user.
- **Status**: **Done (Phase 4 Task 2, `8bc4ac7`).** `repositories/tasks.ts` catches `23505` on the position insert and retries once with rebalanced positions inside the same transaction; a second collision still maps to `CONFLICT`. Covered by the concurrent-move test (`tests/conflict.test.ts`, Task 8).

### 3. Pool re-measure with real board query + timeouts

- **What**: Benchmark connection pool saturation using the actual board column query (not `pg_sleep`), with `statement_timeout = 5s` and `idle_in_transaction_session_timeout = 10s` set. Measure max throughput at pool sizes 10/20/50.
- **Status**: **Timeouts done (Phase 4 Task 1 `d164bdf`, moved to startup `options` in Task 6 `9ef52de`).** The pool now sets both at connection time. **Phase 6 measured a saturation curve at the default pool (`max: 20`)**: 50 `board-page` requests gave 60.26 req/s at concurrency 1, 169.49 req/s at 10 and 167.80 req/s at 25, while p95 rose 21.24 → 66.43 → 188.86 ms (`docs/benchmarks/results/phase6-20261205-234727-839.json`). Throughput plateaus; extra concurrency only queues.
- **Remaining**: the controlled pool-size comparison (10/20/50) — Phase 6 did not vary the pool, so the ceiling cannot be attributed to pool size yet. The harness has no flag for it.
- **When**: before any claim about the scaling ceiling, or when an ops pass tunes the pool.

### 4. Filtered `totalCount` timing

- **What**: Measure `SELECT count(*)` latency with various `TaskFilter` combinations (status, assignee, labels, search, due dates) on 100k-task project. Needed to size the `first` budget multiplier in the SDL header.
- **Status**: Still open. Phase 2 measured aggregates without filters; Phase 6 measured the filtered page itself (`board-filtered`: p50 17.85 / p95 19.40 ms, 27,700 B, 13 statements) but the benchmark query does not select `totalCount`, so the filtered count cost is still unmeasured.
- **Cost**: Benchmark script with filter permutations, selecting `totalCount`.
- **When**: Phase 7, if the RFC's `first` budget argument needs it.

### 5. Alias-amplification test + cost limit

- **What**: GraphQL alias attack test — query with 100 aliases on `taskSummary` to verify cost limit rejects it. Implement query cost analysis (static) in Yoga middleware.
- **Status**: **Done.** Static depth/cost/alias analysis in `lib/graphql-security.ts` (Phase 4 Task 5 `c4ad4f6`, depth/introspection wiring Task 6 `9ef52de`); the 100-alias and nested-`first` tests are in `tests/alias-abuse.test.ts` (Task 8 `d7fcf62`). Limits: depth 8, cost 500, alias amplification 20.

### 6. Enforce organizations cap (10/user) in service layer

- **What**: ADR 0016 caps `organizations` at 10 per user and `labels` at 100/org. These are service-layer checks in `createOrganization`, `inviteMember`, `createLabel`. Not DB constraints.
- **Status**: **Done (Phase 4 Task 3, `7e15a6e`).** `MAX_ORGS_PER_USER = 10` is checked in `createOrganization` and `inviteMember`; `MAX_LABELS_PER_ORG = 100` is checked in `createLabel`, and reads cap `Organization.labels` at 100. Exceeding either returns `CONFLICT` with a product message.

### Phase 4 follow-ups (found during implementation)

### 7. `membersCanInvite` setting is inert

- **What**: `OrganizationSettings.membersCanInvite` is exposed in the SDL and stored in
  `organization_settings`, but `inviteMember` always requires `member:invite`, which only owner
  and admin hold (ADR 0008). A member can never invite, whatever the setting says.
- **Status**: Not done. The setting is currently write-only: it is persisted and read back, but
  no authorization path consults it.
- **Options**: honour it (`membersCanInvite && role === 'member'` adds `member:invite`), or
  remove it from the SDL. Honouring it needs an ADR 0008 revisit because it makes the role
  matrix data-dependent.
- **When**: before the settings screen ships, so the UI never promises behaviour the API lacks.

### 8. In-memory rate limits are per process

- **What**: `RateLimiterMemory` counters (`ipLimiter`, `userLimiter`, `orgCreateLimiter`) live in
  the API process. Two replicas enforce two independent budgets, and a restart resets them.
- **Status**: Deliberate ceiling for a single-node deployment; documented in `lib/rate-limit.ts`.
- **Fix**: swap in `RateLimiterRedis` behind the same three `consume*` functions before running
  more than one API process.
- **When**: horizontal scaling.

### 9. Dual `graphql` realms (16.15.0 vs 17.1.0)

- **What**: `apps/api` and `apps/web` pin `graphql@16.15.0`, but `graphql-yoga@6.1.1` pulls
  `graphql@17.1.0` into its own tree (`npm ls graphql`). The duplicate-instance guard is why the
  query-limit and introspection checks are implemented on the AST instead of as graphql-js
  validation rules.
- **Status**: Worked around, not resolved. Any new code that passes Yoga's schema objects into
  app-level `graphql` helpers can hit `instanceof` failures.
- **Fix**: align the workspace on one major (likely move the apps to 17 and re-run the yoga
  smoke tests) or pin Yoga to a release that accepts 16.
- **When**: before adding another graphql-js-based validation rule or custom directive.

### 10. `listComments` / `listActivity` authorize through RLS only

- **What**: `TaskService.listComments(client, taskId, first, after)` and `listActivity(...)` take
  no `userId`, so they cannot call `authorizeOrgAction` like the other reads. They rely on the
  RLS policy plus the task lookup's tenant scope.
- **Status**: Correct today (RLS is the boundary), but inconsistent with the service-layer
  pattern and one refactor away from a missing check.
- **Fix**: add `userId` and an explicit `org:read` check, or document the exception next to the
  methods.
- **When**: next touch of the comments/activity read paths.

---

## Cross-org overdue numbers reconciliation (MEASURED)

| Label                     | Dataset                                                   | Role                            | ANALYZE         | Cache              | Query form                                                 | Time (ms) | Source                                                      |
| ------------------------- | --------------------------------------------------------- | ------------------------------- | --------------- | ------------------ | ---------------------------------------------------------- | --------- | ----------------------------------------------------------- |
| Single-project bind-param | pm_bench (250k, 1 project 100k)                           | pm_app (acme-bench owner)       | Yes (post-seed) | Warm (buffers hit) | `t.due_date < CURRENT_DATE` (server date)                  | 9.5       | bench2-overdue-param.out.txt                                |
| Single-project bind-param | pm_bench (250k, 1 project 100k)                           | pm_app (acme-bench owner)       | Yes             | Warm               | `t.due_date < app.org_today(org_id)` (function per org)    | 508       | bench2-overdue-fixed.sql (correlated subquery — DO NOT USE) |
| Cross-org bind-param      | pm_bench (250k, 27 orgs, user in 2 orgs, 15,893 matching) | pm_app (user in acme + startup) | Yes             | Warm               | `t.due_date < CURRENT_DATE` (server date, ignores org TZ)  | 21.2      | bench3-cross-org-overdue.out.txt (first plan)               |
| Cross-org CTE             | pm_bench (250k, 27 orgs, user in 2 orgs, 15,893 matching) | pm_app (user in acme + startup) | Yes             | Warm               | CTE over `organization_settings` computing per-org `today` | 20.0      | bench3-cross-org-overdue.out.txt (second plan)              |

**Key**:

- **Dataset**: `pm_bench` = 249,949 tasks, 27 orgs, 152 projects, skewed (100k in one project, 30k in another).
- **Role**: `pm_app` with `set_config('app.current_user_id', ..., true)` inside transaction (RLS active).
- **ANALYZE**: `VACUUM ANALYZE` run before every EXPLAIN series (Phase 2 amendment #3).
- **Cache**: "Warm" = `shared hit=` in Buffers, no physical I/O. "Cold" would show `shared read=`.
- The 508 ms correlated subquery is an anti-pattern (SubPlan `loops=31464`), documented as "do not use".
- The 20.0 ms CTE is the **recommended** cross-org pattern (computes `org_today` once per org, handles UTC+14/UTC-10 boundary correctly).
- The 21.2 ms bind-param uses server `CURRENT_DATE` — faster for single-org but **wrong** for cross-org (ignores timezone differences).

---

## accept_invitation test coverage (verified)

| Case                            | Test                                                | Expected                                  | Error             |
| ------------------------------- | --------------------------------------------------- | ----------------------------------------- | ----------------- |
| Valid token, existing user      | `accepts valid invitation token for existing user`  | Success, membership created, activity row | —                 |
| Expired token                   | `rejects expired token`                             | Failure                                   | `P0001` (uniform) |
| Already-accepted token          | `rejects already-accepted token`                    | Failure                                   | `P0001` (uniform) |
| Non-existent user (wrong email) | `rejects token for non-existent user (wrong email)` | Failure                                   | `P0001` (uniform) |

All four cases covered in `apps/api/tests/phase3-amendments.test.ts`. The function raises `ERRCODE = 'P0001'` with a uniform message for all failure modes (no enumeration oracle).
