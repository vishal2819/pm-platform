# SDD ledger — plan: Phase 4 Backend Implementation

BASE commit: b6bfc90

## Completed

- Task 1: complete (commit d164bdf) — Auth context & JWT verification
- Task 2: complete (commit 8bc4ac7) — Repositories (SQL-only layer)
- Task 3: complete (commit 7e15a6e) — Business logic layer (tasks, projects, orgs, memberships, labels, invitations, comments, activity, DataLoaders)
- Task 4: complete (in 7e15a6e) — DataLoaders per request
- Task 5: complete (commit c4ad4f6) — Thin resolvers (7 queries + 23 mutations, per-request loader cache, connection/totalCount)
- Task 6: complete (commit 9ef52de) — Hardening (introspection, masking, rate limits, body limit, CORS, headers, pino, pool timeouts)
- Task 7: complete (commit feabc67) — ADR 0008 matrix enforced; 75-cell/ownership/integration tests
- Task 8: complete (commit d7fcf62) — 52 new integration tests (cross-tenant, N+1, cursor, pagination, conflict, filters, auth edges); fixed rank_initial_positions SQL
- Task 9: complete (commit 7027a80) — ADRs 0018–0020, DESIGN_DECISIONS, FUTURE_WORK/PROGRESS; cursor secret validated in env

## Tasks

1. **Auth context & JWT verification** — jose-based JWT verification, dev token script, per-request transaction with `set_config('app.current_user_id', $1, true)`, pool/timeouts config
2. **Repositories** — SQL-only layer for tasks, projects, organizations, memberships, labels, comments, activity, search; parameterized queries matching QUERY_PATTERNS.md
3. **Services** — Business logic layer: task CRUD, taskSummary, moveTask (with expectedVersion, rank retry/rebalance), removeMember (unassign path), org/project/label/member management, invitations
4. **DataLoaders** — Batch loading for N+1 prevention: assignee, status, project, labels, comments, activity, members
5. **Resolvers (thin)** — GraphQL resolvers wiring services, auth context, cursor encoding/decoding (HMAC-signed opaque), filter validation, totalCount lazy
6. **Hardening** — Depth limit, operation-cost limit, introspection off in prod, masked errors with extensions.code, rate limiting, body size limit, CORS allowlist, pino with redaction
7. **Role matrix policy module** — Single module implementing ADR 0008 matrix with test for every role x operation cell
8. **Tests** — Cross-tenant negatives, N+1 query-count test, cursor tamper, pagination across ranks, conflict path, aliased-abuse rejection
9. **ADRs & DESIGN_DECISIONS.md** — Keyset vs offset, cursor format, aggregation approach (live SQL vs materialized), 200-300 words

## Global Constraints (from AGENTS.md & schema.graphql)

- Schema frozen except security fixes (already applied in Phase 3)
- Resolvers thin: parse/validate → call service → map result. No SQL, no business rules, no auth in resolvers
- Business logic + auth in services/
- SQL only in repositories/
- Cross-cutting (env, logging, cursor codec, DataLoaders) in lib/
- Deny by default. Every query/mutation authorizes server-side
- Org membership + role from verified token + DB lookup. Client never supplies them
- RLS policy is membership-based on `app.current_user_id`; app role not table owner, cannot bypass RLS
- `SET LOCAL` only, inside request transaction
- Cross-tenant access returns NOT_FOUND, never FORBIDDEN
- Cursors opaque, versioned, HMAC-signed. Page size max 100
- All SQL parameterized. Sort columns from allowlist
- Activity rows written in same transaction as change
- Never `dangerouslySetInnerHTML`. No tokens in localStorage
- Every tenant table carries `organization_id`, composite FKs prevent cross-tenant child rows
- TypeScript strict. No `any` without `// why:` comment
- Comments explain why. Public functions get short doc comment
- Config only via validated env vars (Zod). No secrets in repo
- Conventional Commits, one logical unit per commit
- Gates: lint, format:check, typecheck, test, build, schema:check, npm audit --omit=dev --audit-level=high, docker compose config
