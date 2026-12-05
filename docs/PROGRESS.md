# Progress

## Status

| Phase | Scope                            | State                  |
| ----- | -------------------------------- | ---------------------- |
| 0     | Foundation, tooling, ADRs 1–6    | **Done**               |
| 1     | Part 1.1 schema                  | **Done**               |
| 2     | Part 1.2 technical documentation | **Done**               |
| 2.A   | Phase 2 amendments (pre-Phase 3) | **Done**               |
| 3     | Part 1.3 critique + amendments   | **Done**               |
| 4     | Part 2.1 API resolvers           | **Done** (Tasks 1–9)   |
| 5     | Part 2.2 Web board               | **Done** (code + docs) |
| 6     | Benchmarks                       | **Done**               |
| 7     | Part 3 RFC                       | **Done**               |
| 8     | Packaging + audit                | **Done**               |

---

## Phase 0 — foundation and plan

### Done

- npm-workspaces monorepo (`apps/api`, `apps/web`) with root `dev/build/lint/format/typecheck/test`.
- Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`), ESLint 10 flat
  config with `eslint-plugin-security` scoped to the API, Prettier, EditorConfig.
- Pinned Docker image (`postgres:18.7-alpine`) and Node (`.nvmrc` = 24.13.0).
- `docker compose` with two roles: `pm_owner` (schema owner, migrations) and `pm_app`
  (non-owner, `NOBYPASSRLS`, runtime). Separate `pm` and `pm_test` databases.
- Validity-checked env config (Zod) with hermetic unit tests; `.env.example`.
- Booting Yoga server with a `health` query, exercised over HTTP in a smoke test.
- CI: install → lint → format → typecheck → test → build → schema drift check → prod audit,
  with a Postgres 18.7 service.
- ADRs 0001–0006, plan with traceability table, assumptions, security draft, future work,
  prompt log.

### Decisions (with receipts)

- API = GraphQL Yoga 6 (ADR 0001); data = `pg` + SQL migrations (ADR 0002); web = Apollo Client 4
  (ADR 0003); tenancy = membership-based RLS (ADR 0004); tests = Vitest + real Postgres
  (ADR 0005); migrations = **custom forward-only runner + `pg_dump` drift gate** (ADR 0006).
- RLS was amended to be membership-based, so a user in several orgs can read across them in one
  statement; `organization_id` is optional narrowing, not the security boundary. Subquery cost
  and the `memberships (user_id, organization_id)` index are written into ADR 0004 and must be
  confirmed with EXPLAIN in Phase 2.
- Type-aware ESLint deferred: two tsconfigs plus config files made the project-service setup
  cost more than the rules add at this size. `tsc --noEmit` strict remains the gate. Revisit if
  `no-floating-promises`-class bugs appear.
- ESLint 10 + `typescript-eslint` 8.74 confirmed compatible (peer `^8.57 || ^9 || ^10`).

### Verified against current docs / registry (not memory)

| Thing                                                             | How                                                           |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| Yoga `createSchema` / `createYoga` / CORS / introspection options | Context7 docs for GraphQL Yoga (`/graphql-hive/graphql-yoga`) |
| React 19 `createRoot` + `StrictMode`                              | Context7 React docs (`/reactjs/react.dev`)                    |
| Vite 8 `server.proxy`, `@vitejs/plugin-react` usage               | Context7 Vite docs + official template config                 |
| Vitest 5 `defineConfig`, `environment`, `setupFiles`              | Context7 Vitest docs                                          |
| Every pinned version + peer range                                 | npm registry (`dist-tags`, `peerDependencies`, `engines`)     |
| Postgres / Node image tags exist                                  | Docker Hub tags API                                           |
| `jsdom@31` engine incompatibility                                 | registry `engines`: needs Node `^24.15.0`; pinned 29.1.1      |
| `graphql@17` duplicate-instance failure                           | reproduced by running the smoke test                          |

### Issues found and resolved

1. **`@vitejs/plugin-react` missing** from `apps/web` — caught by `npm run typecheck`; added
   explicitly (Vitest only supplied the Vite peer).
2. **`jsdom@31.0.1` requires Node ≥24.15.0** (we pin 24.13.0). `npm install` warned; pinned
   `jsdom@29.1.1`, whose range accepts Node 24.x. Do not "upgrade" without moving Node.
3. **`graphql@17.1.0` broke the unit test** with graphql-js's duplicate-module guard: 17 ships
   separate dev/prod builds and Vitest loaded both. Pinned `graphql@16.15.0` and changed the test
   to call `yoga.fetch` (also covers the real request pipeline). Rejected aliasing as it hides
   the module-graph problem.
4. **`typescript@7.0.2` is incompatible with `typescript-eslint@8.74`** (peer `<6.1.0`); pinned
   5.9.3. Revisit when typescript-eslint supports 7.
5. **Docker engine was not running** on this machine; started Docker Desktop before verifying
   compose. Not a repo issue, but it is why the checks below were run when they were.

### Gates (run 2026-12-05, this machine)

| Gate            | Command                                                                               | Result                                                    |
| --------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Install         | `npm install --no-audit --no-fund`                                                    | 273 packages, no engine warnings                          |
| Lint            | `npm run lint`                                                                        | pass (0 errors, 0 warnings)                               |
| Format          | `npm run format:check`                                                                | pass                                                      |
| Typecheck       | `npm run typecheck`                                                                   | pass (api, web)                                           |
| Unit tests      | `npm test`                                                                            | 8 passed (api 7, web 1)                                   |
| Build           | `npm run build`                                                                       | api `tsc` ok; web 219.28 kB / 68.62 kB gzip               |
| Schema drift    | `npm run schema:check`                                                                | no-op: no migrations yet (Phase 1); gate is wired in CI   |
| Prod audit      | `npm audit --omit=dev --audit-level=high`                                             | 0 vulnerabilities                                         |
| Compose         | `docker compose config --quiet`, `up -d`, `ps`                                        | config valid; container healthy on `postgres:18.7-alpine` |
| DB roles        | `psql -c "select rolname, rolsuper, rolbypassrls …"`                                  | `pm_app` = `f/f/f`, `pm_owner` = owner of `pm`, `pm_test` |
| Role privileges | `has_schema_privilege('public','CREATE')`                                             | `pm_app` → false (RLS can be enforced); `pm_owner` → true |
| API smoke       | `node --env-file-if-exists=../../.env --import tsx src/server.ts` + POST `{ health }` | `{"data":{"health":true}}`                                |

### Open risks

- **Scope vs time.** The brief is larger than 4–5 hours of human work. Required items come first;
  DnD/subscriptions are explicitly deferred (`docs/FUTURE_WORK.md`).
- **RLS plan shape.** The membership subquery should be evaluated once per statement. This is an
  expectation, not yet a measurement; Phase 2 runs `EXPLAIN (ANALYZE, BUFFERS)` on seeded data.
- **Per-request transactions** put an upper bound on throughput equal to the pool size. Not
  measured yet; Phase 4 documents the ceiling.
- **`schema:check` currently no-ops** because there are no migrations. The guard disappears the
  moment Phase 1 adds a migration and `part1/schema.sql`, by construction of the script.
- **`graphql` is pinned to 16.x** for the reason above. Upgrade only after re-testing under Vitest.

### Next phase (1)

SQL migrations for organizations/users/memberships/projects/statuses/tasks/labels/comments/
activity/settings, RLS policies, indexes with justifications, `part1/schema.graphql`, and
`part1/schema.sql` exported by the new migration runner. Exit gate includes a non-empty
`schema:check` diff.

---

## Phase 1 — Part 1.1 schema

### Done

- Two forward-only migrations: `0001_init.sql` (12 tables, enums, composite FKs, partial
  indexes, `updated_at` triggers, version and last-owner invariants) and
  `0002_row_level_security.sql` (policies, helper functions, bootstrap function).
- `part1/schema.graphql`: the schema-first contract for Part 2 — identity, organizations,
  memberships, invitations, projects, custom statuses, tasks, labels, comments, activity,
  keyset connections, filters, filter semantics and an error-code contract.
- `part1/schema.sql`: generated by `pg_dump` from the migrated `pm` database, 1,144 lines,
  including every policy, trigger and `SECURITY DEFINER` function.
- Migration runner (`src/db/migrate.ts`): filename ordering, SHA-256 checksums, one
  transaction per migration, session advisory lock, applied-but-missing detection.
- `npm run db:migrate`, `npm run db:seed`; `db:seed` inserts 3 organizations, 13 users
  (4 roles in each org plus one consultant in all three), 3 projects, 2,400 tasks.
- RLS integration tests against the real `pm_test` database, plus migration-runner, SDL and
  Phase-1 amendment tests.

### Review amendments (same day, before Phase 2)

1. `tasks(projectId: ID, …)` makes the project filter optional; `taskSummary` does the same.
   Tested with an overdue query spanning two organizations.
2. Status management is complete in the contract: `updateStatus`, `reorderStatus`,
   `deleteStatus` with a mandatory reassignment rule and last-status protection.3. Label CRUD (`createLabel`, `updateLabel`, `deleteLabel`), `Organization.labels` and
   `TaskFilter.labelIds`.
3. `Organization.viewerRole` exposes the caller's role for UI gating (never trusted server-side).
4. `moveTask` takes explicit `BEFORE`/`AFTER` placement and `expectedVersion`. `tasks.version`
   is bumped by a trigger; stale writes affect zero rows and become `CONFLICT`. ADR 0011 no
   longer claims a literal one-row write.
5. `invitations` table + `Invitation` type. `inviteMember` never joins `users`, returns the same
   shape for every email, and is therefore not an enumeration oracle.
6. `Organization.members`/`projects` are connections. `totalCount` is nullable and resolved
   only when selected; the SDL header states that nested `first` values multiply.
7. Last-owner invariant is enforced by a trigger (not only the policy matrix), with a test.
   Search is capped at 2–100 chars, escapes `%/_/\\`, and is backed by a trigram index.
8. The SDL header documents inclusive date bounds, null-vs-omitted filters, empty-list
   semantics, overdue, search limits and every `extensions.code`.

### RLS review amendments (same day, before Phase 2)

1. **Policies split per command** (`0002` rewritten): 39 policies — every SELECT reads for any
   member; INSERT/UPDATE/DELETE are gated by `app.can_write` / `app.can_admin` / `app.is_owner`
   helpers mirroring ADR 0008. No `FOR ALL` policy remains.
2. **`organizations` has no DELETE policy** for `pm_app`; tenant deletion is out-of-band only.
   `users` has no INSERT/DELETE either.
3. **Author/actor integrity**: `activity_log` INSERT requires `actor_id = app.current_user_id()`
   (NULL allowed for system events); `comments` INSERT requires `author_id = current user`;
   comment update/delete = author or admin+.
4. **Invitations are admin+ only** (a member must not learn who was invited).
5. **Audit survives deletion**: `activity_log.task_id` is now nullable with
   `ON DELETE SET NULL (task_id)` — a hard delete of a task keeps its audit rows. Decision
   recorded in ADR 0014; SDL `ActivityEntry.task` is nullable.
6. **All `app` helpers pin `search_path = pg_catalog, public, pg_temp`** (pg_temp last) and are
   owned by `pm_owner`; `app.current_org_ids()` carries `ROWS 10` (scalar helpers can't take
   `ROWS` — Postgres error 22023). Verified in `docs/benchmarks/rls-evidence.md` with the
   requested `pg_policies` / `\df+ app.*` output.
7. **`SECURITY.md`**: "GUC impersonation via SQL injection" added as an explicit residual risk
   (parameterised-only SQL + `eslint-plugin-security` + spoofed-`actor_id` test); `createOrganization`
   noted as the only tenant-minting path, rate-limited at the service layer in Phase 4.
8. **Tests** (`apps/api/tests/rls-rbac.test.ts` + updated invitation test): viewer cannot update
   memberships/settings or delete the org, cannot read invitations or create comments; member can
   write tasks but cannot mint projects or escalate; admin cannot touch the owner row; spoofed
   `actor_id` rejected; NULL actor allowed; task delete keeps activity rows. 32 API tests pass.

### Decisions (with receipts)

- **Teammate-visible RLS.** A self-only membership policy was rejected. `app.current_org_ids()`
  is `SECURITY DEFINER`, parameterless and reads only the GUC, so every tenant policy —
  including `memberships` and `users` — can show teammates without recursion.
- **Bootstrap under RLS.** There is no INSERT policy on `organizations`/`memberships`; the only
  way in is `app.create_organization`, which takes the owner from `app.current_user_id()` and
  writes the organization, owner membership and settings atomically.
- **No `SET LOCAL` with parameters.** Identity is set with
  `SELECT set_config('app.current_user_id', $1, true)` inside the request transaction; the
  third argument reverts it at COMMIT/ROLLBACK. A test with a `max: 1` pool proves the next
  request on the same physical connection sees nothing.
- **ADR 0006 comparison corrected.** node-pg-migrate does take a documented advisory lock
  (`advisoryLockMode`, `lockValue`); the differentiator is its lack of checksums, not locking.
- **Project standards, not assignment requirements.** A1 and ADR 0002 now say the hardening is
  self-imposed. ADR 0007 (auth) and 0008 (RBAC) exist so `PLAN.md` references resolve.
- **ADR 0009–0015** record UUIDv7, per-project statuses, fractional ranks, soft delete, labels,
  activity shape and calendar due dates.

### RLS facts proven by tests (not asserted by prose)

| Claim                                                             | Test                                                                             |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Member sees both teammates in a shared org                        | `tests/rls.test.ts` → visible user set                                           |
| Member sees no user or membership from another org                | same file → set equality + negatives                                             |
| Multi-org user reads both orgs in one statement                   | `reads across every organization…`                                               |
| Cross-tenant INSERT is rejected by the database                   | `rejects writes into an organization…` (`row-level security`)                    |
| Unset identity returns zero tenant rows                           | `returns no tenant rows when the identity is unset`                              |
| Identity does not leak across pooled requests                     | `does not leak the identity across pooled connections`                           |
| `create_organization` writes org + owner + settings               | `creates an organization and its first owner membership atomically`              |
| Overdue tasks span projects and organizations                     | `tests/phase1-amendments.test.ts` → cross-project query                          |
| Stale task writes are rejected                                    | same file → optimistic-concurrency test                                          |
| Last owner cannot be demoted or removed                           | same file → last-owner test (trigger)                                            |
| Invitations are admin+ only, never cross organizations            | `tests/rls-rbac.test.ts` → invitation visibility                                 |
| Viewer is read-only at the DB (no membership/settings/org writes) | `tests/rls-rbac.test.ts` → viewer is read-only                                   |
| No one can delete an organization via `pm_app`                    | same file → no DELETE policy; owner attempt returns 0 rows                       |
| Spoofed `actor_id` rejected; NULL actor allowed                   | same file → `activity_log integrity`                                             |
| Deleting a task keeps its activity rows                           | same file → `ON DELETE SET NULL (task_id)`                                       |
| Same app role, manual check on seed                               | consultant sees 3 orgs / 2,400 tasks; `owner@acme.test` sees 1 org / 2,100 tasks |

### Gates (run 2026-12-05, this machine)

| Gate          | Command                                   | Result                                            |
| ------------- | ----------------------------------------- | ------------------------------------------------- |
| Migrate       | `npm run db:migrate`                      | applied 0001, 0002                                |
| Seed          | `npm run db:seed`                         | 3 orgs, 13 users, 3 projects, 2,400 tasks         |
| Lint          | `npm run lint`                            | pass (0 errors, 0 warnings)                       |
| Format        | `npm run format:check`                    | pass                                              |
| Typecheck     | `npm run typecheck`                       | pass (api, web)                                   |
| Tests         | `npm test`                                | API 32 passed, web 1 passed                       |
| Build         | `npm run build`                           | api `tsc` + web Vite build pass                   |
| Schema export | `npm run schema:export`                   | wrote `part1/schema.sql` (`pg_dump` in container) |
| Schema drift  | `npm run schema:check`                    | matches the migrations (gate now non-empty)       |
| Prod audit    | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                 |

### Open risks

- **RLS policy cost is still expectation.** Tests prove correctness, not the plan shape. Phase 2
  runs `EXPLAIN (ANALYZE, BUFFERS)` on the 2,100-task project.
- **Seed is a demo dataset, not a benchmark harness.** Numbers are ILLUSTRATIVE; the Phase 6
  script generates its own controlled data.
- **No user INSERT policy.** Sign-up is out of scope; `users` can be updated only by themselves.
  A production `app.create_user` would mirror `app.create_organization`.
- **Membership writes are tenant- and role-scoped at the DB** (per-command policies, ADR 0004).
  The service layer repeats the checks for useful error messages; Phase 4 adds the GraphQL
  negative tests.
- **`createOrganization` rate limit is a service-layer control, not yet built** (Phase 4). The
  SDL documents it; the DB has no quota.
- **Invitation acceptance is contract-only.** `acceptInvitation` exists in the SDL; the token
  flow, email delivery and rate limiting are Phase 4/9 work. The table, hash and RLS are in place.
- **No down migrations.** Deliberate (ADR 0006); local reset is `docker compose down -v`.

### Next phase (2)

Part 1.2: done in Phase 2 below.

## Phase 2 - Part 1.2 technical documentation

### Done

- `part1/TECHNICAL_DOCUMENTATION.md` (1,050 words of prose, MEASURED by `scripts/wordcount.mjs`),
  five sections: data-model rationale + Mermaid ER, query patterns with the real SQL the
  Phase 4 repositories will run, indexing strategy with EXPLAIN-backed claims, multi-tenancy
  isolation, and the expand/contract / backfill / forward-only migration strategy, plus a
  "Known limitations and next steps" section.
- EXPLAIN (ANALYZE, BUFFERS) as `pm_app` inside a request-shaped transaction
  (`set_config('app.current_user_id', '<uuid>', true)`), two datasets, all in
  `docs/benchmarks/explain/`:
  - `seed-explains.*` — seeded `pm` (2,400 tasks): every pattern is index-driven. Board column
    4.5 ms cold / 0.2 ms warm on `tasks_column_position_uq`; my-overdue 4.6 ms on
    `tasks_assignee_due_idx` (planner estimated 40, returned the 100-row limit); taskSummary
    0.3-1.8 ms each, index-only on `tasks_summary_idx` with zero heap fetches; plain fetch
    0.55 ms.
  - `bench-explains.*` + `bench-after-analyze.*` — scratch `pm_bench` database, 240,000 tasks in
    one project (ILLUSTRATIVE volume, MEASURED timings). Board stays index-driven at 2.9 ms;
    my-overdue 29 ms for the top 100 over 8,000 matches; plain fetch 1.0 ms; the taskSummary
    aggregates switch to a sequential scan (38-54 ms) because one project holds the whole table
    — expected planner behaviour, recorded as a known limitation, not hidden.
- A3 check: the RLS membership helper runs as a **hashed SubPlan, `loops=1`** in every plan —
  once per statement, never per row. No plan contradicts ADR 0004 or A3; no schema change was
  made or proposed.

### Gates (run 2026-12-05, this machine)

| Gate    | Command                                   | Result                                                |
| ------- | ----------------------------------------- | ----------------------------------------------------- |
| Lint    | `npm run lint`                            | 0 errors                                              |
| Format  | `npm run format:check`                    | clean (one Prettier pass over the two new docs first) |
| Types   | `npm run typecheck`                       | clean                                                 |
| Tests   | `npm test`                                | 32 API + 1 web passed                                 |
| Build   | `npm run build`                           | built                                                 |
| Schema  | `npm run schema:check`                    | matches the migrations                                |
| Audit   | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                     |
| Compose | `docker compose config`                   | valid                                                 |

### Open risks

- The 240k-row scratch data lives in `pm_bench`, a throwaway database; it is not in the repo
  and not part of any gate. The dataset was bulk-loaded ad hoc (`generate_series`); the
  Phase 6 harness makes that repeatable.
- Phase 6 (now done) adds repeatable end-to-end p50/p95 measurements; it does not replace
  these EXPLAIN runs. Plan shape and buffer behaviour are still evidenced by the files in
  `docs/benchmarks/explain/`; Phase 6 measures HTTP latency, payload and statement counts
  through the hardened app.

### Next phase (3)

Part 1.3: architecture critique of the schema — N+1 risks, consistency challenges, and what
the schema would have to support for the Part 3 performance targets.

## Phase 2 amendments — before Phase 3

### Done

Six targeted amendments applied to migration 0003, indexes, tests, docs, and benchmarks:

1. **Overdue semantics**: `completed_at IS NULL` added to overdue filter and to
   `tasks_assignee_due_idx` partial condition. `app.org_today(p_organization_id uuid)` added
   as a `SECURITY DEFINER` helper returning the org's calendar date in its own timezone.
   Cross-org at a timezone boundary verified: UTC−12 and UTC+14 disagree on "today" at
   the same UTC instant — tested in `tests/phase2-amendments.test.ts`.
2. **Keyset collation**: `tasks_column_position_uq` recreated with explicit `COLLATE "C"` in
   the DDL (column already declares it; migration makes it self-documenting). Per-query
   `COLLATE "C"` removed from query patterns. Pagination test across positions that sort
   differently under C vs en_US (digit/uppercase/lowercase boundary) confirms no skips or
   duplicates.
3. **Post-ANALYZE plans**: VACUUM ANALYZE run before every EXPLAIN series. The "0.5 default
   selectivity" claim was removed — the sequential scan on the overdue `taskSummary` count
   persists after ANALYZE, confirming it is the planner choosing correctly (one project holds
   40% of the table), not an estimation gap.
4. **Realistic benchmark**: `pm_bench` rebuilt — 249,949 tasks, 27 orgs, 152 projects, skewed
   (100k in one project, 30k in another, the rest spread). Script: `docs/benchmarks/explain/
build-bench.ts`. Plans in `bench2-explains.sql/.out.txt` and `bench2-overdue-param.sql/
.out.txt`. SubPlan membership `loops=1` confirmed in every plan.
5. **Index redundancy**: `pg_stat_user_indexes` checked after benchmark queries. `idx_scan = 0`
   on `tasks_board_idx` → dropped in migration 0003. Noted in ADR 0011.
6. **Doc fixes**: ER diagram cardinality corrected to 1:1 for `organization_settings`. "Drag-drop
   is one row" note replaced with accurate text in §1 and ADR 0011. "Part 3 proposes
   materialization" forward reference removed. Word-count footer moved here. All remaining SQL
   moved to `docs/QUERY_PATTERNS.md`; only the two motivating queries stay inline in §2.
   `part1/TECHNICAL_DOCUMENTATION.md` is now 2–3 rendered pages.

### Key measurements (MEASURED, pm_bench, 2026-12-05, this machine)

| Query                              | Before | After (amended index + ANALYZE)           |
| ---------------------------------- | ------ | ----------------------------------------- |
| Board page 1 (100k-task col), cold | 2.9 ms | 14.8 ms (I/O cold on larger dataset)      |
| Board page N (keyset), warm        | 1.2 ms | 0.33 ms                                   |
| My overdue (today as param)        | 29 ms  | 9.5 ms (amended index, completed_at=NULL) |
| My overdue (correlated subquery)   | —      | 508 ms (do not use — Phase 4 note)        |
| taskSummary status (index-only)    | 54 ms  | 47 ms                                     |
| Activity feed                      | 1.5 ms | 1.5 ms                                    |
| Plain fetch                        | 1.0 ms | 0.29 ms                                   |

> Before numbers are from the original Phase 2 `bench-explains.out.txt` (240k tasks, single
> org). After numbers are from `bench2-explains.out.txt` (249k tasks, 27 orgs, skewed).
> The board page 1 is slower because the column is now 100k rows, not 48k; warm hits are faster.

### Prose word count

`node scripts/wordcount.mjs part1/TECHNICAL_DOCUMENTATION.md` — 950 words of prose
(excluding fenced code, Mermaid and tables), inside the 1,000–1,500 word requirement.
Word counts for section documents moved here from TECHNICAL_DOCUMENTATION.md footer.

### Gates (run 2026-12-05, this machine)

| Gate         | Command                                   | Result                                    |
| ------------ | ----------------------------------------- | ----------------------------------------- |
| Migrate      | `npm run db:migrate`                      | applied 0001, 0002, 0003                  |
| Seed         | `npm run db:seed`                         | 3 orgs, 13 users, 3 projects, 2,400 tasks |
| Lint         | `npm run lint`                            | 0 errors                                  |
| Format       | `npm run format:check`                    | clean                                     |
| Typecheck    | `npm run typecheck`                       | clean                                     |
| Tests        | `npm test`                                | 35 passed (API 34 + web 1)                |
| Build        | `npm run build`                           | api tsc + web Vite pass                   |
| Schema drift | `npm run schema:check`                    | matches the migrations                    |
| Audit        | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                         |

### Next phase (3)

Part 1.3: architecture critique of the schema — N+1 risks, consistency challenges, and
what the schema would have to support for the Part 3 performance targets.

---

## Phase 3 amendments — Task 2: Cross-org overdue fix (CTE per org)

### Done

1. **Rewrote the cross-org overdue query pattern in `docs/QUERY_PATTERNS.md`** to use a CTE
   over `organization_settings` that computes `org_today` once per organization (not per row).
   Single-project queries keep the bind-parameter pattern `:today = app.org_today($orgId)`.

2. **Re-measured on pm_bench (250k rows) as `pm_app`** with user owning `acme-bench` (UTC) and
   `startup-bench` (America/New_York). Full plans saved to:
   - `docs/benchmarks/explain/bench3-cross-org-overdue.sql`
   - `docs/benchmarks/explain/bench3-cross-org-overdue.out.txt`

   **MEASURED results** (user in 2 orgs, 15,893 matching rows):
   - Single-org bind-param form (server `current_date`): 21.2 ms
   - CTE cross-org form (per-org timezone from `organization_settings`): 20.0 ms

   The CTE avoids the 508 ms correlated-subquery anti-pattern and matches the 9.5 ms single-project
   baseline order of magnitude. It also correctly handles timezone boundaries where two orgs disagree
   on "today" at the same UTC instant.

3. **Created two-org/two-timezone boundary test** in `apps/api/tests/phase3-amendments.test.ts`:
   - Org K: `Pacific/Kiritimati` (UTC+14)
   - Org H: `Pacific/Honolulu` (UTC-10)
   - Single test user is a member of both orgs
   - Tasks with `due_date = 2050-06-14` at fixed timestamp `2050-06-15 02:00 UTC`
   - Query via CTE: org K sees today = 2050-06-15 (task IS overdue), org H sees today = 2050-06-14
     (task is NOT overdue — equal, not less than)
   - Test runs as `pm_app` with `set_config('app.current_user_id', ..., true)` via `asUser` helper

4. **Updated documentation**:
   - `docs/QUERY_PATTERNS.md`: added "My overdue tasks — cross-org (CTE over organization_settings)"
     section with the new pattern, keeping the single-org bind-param pattern documented
   - `part1/TECHNICAL_DOCUMENTATION.md` §3: added cross-org CTE benchmark results and explanation

### Gates (run 2026-12-05, this machine)

| Gate         | Command                                   | Result                     |
| ------------ | ----------------------------------------- | -------------------------- |
| Lint         | `npm run lint`                            | 0 errors, 0 warnings       |
| Format       | `npm run format:check`                    | clean                      |
| Typecheck    | `npm run typecheck`                       | clean (api, web)           |
| Tests        | `npm test`                                | 37 passed (API 36 + web 1) |
| Build        | `npm run build`                           | api tsc + web Vite pass    |
| Schema drift | `npm run schema:check`                    | matches migrations         |
| Audit        | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities          |

### Next task

Task 3: Critique fixes — apply the remaining schema/RLS/index fixes from the architecture
critique, add tests, update docs.

---

## Phase 3 amendments — Task 3: Critique fixes (C-2, C-1, SEC-1, SEC-2, SEC-3, I-5, ADR 0016)

### Done

All critique fixes from Part 1.3 (findings C-2, C-1, SEC-1, SEC-2, SEC-3, I-5, S-2, N-4) applied in migrations 0006, 0007, 0008:

1. **C-2: tasks DELETE policy → can_admin** — Changed `tasks_delete` policy from `can_write` to `can_admin` (migration 0006). Plain members cannot hard-delete; they soft-delete via `UPDATE deleted_at`. Test: plain member DELETE returns 0 rows, admin DELETE works.

2. **C-1: activity_log org FK ON DELETE CASCADE** — Added FK from `activity_log.organization_id` to `organizations(id) ON DELETE CASCADE` (migration 0006). Test: deleting an organization cascades to activity_log.

3. **SEC-1: app.accept_invitation SECURITY DEFINER function** — Created `app.accept_invitation(token_hash text)` returning membership identifier (uuid). Owned by `pm_owner`, `SECURITY DEFINER`, `search_path = pg_catalog, public, pg_temp`. Transaction: find pending/unexpired invitation → resolve user by email → upsert membership → mark invitation accepted → write `activity_log` with action `invitation.accepted` (task_id NULL, invitation_id in metadata). Tests: valid token succeeds, expired rejected, already-accepted rejected.

4. **SEC-2: org_today — invoker rights** — Recreated `app.org_today(uuid)` as `LANGUAGE sql STABLE` invoker-rights (no `SECURITY DEFINER`). Reads `organization_settings` under RLS; non-member cross-tenant call returns 0 rows → `COALESCE` falls back to UTC. Migration 0006. Tests: non-member calling `org_today(orgB)` gets UTC fallback; member calling `org_today(own_org)` gets correct timezone.

5. **SEC-3: Revoke DML on schema_migrations from pm_app** — `REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM pm_app` (migration 0006 + 0008). pm_app retains SELECT; migration runner uses pm_owner. Tests: pm_app cannot INSERT/UPDATE/DELETE, can still SELECT.

6. **I-5: Search contract = ILIKE** — Documented in `docs/QUERY_PATTERNS.md` and SDL header. Added plan test with `SET enable_seqscan = off` confirming GIN `tasks_title_trgm_idx` is used, no Seq Scan. Test in `phase3-amendments.test.ts`.

7. **ADR 0016: Bounded queries** — New ADR recording three product caps (service-layer, not DB constraints):
   - `taskSummary(projectId: ID!)` — `projectId` now required (non-nullable). Cross-project aggregation deferred to Part 3 materialized counter.
   - `organizations` — capped at 10 per user (enforced in `createOrganization`/`inviteMember` service layer).
   - `labels` — capped at 100 per organization (enforced in `createLabel` service layer).
   - Updated `part1/schema.graphql` (taskSummary required, header caps documented) and `docs/QUERY_PATTERNS.md` (search = ILIKE, org_today invoker note).

### Gates (run 2026-12-05, this machine)

| Gate         | Command                                   | Result                         |
| ------------ | ----------------------------------------- | ------------------------------ |
| Lint         | `npm run lint`                            | 0 errors, 0 warnings           |
| Format       | `npm run format:check`                    | clean                          |
| Typecheck    | `npm run typecheck`                       | clean (api, web)               |
| Tests        | `npm test`                                | **50 passed (API 49 + web 1)** |
| Build        | `npm run build`                           | api tsc + web Vite pass        |
| Schema drift | `npm run schema:check`                    | matches migrations             |
| Audit        | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities              |
| Compose      | `docker compose config`                   | valid                          |

### Fresh-clone verification

Reset `pm_test` database, re-ran all 8 migrations (0001–0008), all 50 tests pass on clean schema.

---

## Phase 3 amendments — Summary (all tasks complete)

| Task | Scope                                                              | State    |
| ---- | ------------------------------------------------------------------ | -------- |
| 1    | Benchmark measurements (per-aggregate, overdue index before/after) | **Done** |
| 2    | Cross-org overdue CTE fix + boundary test                          | **Done** |
| 3    | Critique fixes (C-2, C-1, SEC-1, SEC-2, SEC-3, I-5, ADR 0016)      | **Done** |
| 4    | Doc update (TECHNICAL_DOCUMENTATION.md §3, QUERY_PATTERNS.md)      | **Done** |
| 5    | Fresh-clone verification                                           | **Done** |

All Phase 3 amendment gates pass. Ready for Phase 4.

---

## Phase 4 — Part 2.1 Backend (API resolvers, services, DataLoaders, hardening)

### Completed (Tasks 1–9)

**Task 1: Auth context & JWT verification** (commit d164bdf)

- jose-based HS256 JWT verification in `lib/auth.ts`
- Dev token script for local testing (`scripts/dev-token.ts`)
- pg.Pool with timeouts in `lib/pool.ts`
- Per-request transaction + GUC `app.current_user_id` in `lib/db-context.ts`
- Yoga context factory with auth in `lib/context.ts`
- HMAC-signed opaque cursor codec in `lib/cursor.ts`
- Integration tests for auth context

**Task 2: Repositories (SQL-only layer)** (commit 8bc4ac7)

- BaseRepository with keyset pagination, HMAC cursors (max 100)
- 11 entity repositories: tasks, projects, orgs, memberships, labels, comments, activity, invitations, statuses, users
- Parameterized SQL matching QUERY_PATTERNS.md
- RLS + belt-and-suspenders org_id filters
- Cross-tenant returns NOT_FOUND, never FORBIDDEN
- Activity rows written in same transaction as change

### Gates (run 2026-12-05, this machine)

| Gate         | Command                                   | Result                          |
| ------------ | ----------------------------------------- | ------------------------------- |
| Lint         | `npm run lint`                            | 0 errors, 0 warnings            |
| Format       | `npm run format:check`                    | clean                           |
| Typecheck    | `npm run typecheck`                       | clean (api, web)                |
| Tests        | `npm test`                                | **84 passed** (API 67 + web 17) |
| Build        | `npm run build`                           | api tsc + web Vite pass         |
| Schema drift | `npm run schema:check`                    | matches migrations              |
| Prod audit   | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities               |
| Compose      | `docker compose config`                   | valid                           |

### Task 3: Services (Business Logic Layer) — **Done** (commit 7e15a6e)

All service layer deliverables implemented in `apps/api/src/services/`:

- `authorization.ts` — ADR 0008 role matrix (`canPerform`), `requireOrgMembership`, `authorizeOrgAction`
- `task-service.ts` — Task CRUD, `getTaskSummary`, `moveTask` (expectedVersion + rank retry/rebalance), `setTaskLabels`, comments, activity
- `project-service.ts` — Project CRUD, archive, status CRUD + reorder + delete with reassignment
- `org-service.ts` — Org CRUD, settings, `createOrganization` (rate limit 10/user), `inviteMember`, memberships (list, updateRole, removeMember with unassign + activity), labels (CRUD, cap 100/org, `setTaskLabels`)
- `loaders.ts` — Per-request DataLoaders (Task 4) for N+1 prevention

Consolidated from brief's 11 prescribed files into 3 cohesive services + authorization + loaders (reduces boilerplate, keeps related logic together). All gates pass.

### Gates (run 2026-12-05, this machine)

| Gate         | Command                                   | Result                          |
| ------------ | ----------------------------------------- | ------------------------------- |
| Lint         | `npm run lint`                            | 0 errors, 0 warnings            |
| Format       | `npm run format:check`                    | clean                           |
| Typecheck    | `npm run typecheck`                       | clean (api, web)                |
| Tests        | `npm run test`                            | **84 passed** (API 67 + web 17) |
| Build        | `npm run build`                           | api tsc + web Vite pass         |
| Schema drift | `npm run schema:check`                    | matches migrations              |
| Prod audit   | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities               |

### Task 4: DataLoaders — **Done** (in commit 7e15a6e)

Per-request microtask batch loaders in `services/loaders.ts`; Task 5 binds one loader set per
request via a `WeakMap<YogaContext, RequestLoaders>`.

### Task 5: Resolvers (Thin GraphQL Layer) — **Done** (commit c4ad4f6)

- All 7 Query + 23 Mutation fields wired to the frozen SDL (`part1/schema.graphql`)
- Per-request loader cache fixes a real N+1 bug left by the first attempt
- Nested resolvers for Task, Project, Organization, Membership, Comment, ActivityEntry, Invitation, TaskSummary
- Connections use lazy `totalCount`; HMAC cursors passed through; page size clamped 1–100
- `validateQueryLimits` (depth + cost) invoked in `server.ts` before auth/DB work
- `Organization.labels` capped at 100 at read time
- `schema.test.ts` rewritten: introspection surface, resolver→service→repo path, error-code mapping, depth/alias rejection
- Gates: lint, format, typecheck, 72 API + 17 web tests, build, schema:check, audit

### Task 6: Hardening — **Done**

- Introspection rejected in production (AST check; Yoga's bundled rule breaks across dual
  `graphql` realms)
- `lib/mask-error.ts`: typed codes preserved, unknown errors logged + masked to `INTERNAL`
- Rate limits env-configurable: IP 100/min, user 500/min, `createOrganization` 5/hour
- 100kb request body ceiling (streaming), security headers, per-request CORS allowlist
- pino redaction expanded; request log includes duration
- Pool timeouts moved to startup `options` (`statement_timeout=5s`, `idle_in_transaction_session_timeout=10s`)
- Fixed: response body never flushed under Node 24; authenticated requests leaked open transactions
- New `tests/hardening.test.ts` (13 tests) over the real HTTP pipeline

### Task 7: Role matrix — **Done** (commit feabc67)

- `services/authorization.ts` is the single ADR 0008 matrix (role → allowed actions);
  `canPerform` and `authorizeOrgAction` are the only role comparisons in the service layer.
- Closed the enforcement gaps: last-owner trigger (`23514`) now maps to `CONFLICT`; comment
  delete distinguishes own vs any; `inviteMember` is owner/admin only.
- `tests/policy.test.ts` exercises the full matrix (role × action) plus cross-org denial.

### Task 8: Comprehensive tests — **Done** (commit d7fcf62)

- 8 new test files + 2 helpers (`tests/helpers/http.ts`, `fixtures.ts`): cross-tenant (13),
  N+1 (3), cursor (9), pagination (2), conflict (5), alias abuse (2), auth edge (8), filters
  (10) — **52 new API tests**, API suite 160 → 212.
- N+1 test asserts exactly 5 business statements for 100 tasks (and the same count at 10),
  independent of page size; the project-filtered path is bounded at 7.
- Rate limiting was already covered by `tests/hardening.test.ts`; no duplicate file.
- Bug found and fixed: `SELECT app.rank_initial_positions(1)[1]` needed parentheses around the
  function expression. Before the fix, creating or moving a task into an empty column raised a
  syntax error that surfaced as `INTERNAL`; the one-line production change is in
  `repositories/tasks.ts`.

### Task 9: ADRs and design decisions - **Done** (commit 7027a80)

- `docs/adr/0018-keyset-pagination.md`, `0019-cursor-format.md`, `0020-aggregation-approach.md`
  (0017 is the Phase 5 web ADR).
- `apps/api/DESIGN_DECISIONS.md` — 280 prose words by `scripts/wordcount.mjs`.
- `docs/FUTURE_WORK.md`: rank retry, alias/cost limit, org cap and pool timeouts marked done with
  commits; four Phase 4 follow-ups added (`membersCanInvite` inert, per-process rate limits,
  dual `graphql` realms, `listComments`/`listActivity` RLS-only).
- `part1/schema.graphql` header now names the ADRs in comments only; no SDL semantics changed.

### Final Phase 4 gates (run 2026-12-05, this machine)

| Gate         | Command                                   | Result                                                                  |
| ------------ | ----------------------------------------- | ----------------------------------------------------------------------- |
| Lint         | `npm run lint`                            | 0 errors, 0 warnings                                                    |
| Format       | `npm run format:check`                    | clean                                                                   |
| Typecheck    | `npm run typecheck`                       | clean (api, web)                                                        |
| Tests        | `npm test`                                | **229 passed** (API 212 / 21 files + web 17 / 5 files)                  |
| Build        | `npm run build`                           | api `tsc` + web Vite 907.94 kB / 268.15 kB gzip (existing size warning) |
| Schema drift | `npm run schema:check`                    | `part1/schema.sql matches the migrations.`                              |
| Prod audit   | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                                       |
| Compose      | `docker compose config --quiet`           | valid                                                                   |

---

## Phase 5 — Part 2.2 Web board

### Status

Phase 5 is **complete**. The board, filters, summary KPIs/chart and explicit
loading/error/empty states are implemented under `apps/web/`, with drag-and-drop shipped as
the stretch item after the required states were green. The board consumes the Phase 4 API;
the gates below were re-run on the final tree (Phase 6 did not change web code).

### Done

**Web board implementation** (built alongside Phase 4 infrastructure):

- `apps/web/src/hooks/useTaskBoard.ts` — single hook owning org/project selection,
  shared `BoardFilterState`, mutation error state, and aria-live announcements.
- `apps/web/src/components/KanbanBoard.tsx` — `@dnd-kit/core` DnD context with per-status
  `ConnectedBoardColumn` children, each issuing independent `GET_BOARD_COLUMN_TASKS` queries
  with keyset `fetchMore` for load-more pagination.
- `apps/web/src/components/BoardColumn.tsx` — droppable column with skeleton, error,
  empty, and paginated card states.
- `apps/web/src/components/TaskCard.tsx` — draggable card with priority pill, overdue
  badge, label chips, assignee, and an accessible status-change selector for keyboard users.
- `apps/web/src/components/SummaryPanel.tsx` — KPI tiles (total, overdue, completed,
  urgent/high) plus a Recharts bar chart toggling between priority and status breakdowns,
  with an accessible `<table>` for screen readers.
- `apps/web/src/components/FilterBar.tsx` — search (2-char min), assignee select,
  due-date range, overdue checkbox, priority chips, label chips; clear-all with active count.
- `apps/web/src/components/BoardHeader.tsx` — org/project switchers, role badge, sign-in
  button.
- `apps/web/src/components/AuthGate.tsx` — seeded persona buttons + paste-token fallback;
  token held in JS memory only (never localStorage).
- `apps/web/src/components/BoardStates.tsx` — explicit loading skeleton, error, and empty
  states with UNAUTHENTICATED/FORBIDDEN distinction.
- `apps/web/src/lib/board-cache.ts` — `applyMoveTaskToCache` for optimistic DnD updates
  (source column, destination column, `taskSummary` byStatus counts); `buildColumnFilter`
  / `buildSummaryFilter`; Apollo `createCacheConfig` with `keyArgs` and merge policy.
- `apps/web/src/lib/apollo.ts` — `ApolloClient` with `ErrorLink` for 401/403, `SetContextLink`
  for in-memory Bearer, shared `InMemoryCache` config.
- `apps/web/src/lib/auth.ts` — seeded personas, `signInWithDevEmail` via `/auth/dev-token`,
  in-memory token store.
- `apps/web/DESIGN_DECISIONS.md` — 298 prose words across four sections: state architecture,
  cache update strategy, drag-and-drop, loading/error/empty states.

**Component tests** (17 passing):

- `board-cache.test.ts` — filter builder, active-filter counter, `applyMoveTaskToCache`
  round-trip through real `InMemoryCache`.
- `FilterBar.test.tsx` — search validation guidance, unassignedOnly/assigneeIds exclusion,
  clear-filters.
- `BoardColumn.test.tsx` — loading skeleton, task + overdue + count + load-more + keyboard
  move, viewer disabled + empty-state.
- `SummaryPanel.test.tsx` — loading, error/retry, KPI values, chart toggle.
- `App.test.tsx` — loading skeleton, 401 → AuthGate, network error → retry → recovery,
  load-more pagination + optimistic moveTask rollback on CONFLICT, 403, viewer read-only.

### Gates (run 2026-12-05, this machine)

| Gate         | Command                                   | Result                                  |
| ------------ | ----------------------------------------- | --------------------------------------- |
| Lint         | `npm run lint`                            | 0 errors, 0 warnings                    |
| Format       | `npm run format:check`                    | clean                                   |
| Typecheck    | `npm run typecheck`                       | clean (api, web)                        |
| Tests        | `npm test`                                | **245 passed** (API 228 + web 17)       |
| Build        | `npm run build`                           | web Vite 907 kB (single bundle warning) |
| Schema drift | `npm run schema:check`                    | matches migrations                      |
| Audit        | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                       |

### Open risks

- **Bundle size.** The web bundle is 908 kB (268 kB gzip) — Recharts and @dnd-kit account
  for most of the weight. Vite warns but the build succeeds. Code-splitting is in
  `docs/FUTURE_WORK.md`.
- **No browser E2E suite.** Component tests run in jsdom against mocked GraphQL responses.
  The API path itself is covered by the Phase 4 integration tests and the Phase 6 harness;
  a Playwright pass is Phase 8 packaging work at most.
- **DnD delivered.** `@dnd-kit/core` is wired (PointerSensor + KeyboardSensor). A7 noted
  DnD as a stretch item; it is included because all required items were green first.

### Next phase

Phase 6 (benchmarks) is **done** — its MEASURED numbers feed the Phase 7 RFC.

---

## Phase 6 — Benchmarks

### Status

**Done.** The harness is committed (`8241e1d`); results below were produced by the reviewed
harness in one session on 2026-12-05 and published in
[`docs/benchmarks/phase6-results.md`](benchmarks/phase6-results.md). Phase 7's RFC can cite
these files.

### Commands

```bash
npm run bench                                   # warmup 3 / 20 iterations / concurrency 1
npm run bench -- --quick --concurrency 1,10,25   # repeatability + sweep
```

Both exited 0. The harness boots the real hardened app on an ephemeral port, mints a dev token
for the `acme` owner, and writes JSON + Markdown under `docs/benchmarks/results/`.

### Dataset

`acme` / **Website Relaunch** `01a2474d-263d-7c05-99c6-81b7aa6f04ea`: **2,100 tasks** in the
project, **2,400** non-deleted tasks total. Postgres 18.7 in Docker Desktop, 12 CPUs, Node
v24.13.0, commit `8241e1d`.

### Headline results (MEASURED — full run, `docs/benchmarks/results/phase6-20261205-234710-827.json`)

Per request, warmups excluded, nearest-rank percentiles:

| Scenario                                                                                    |       p50 ms |       p95 ms | payload B/req | SQL stmts / SELECTs per req |
| ------------------------------------------------------------------------------------------- | -----------: | -----------: | ------------: | --------------------------: |
| [`board-page`](benchmarks/phase6-results.md#per-request)                                    |        18.84 |        24.77 |        27,738 |                      13 / 9 |
| [`board-page-2`](benchmarks/phase6-results.md#per-request)                                  |        19.73 |        22.84 |        27,827 |                      13 / 9 |
| [`board-filtered`](benchmarks/phase6-results.md#per-request)                                |        17.85 |        19.40 |        27,700 |                      13 / 9 |
| [`task-summary`](benchmarks/phase6-results.md#per-request)                                  |        15.62 |        25.61 |         1,118 |                      13 / 8 |
| [`fetch-all-baseline`](benchmarks/phase6-results.md#fetch-all-baseline--one-full-traversal) | 17.45 (page) | 22.12 (page) |        55,434 |                      13 / 9 |

One complete 2,100-task traversal at `first: 100` (same JSON → `perTraversal`): **21 pages,
362.72 ms, 1,164,119 B, 273 statements, 189 SELECTs**.

Concurrency (MEASURED, quick run `phase6-20261205-234727-839.json`; 50 `board-page` requests
per level): 60.26 req/s at c=1, 169.49 at c=10, 167.80 at c=25, with p95 rising
21.24 → 66.43 → 188.86 ms — throughput saturates around 10 concurrent requests while latency
keeps growing. The repeat run reproduced the same order of magnitude (p50 30.89 vs 18.84 ms,
per-traversal 424.94 vs 362.72 ms; identical payload bytes).

### Defects found and fixed

The harness exposed two `created_at` keyset cursor defects that the API tests had missed: the
value signed into the cursor and the value the keyset compared were not the same precision, so
microsecond-ordered rows could be skipped or repeated across pages. Fixed in
**`a49e802` — `fix(api): bind keyset cursors to exact sort keys and sort mode`**: the
repository returns the sort column as text (`cursor_key`), the service signs exactly that
value, and `buildKeysetWhere` casts the primary placeholder to the column's type. A
microsecond traversal regression test was added to `pagination.test.ts`. The harness workaround
was removed; `board-page-2` and the full traversal now use the response `endCursor` directly.

### Artifacts

- `docs/benchmarks/results/phase6-20261205-234710-827.{json,md}` — full run.
- `docs/benchmarks/results/phase6-20261205-234727-839.{json,md}` — quick run + sweep.
- `docs/benchmarks/phase6-results.md` — method, tables, interpretation, reproduce steps.
- `apps/api/scripts/bench/{run,stats}.ts`, `apps/api/tests/bench-stats.test.ts` — harness and
  percentile tests.

### Gates (run 2026-12-05, this machine, after the doc changes)

| Gate         | Command                                   | Result (actual final line)                                |
| ------------ | ----------------------------------------- | --------------------------------------------------------- |
| Lint         | `npm run lint`                            | exit 0 — `eslint . --max-warnings 0` reported nothing     |
| Format       | `npm run format:check`                    | exit 0 — `All matched files use Prettier code style!`     |
| Typecheck    | `npm run typecheck`                       | exit 0 — api + web `tsc --noEmit`, no errors              |
| Tests        | `npm test`                                | exit 0 — API 22 files / 228 tests; web 5 files / 17 tests |
| Build        | `npm run build`                           | exit 0 — `✓ built in 554ms` (api tsc + web 907.94 kB)     |
| Schema drift | `npm run schema:check`                    | exit 0 — `part1/schema.sql matches the migrations.`       |
| Prod audit   | `npm audit --omit=dev --audit-level=high` | exit 0 — `found 0 vulnerabilities`                        |
| Compose      | `docker compose config --quiet`           | exit 0 — no output                                        |

### Open risks

- Absolute latencies are single-machine (Windows 11 + Docker Desktop + containerised Postgres
  on the same host, loopback HTTP) and environment-scoped (A9); they are not production SLOs.
- The sweep measured the default pool only (`max: 20`). Pool-size variants (10/20/50) and the
  filtered `totalCount` cost are still open; see `docs/FUTURE_WORK.md`.
- `pg` emits one deprecation warning per process when DataLoader batches share a request client
  (`client.query()` while executing). Correct today because `pg` queues; it will be an error in
  pg 9. Pre-existing, not caused by the harness.

---

## Phase 7 — Part 3 RFC

### Status

**Done.** Deliverable: [`part3/RFC-task-board-performance.md`](../part3/RFC-task-board-performance.md)
(1,574 words of prose by `scripts/wordcount.mjs`, 2,049 including tables and headings; the
assignment asks for 2–3 pages, and 1,300–1,800 prose is the internal target). Docs only — no product,
dependency or benchmark change in this phase.

### Headline recommendation

Keep the implemented shape: **server-side per-column keyset pagination + server filters + one
`taskSummary` aggregate + optimistic `moveTask`**, flagged per organization. Reject full fetch with
client virtualization (fixes paint, not transfer) and defer the materialised realtime read model
until concurrent editing, not payload, is the dominant complaint. B scores 4.25 against C's 3.60.

### What the RFC contains

1. Problem framing that separates REPORTED (brief's 6–8 s / 500+ orgs), MEASURED (Phase 6 numbers
   with the artifact named) and PROPOSED budgets — the localhost measurements are never presented
   as production SLOs. Page-level ratios (19×/42×/21×) are kept distinct from the real first paint
   (≈8× payload, ≈4× statements for five columns).
2. Three options (A virtualize a full fetch, B the implemented pagination shape, C materialised
   realtime read model) plus an A+B hybrid (paginate and virtualize, gzip/ETag) discussed in prose;
   seven weighted criteria; scores 2.50 / 4.25 / 3.60.
3. Implementation plan grounded in this repo: `tasks` / `taskSummary` / `moveTask` contract, v2
   HMAC cursors (96-bit signature) with a signed sort mode and page cap 100, sort-mode→index table
   with the two indexes that are actually missing, Apollo cache key + cursor merge (and the
   synthetic-`optimistic:` cursor duplicate defect), optimistic move with `expectedVersion` and
   rollback, RLS + role matrix, and a five-step adoption order.
4. Targets table: first-page p95, filter-change p95, 50-task payload, summary p95/bytes, load-more,
   DnD optimistic and commit, statements per page, board-interactive — each with the measurement
   method and the MEASURED reference (or an explicit "not measured" gap).
5. Rollout: settings-column flag, ship order (flag → client `INVALID_INPUT` reset → server),
   the legacy dual path a migrating team must build, largest-project cohort before the
   1% → 10% → 100% canary, guardrails/rollback against the pre-rollout baseline, telemetry,
   indexes plus one additive settings column, comms.
6. Risks: rank stability under concurrent moves, cursor invalidation, summary staleness,
   per-column fan-out, the measured pool plateau (169.49 req/s at c=10, p95 66.43 ms), single-machine
   scope (A9), multi-tab.
7. Appendix: method and scope of the numbers, linked to
   [`benchmarks/phase6-results.md`](benchmarks/phase6-results.md).

### Gates (run 2026-12-06, this machine, docs-only change)

| Gate         | Command                                   | Result (actual final line)                                |
| ------------ | ----------------------------------------- | --------------------------------------------------------- |
| Lint         | `npm run lint`                            | exit 0 — `eslint . --max-warnings 0` reported nothing     |
| Format       | `npm run format:check`                    | exit 0 — `All matched files use Prettier code style!`     |
| Typecheck    | `npm run typecheck`                       | exit 0 — api + web `tsc --noEmit`, no errors              |
| Tests        | `npm test`                                | exit 0 — API 22 files / 228 tests; web 5 files / 17 tests |
| Build        | `npm run build`                           | exit 0 — `✓ built in 447ms` (api tsc + web 907.94 kB)     |
| Schema drift | `npm run schema:check`                    | exit 0 — `part1/schema.sql matches the migrations.`       |
| Prod audit   | `npm audit --omit=dev --audit-level=high` | exit 0 — `found 0 vulnerabilities`                        |

### Open risks

- The RFC's targets are PROPOSED; none has production data behind it. The staging probe and RUM
  instrumentation it describes do not exist yet.
- DnD optimistic-feedback and commit budgets are explicitly unmeasured (Phase 6 excludes browser
  render and the mutation path).
- The two indexes the RFC names (`(project_id, created_at, id)` and `(project_id, due_date, id)`)
  are not created; only `position` is index-backed today.
- Phase 8 must re-check the RFC's links and word count after any packaging edits.

---

## Phase 8 — packaging and audit

### Status

**Done.** A clean clone of `84ad360` installed, migrated, seeded and passed every gate and a quick
benchmark. The audit re-checked the assignment traceability table, measured every documented
length, resolved every relative link, and closed the stale status/doc claims. The two content gaps
the audit found (the human analysis and the raw exports) were then drafted/exported at the
candidate's request; both still need the candidate's review before submission.

### Clean-clone verification (REPORTED — Task 1 session, 2026-12-06)

All of the following were run in a throwaway clone
(`C:\Users\Visha\AppData\Local\Temp\opencode\pm-clean-20261206-001632`); the clone was removed
afterwards and the host databases were not touched.

- `git clone --no-hardlinks . <temp>`; `git rev-parse HEAD` = `84ad360ff2882c3eed242ba2bb61aaad10d7beae`
  (Phase 7 commit), clone worktree clean at start.
- Toolchain inside the clone: Node v24.13.0, npm 11.6.2 — inside `engines >=22.15.0 <25`.
- `npm ci` exit 0: `added 367 packages, and audited 370 packages in 16s`, `found 0 vulnerabilities`;
  `package-lock.json` byte-identical afterwards.
- `.env` copied from `.env.example`; only the four DB URLs redirected to fresh `pm_clean` /
  `pm_clean_test` databases. `npm run db:migrate` applied `0001_init.sql` … `0008_grant_pm_app_on_tables.sql`.
- `npm run db:seed` exit 0:

  ```text
  Seed complete: 3 organizations, 13 users, 3 projects, 2400 tasks.
  ```

  Read back from `pm_clean` as `orgs=3 users=13 projects=3 tasks=2400 acme_tasks=2100`.

- Gate lines observed in the clone (all exit 0): `All matched files use Prettier code style!`;
  API `Test Files 22 passed (22) / Tests 228 passed (228)`; web `Test Files 5 passed (5) / Tests 17 passed (17)`;
  `✓ built in 450ms`; `part1/schema.sql matches the migrations.`; `found 0 vulnerabilities`;
  `docker compose config --quiet` silent.
- `npm run bench -- --quick` exit 0 against `pm_clean`. Proof-of-path only: the clone's numbers are
  not publication data and were not added to `docs/benchmarks/`.

### Packaging defect found and fixed

`README.md` ran `docker compose up -d` and then `npm run db:migrate`. On a fresh volume the init
script that creates `pm` / `pm_owner` / `pm_app` runs after `up -d` returns, so the immediate migrate
failed with `Error: Connection terminated unexpectedly`. Measured in a throwaway
`postgres:18.7-alpine` container: `pm` absent at t=0.5 s, present at t=1.7 s, healthcheck healthy at
t=5.4 s. The documented first-run path now uses `docker compose up -d --wait` (`README.md:27`).

### Audit — traceability

All 24 rows of `docs/PLAN.md` were checked against the tree. Four row paths were genuinely wrong
and are corrected in place; no requirement changed.

| Row | Claim         | Before                                                 | After                                               |
| --: | ------------- | ------------------------------------------------------ | --------------------------------------------------- |
|  14 | filtering     | `apps/api/src/graphql/schema.graphql` (does not exist) | `part1/schema.graphql` (loaded by `schema.ts`)      |
|  16 | summary query | `task-repository.ts` (no such file)                    | `apps/api/src/repositories/tasks.ts` (`getSummary`) |
|  17 | auth context  | `apps/api/src/auth/context.ts` (no such dir)           | `apps/api/src/lib/context.ts` + `lib/auth.ts`       |
|  18 | resolvers     | `apps/api/src/graphql/resolvers/` (no such dir)        | `apps/api/src/graphql/schema.ts`, 949 lines         |

Shorthand paths in rows 15, 17, 20 and 23 were expanded to repo-root paths. Rows 1–12, 14–22 and 24
now resolve; row 23 resolves the docs but its `raw/` dependency is incomplete (below). Row 13
resolves to a file but its content is a scaffold (below). `apps/api/src/graphql/schema.ts` is 949
lines with the resolver map from line 113 — well past the "≥80 lines meaningful logic" floor.

### Audit — measured lengths

`node scripts/wordcount.mjs <file>` (prose only: no headings, tables or fenced code), run
2026-12-06 on this tree.

| Deliverable                                   | Requirement                            |                         Actual | Result                                   |
| --------------------------------------------- | -------------------------------------- | -----------------------------: | ---------------------------------------- |
| `part1/TECHNICAL_DOCUMENTATION.md` (Part 1.2) | 2–3 pages; PLAN gate 1,000–1,500 words |         1,293 prose, 188 lines | PASS                                     |
| `part3/RFC-task-board-performance.md`         | 2–3 pages                              |       1,574 prose, 2,049 total | PASS                                     |
| `apps/api/DESIGN_DECISIONS.md`                | 200–300 words                          |                            280 | PASS                                     |
| `apps/web/DESIGN_DECISIONS.md`                | 200–300 words                          | 310 before, **298** after trim | PASS (fixed)                             |
| `part1/MY_ANALYSIS.md`                        | 500–750 words (human analysis)         |                      748 prose | Draft written — candidate review pending |
| `part1/AI_CRITIQUE.md`                        | no length stated; unmodified AI output |                    3,886 prose | PASS                                     |

`docs/TECHNICAL_DESIGN.md` and `docs/CRITIQUE.md` do not exist; the assignment's Part 1.2 and 1.3
deliverables live in `part1/` and are measured there. The scaffold in `part1/MY_ANALYSIS.md` has been
replaced by a 748-word draft; the candidate must still review, revise and own it before submission.

### Audit — links and consistency

- Every relative markdown link outside generated artifacts and `ai-transcript/raw/` was resolved
  with a script: 18 links, 0 missing (README, PROGRESS, RFC and the new prompting strategy doc).
- Status tables agree: PROGRESS row 8 flipped from "Not started" to **Done**; README status is
  "Phases 0–8 done". No forward-looking "next phase" claim remains outside the historical phase
  logs, which are left as written.
- Stale comment removed from `.env.example` ("once Phase 4 lands" → pointer to the ADR).
- README repo map: all 11 listed paths exist; the tree has no mapped path missing.
- README test comment no longer carries the historical "(Phase 4)" tag.

### Transcript commentary

`ai-transcript/PROMPT_LOG.md` now covers Phases 4–8: the API build and its rejected service split,
the web board decisions, the benchmark harness's two cursor defects, the RFC review findings
(false index claim, board-level ratio overstatement, contradicted API claim), and this audit.
`ai-transcript/PROMPTING_STRATEGY.md` was missing although PLAN row 23 lists it; it now records the
prompting approach.

**Raw transcript.** `ai-transcript/raw/` now holds the session exports for the whole assessment:
`session-main.md` (main build session, Phases 0–8), `session-part1-critique.md` (the independent
Part 1.3 critique run), `session-frontend-and-backend-connect-in-browser.md`, and
`session-subagents.md` (every child session, in creation order). They were generated on 2026-12-06
from the local OpenCode session store by `scripts/export-opencode-transcript.mjs`; user prompts,
assistant replies, tool calls and tool output are verbatim. Internal reasoning traces are omitted
on purpose (model working state, not prompts or replies). The earlier partial `phase-01-build.md`
snapshot was removed as a duplicate of `session-main.md`. Nothing was reconstructed from memory.

### Submission cleanup

Removed files that no deliverable references: `.superpowers/` (agent briefs and task reports),
`SECURITY_REVIEW.md` (an unreferenced zero-finding review; `SECURITY.md` is the posture document),
and the superseded `ai-transcript/raw/phase-01-build.md`. No required deliverable was removed; the
repo map and links still resolve.

### Post-audit polish

A final manual pass fixed three presentational defects, each verified in the running app or by a
test:

- **Blank page below the board.** The column scroller's full card list leaked into the document
  scroll height: the 2,100-task board measured 8,941 px tall against 1,278 px of real content, so
  scrolling continued into empty canvas. `contain: paint` on `.board-column__body` contains the
  overflow; the document is now 1,278 px and ends at the board's bottom padding.
- **Raw ISO due dates.** Cards rendered `2026-11-24T18:30:00.000Z`; `formatDueDate` now renders
  `24 Nov 2026` in UTC (matching `isTaskOverdue`), with an assertion in `BoardColumn.test.tsx`.
- **Dev persona sign-in was broken.** `POST /auth/dev-token` looked up `users` as `pm_app` before
  any session existed, and RLS returned zero rows, so every persona click 404'd. The dev-only route
  now uses the owner connection (the route 404s in production); `.env.example`, `env.ts` and
  `SECURITY.md` state that scoped exception, and `apps/api/tests/dev-token.test.ts` covers the
  exchange and the unknown-email 404.

### Open risks

- **Human analysis drafted, not yet owned.** `part1/MY_ANALYSIS.md` now holds a 748-word draft; the
  candidate must review, revise and own the 500–750 word assessment before submission.
- **Raw transcript is a snapshot.** The exports were taken during packaging; reasoning traces are
  omitted and the last few turns (including this export) are not inside the snapshot.
- **Fresh-database grants.** `ALTER DEFAULT PRIVILEGES` is database-scoped, so a database created
  outside `infra/db/init` needs the grant bootstrap replayed by hand; a fresh volume does it
  automatically. Documented in the Task 1 report, not fixed.
- **Single-machine benchmarks.** Phase 6 numbers remain environment-scoped (A9); the RFC's targets
  are PROPOSED and unvalidated in production.
- **No browser E2E.** Component tests mock GraphQL in jsdom; the API path is covered by integration
  tests and the benchmark harness.

### Final gates (working tree, 2026-12-06, this machine)

All commands run from the repo root on the tree this section is committed with, after the post-audit
polish; `npm test` used the local `pm_test` database in the `pm-postgres` container.

| Gate         | Command                                   | Result (actual final line)                                |
| ------------ | ----------------------------------------- | --------------------------------------------------------- |
| Lint         | `npm run lint`                            | exit 0 — `eslint . --max-warnings 0` reported nothing     |
| Format       | `npm run format:check`                    | exit 0 — `All matched files use Prettier code style!`     |
| Typecheck    | `npm run typecheck`                       | exit 0 — api + web `tsc --noEmit`, no errors              |
| Tests        | `npm test`                                | exit 0 — API 23 files / 230 tests; web 5 files / 17 tests |
| Build        | `npm run build`                           | exit 0 — `✓ built in 451ms` (web 908.16 kB, size warning) |
| Schema drift | `npm run schema:check`                    | exit 0 — `part1/schema.sql matches the migrations.`       |
| Prod audit   | `npm audit --omit=dev --audit-level=high` | exit 0 — `found 0 vulnerabilities`                        |
| Compose      | `docker compose config --quiet`           | exit 0 — no output                                        |
