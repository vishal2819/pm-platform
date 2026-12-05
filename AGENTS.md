# AGENTS.md

Rules for any agent working in this repository. Distilled from the assessment brief so a
fresh session inherits them without re-reading the prompt.

## Read before touching code

1. `docs/PLAN.md` — phases, exit gates, traceability table.
2. `docs/PROGRESS.md` — what is done, decisions, open risks.
3. `docs/ASSUMPTIONS.md` — recorded assumptions (A1…). Disagreeing with one means updating it.
4. `docs/adr/` — do not silently reverse an accepted decision.

## Phase discipline

- Work one phase at a time. At the end of a phase: update `docs/PROGRESS.md`, run every gate,
  commit, print a 10-line summary, **stop**.
- Required items must be excellent before any stretch item. Stretch items live in
  `docs/FUTURE_WORK.md`.

## Stack (pinned; see docs/adr)

| Layer   | Choice                                                               |
| ------- | -------------------------------------------------------------------- |
| API     | GraphQL Yoga 6, schema-first SDL                                     |
| Data    | `pg` + hand-written SQL migrations, SQL confined to repositories     |
| Tenancy | Postgres RLS (membership-based) + service-layer authorization        |
| Web     | React 19 + Vite 8 + Apollo Client (Phase 5)                          |
| Tests   | Vitest: unit, integration against real Postgres, RTL component tests |

## Architecture

- Resolvers are thin: parse/validate input, call a service, map the result. No SQL, no
  business rules, no authorization logic in resolvers.
- Business logic and authorization live in `apps/api/src/services`.
- SQL lives only in `apps/api/src/repositories`.
- Cross-cutting concerns (env, logging, cursor codec, DataLoaders) live in `lib/`.

## Security invariants (non-negotiable)

- Deny by default. Every query and mutation authorizes server-side.
- Organization membership and role are derived from the verified token **plus** a DB
  membership lookup. The client never supplies them.
- RLS policy is membership-based on `app.current_user_id`; the app role is not the table
  owner and cannot bypass RLS. `SET LOCAL` only, inside the request transaction.
- Cross-tenant access returns `NOT_FOUND`, never `FORBIDDEN` (no existence leaks).
- Cursors are opaque, versioned and HMAC-signed. Page size max 100.
- All SQL parameterized. Sort columns come from an allowlist.
- Activity rows are written in the same transaction as the change they describe.
- Never `dangerouslySetInnerHTML`. No tokens in `localStorage`.
- Every tenant table carries `organization_id`, and composite FKs prevent cross-tenant
  child rows.

## Code standards

- TypeScript `strict`. No `any` without an adjacent `// why:` comment.
- Comments explain **why**. Public functions get a short doc comment.
- Config only via validated environment variables (Zod). No secrets in the repo.
- Conventional Commits, one logical unit per commit.

## Gates (all must pass before a phase is done)

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
npm run schema:check     # schema.sql drifted from migrations?
npm audit --omit=dev --audit-level=high
```

## Honesty rules

- Never invent a metric. Label numbers MEASURED (with the command), ASSUMED (with basis) or
  ILLUSTRATIVE.
- Never claim a test or command passed without having run it and seen the output.
- Never edit `ai-transcript/raw/` or fabricate transcript content. Only
  `ai-transcript/PROMPT_LOG.md` and `PROMPTING_STRATEGY.md` are authored here.
