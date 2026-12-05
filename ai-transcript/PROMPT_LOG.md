# Prompt log

Running record of prompt intent, what was validated, and what was rejected. Raw session
exports are supplied by the candidate in `ai-transcript/raw/` and are not edited here.

---

## Phase 0 — foundation and plan

**[Me] Challenged the plan before execution.** The agent's first plan used a
single-org GUC for RLS (assumption A3). I recognised that Task 2.1 and the
"overdue tasks across projects" query need cross-org reads, so I required
membership-based policies, plus an explicit migration-tool ADR and pinned
image tags. Result: ADR 0004 rewritten, ADR 0006 added.

**[Me, with a second model] Reviewed the Phase 0 output.** Used a separate
Claude chat to review ADRs 0001–0006. Findings I accepted:

1. `memberships_self` hides teammates, which breaks assignee names and
   per-assignee counts → SECURITY DEFINER org-id helper.
2. `SET LOCAL … = $1` is invalid (SET takes no bind params) → `set_config(..., true)`.
3. ADR 0006 made an unverified claim about other runners' locking → verify in docs.
4. "The brief requires…" cited requirements that came from my own prompt, not
   the assignment → reworded as self-imposed project standards.
5. PDF-to-text conversion damaged ASSIGNMENT.md (IC5, "Task 2.1", truncated
   deliverable bullets) → fixed by hand.
   **Outcome:** all five applied. ADR 0004 now uses `app.current_org_ids()`;
   identity is set with `set_config(..., true)`; ADR 0006 was checked against
   node-pg-migrate's documented advisory lock; A1/ADR 0002 say "project
   standards (self-imposed)". The damaged ASSIGNMENT.md was left untouched
   beyond the earlier repair: `ai-transcript/raw/` is never edited.

**[Agent] Self-caught during build:** jsdom@31 engine mismatch, graphql@17
duplicate-module failure under Vitest, missing @vitejs/plugin-react (the three
items above) — found by running install, tests and typecheck, not by review.
**Prompt intent.** Scaffold a two-package monorepo for a graded take-home: strict TypeScript,
ESLint + security plugin, Prettier, Vitest, CI with a Postgres service, pinned Docker/Postgres
tags, six ADRs, and a requirements→deliverable traceability table. Constraints given: phase
gating, honesty labels for metrics, RLS with a non-owner runtime role, no secrets in the repo.

**What the AI produced and how it was validated.** The draft plan, file manifest and ADRs were
reviewed against the brief before anything was written. Three concrete corrections came out of
validation rather than accepting the first answer:

1. **`jsdom@31` rejected.** The proposed latest version requires Node `^24.15.0`; the pinned
   toolchain is 24.13.0 (verified locally with `node -v` and the registry's `engines` field).
   Pinned `jsdom@29.1.1`, whose engine range accepts 24.x. Recorded here because an
   EBADENGINE warning is easy to ignore and then fail in CI.
2. **`graphql@17` rejected.** A first smoke test importing `graphql()` directly failed with
   graphql-js's duplicate-module guard: 17.x publishes parallel dev/prod builds that Vitest
   loads as two instances. Two candidate fixes were considered — resolver aliasing, or pinning
   the previous major. Pinned `graphql@16.15.0` (Yoga and Apollo both accept `^16 || ^17`) and
   changed the test to execute through `yoga.fetch`, which also exercises the real request
   path. Rejected the alias workaround: it hides a real module-graph problem.
3. **`@vitejs/plugin-react` was missing** from the web workspace (only the peer was implied by
   Vitest's Vite peer). Caught by `npm run typecheck`, added explicitly.

**Rejected on judgement, not on error.**

- Turborepo/Nx — two packages, no build cache need; more surface for a reviewer to learn.
- Prisma — weakest story for request-scoped `SET LOCAL` + RLS (ADR 0002).
- Testcontainers — slower and flakier on Windows; compose Postgres is already a requirement.
- Type-aware ESLint — two tsconfigs plus config files made the project-service setup costlier
  than the rules it adds for a four-hour build; `tsc --noEmit` strict stays the gate.
- TypeScript 7 — `typescript-eslint@8.74` declares `typescript >=4.8.4 <6.1.0`; using 7 would
  silently drop the lint plugin's type information. Pinned 5.9.3 and noted it.

**What was checked against docs rather than memory.** GraphQL Yoga's `createSchema` /
`createYoga` / CORS / introspection options, Vite's `server.proxy` and React 19 `createRoot`
usage, Vitest 5 `defineConfig` / `environment` / `setupFiles`, plus registry versions and peer
ranges for every pinned dependency. Results are in `docs/PROGRESS.md` under "verified".

## Phase 1 review — amendment round

**[Me]** Sent nine amendments before Phase 2: cross-project task query; complete status
management; label CRUD and filtering; `viewerRole`; explicit move placement plus optimistic
concurrency; the inviteMember enumeration hole; unbounded member/project lists and lazy
`totalCount`; the last-owner invariant and bounded search; and documented filter/error
semantics. The instruction was to edit the migration and SDL together, reset the local
database, re-export `schema.sql`, adjust tests and record this log.

**[Agent]** Applied all nine in the Phase 1 migration rather than layering a follow-up
migration, because Phase 1 has not shipped and the schema is still the design. Receipts:

- `tasks(projectId: ID, ...)`; overdue test spans two organizations via RLS.
- `updateStatus` / `reorderStatus` / `deleteStatus` with reassignment and last-status rules.
- Label CRUD; `Organization.labels`; `TaskFilter.labelIds`. `viewerRole` on Organization.
- `tasks.version` trigger + `MoveTaskInput.expectedVersion`; a stale update returns 0 rows.
- `invitations` table/type keyed by email; the invite path never reads `users`. ADR 0008 updated.
- Organization members/projects are connections; `totalCount` nullable and lazy; the header
  documents multiplying nested `first` budgets.
- Last-owner trigger with a test; `pg_trgm` index; search 2–100 chars with escaping.
- SDL header now states date-bound, null/empty-filter, overdue and error-code contracts.
- Reset `docker compose down -v`, re-migrated, re-seeded 2,400 tasks, re-exported the
  1,144-line `part1/schema.sql`; 21 API tests and 1 web test pass.
