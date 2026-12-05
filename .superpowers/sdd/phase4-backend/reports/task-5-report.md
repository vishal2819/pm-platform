# Task 5 — Resolvers (Thin GraphQL Layer) — Report

**Status: DONE (gates green).** Changes left uncommitted in the working tree as instructed.

## What the previous attempt left

A ~1,150-line resolver map in `apps/api/src/graphql/schema.ts` that was type-correct and passed
the gates, plus a weakened `schema.test.ts` ("any error means wired") and one extra DB test in
`tests/phase3-amendments.test.ts`. Nothing was fundamentally wrong, so the work was finished
rather than restarted.

## Gaps found and fixed

1. **DataLoaders were not actually batching (real N+1).** Every nested resolver called
   `createRequestLoaders(...)` itself, so each field got a fresh set of loaders; sibling
   `Task.assignee` / `Task.labels` lookups could never batch. Replaced with one per-request
   cache: a module-level `WeakMap<YogaContext, RequestLoaders>` + `loadersFor(ctx)`. Yoga creates
   one context object per request, so all resolvers share instances and they are GC'd with the
   request. The `_loaders` object-stuffing workaround (12 sites) is gone.
2. **Dead code removed:** unused `mapTaskScalars` mapper and four `void x;` statements that only
   silenced imports (`internalError`, `logger`, `unauthenticated`, `mapTaskScalars`).
3. **`Organization.labels` cap made real:** SDL promises ≤100 labels. Creation is capped at 100,
   and the resolver now also slices to 100, so a direct-SQL outlier cannot break the contract.
4. **`schema.test.ts` rewritten to assert real behaviour** (7 tests): full Query/Mutation field
   surface via introspection (and no `health`), `me` resolved through resolver → service →
   repository with a stub pg client, `NOT_FOUND` and `INVALID_INPUT` error codes from service
   validation, unknown-field rejection, depth-limit rejection and alias-amplification rejection.

## Audit against the frozen SDL

- **Query (7/7 wired):** `me`, `organizations`, `organization`, `project`, `task`, `tasks`,
  `taskSummary`.
- **Mutation (23/23 wired):** organization/invitation/membership/settings, project/status,
  label, task and comment mutations.
- **Object types:** `Task` (project/status/assignee/labels via loaders; comments/activity keyset
  via service), `Project` (organization + statuses), `Organization` (viewerRole, settings,
  labels, members, projects), `Membership` (user, organization), `Comment` (author, task),
  `ActivityEntry` (actor, task), `Invitation` (invitedBy), `TaskSummary` (byStatus/byPriority/
  byAssignee), all five connection types (`totalCount` lazily resolved only when selected).
- **Thin resolvers:** resolvers only parse args, build context-bound service instances, map
  snake_case rows to camelCase SDL types, and map cursors/connection shape. No SQL, no role
  checks, no business rules; all of those remain in `services/` and `repositories/`.
- **Cross-tenant behaviour:** all reads/actions route through `requireOrgMembership` /
  `authorizeOrgAction` (Task 3), which return `NOT_FOUND` for non-members. Resolvers never map
  that to `FORBIDDEN`.
- **Cursors / page size:** list services decode HMAC cursors and clamp `first` to 1–100; resolvers
  pass `first`/`after` through unchanged and never construct cursors.
- **`totalCount` laziness:** `TaskConnection` uses `countArgs` emitted by `listTasks`;
  `MembershipConnection`/`ProjectConnection` count only inside their `totalCount` field
  resolver; comment/activity connections use a lazy `_totalCountLoader` closure.

## Depth/cost limits and filter validation (brief §2–4)

- **Applied, not merely imported:** `server.ts` parses `initialCtx.params.query` and calls
  `validateQueryLimits(doc)` before auth, rate limiting or any DB work. The same function is
  re-exported from `graphql/schema.ts`. Tests now prove it rejects depth > 8 and 30 aliased
  expensive fields.
- **Filter validation:** enforced inside `TaskService.normalizeTaskFilter` (UUID enum/list
  validation, 2–100-char trimmed search, `unassignedOnly` + `assigneeIds` conflict, date
  format); the repository escapes `%`, `_`, `\` for `ILIKE ... ESCAPE`. Resolvers pass the
  filter through; no client-supplied SQL or sort input exists.

## Files changed (this task, uncommitted)

- `apps/api/src/graphql/schema.ts` — per-request loader cache, dead-code removal, label cap.
- `apps/api/src/graphql/schema.test.ts` — rewritten meaningful coverage (7 tests).
- `apps/api/tests/phase3-amendments.test.ts` — one test carried over from the cancelled attempt
  (accept-invitation for an email with no user); it passes and is unrelated to web work.

Web working-tree changes were **not** touched or committed.

## Gates (run at final code state)

```
=== lint: exit 0 ===
=== format:check: exit 0 ===   All matched files use Prettier code style!
=== typecheck: exit 0 ===      @pm/api and @pm/web tsc --noEmit clean
=== test: exit 0 ===           api: 11 files / 72 tests passed; web: 5 files / 17 tests passed
=== build: exit 0 ===          tsc build + vite build succeeded
=== schema:check: exit 0 ===   part1/schema.sql matches the migrations.
=== audit: exit 0 ===          found 0 vulnerabilities
```

Targeted: `src/graphql/schema.test.ts` — 7/7 passed; `eslint` on both changed API files — 0 warnings.

## Concerns / handoff notes

- **Production error masking is Task 6.** Locally these tests run with `maskedErrors: false`
  because Vitest loads a second `graphql` realm (root 17.1.0 vs apps/api 16.15.0), which makes
  Yoga's `instanceof GraphQLError` check fail and mask resolver errors to
  `INTERNAL_SERVER_ERROR`. In the real single-realm server the `appError` values have no
  `originalError`, so Yoga's `isOriginalGraphQLError` passes them through untouched; Task 6's
  custom `onError`/mask mapping should still be verified against the built app.
- **Brief file split not followed literally.** The brief lists `lib/filters.ts`, `lib/cost.ts`,
  `lib/depth.ts`, `resolvers/{index,query,mutation,nested}.ts`. The repo already consolidated
  depth/cost into `lib/graphql-security.ts` and filter validation into the task service, and
  schema-first resolvers live in one `graphql/schema.ts`. Recreating four empty modules would be
  pure scaffolding, so this was kept as-is. Task 6's brief references `lib/depth.ts`/`lib/cost.ts`
  by name; it should integrate the existing `validateQueryLimits` instead of duplicating them.
- **`me`/viewer role source:** `viewerRole` is resolved per organization via the
  `viewerRoleByOrgId` loader (batched across the org list) rather than being attached by
  `organizations`; same result, fewer lookups.
- **Not committed** (per instructions). `docs/PROGRESS.md` was not updated because Task 5 is
  reported back to the orchestrator for phase bookkeeping.
