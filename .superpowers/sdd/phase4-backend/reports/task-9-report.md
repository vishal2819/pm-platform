# Task 9 — ADRs & design decisions (Phase 4 Backend)

Date: 2026-12-05
Scope: documentation only; application code and tests untouched; no commits.

## Files

| File                                    | Status | Size                                           |
| --------------------------------------- | ------ | ---------------------------------------------- |
| `docs/adr/0018-keyset-pagination.md`    | new    | 669 prose words (`scripts/wordcount.mjs`)      |
| `docs/adr/0019-cursor-format.md`        | new    | 725 prose words                                |
| `docs/adr/0020-aggregation-approach.md` | new    | 799 prose words                                |
| `apps/api/DESIGN_DECISIONS.md`          | new    | **280 prose words** (`scripts/wordcount.mjs`)  |
| `docs/FUTURE_WORK.md`                   | edited | 4 Phase 4 items closed; 4 follow-ups added     |
| `docs/PROGRESS.md`                      | edited | Phase 4 → Done; Task 7–9 + final gates         |
| `part1/schema.graphql`                  | edited | 3 comment lines only; no SDL semantics changed |

ADR numbers were renumbered from the brief's 0017–0019 because
`docs/adr/0017-web-architecture-and-charts.md` already exists. Cross-references in the ADRs and
`DESIGN_DECISIONS.md` use 0018/0019/0020.

## Content notes

- **ADR 0018 — keyset pagination.** Offset/limit vs keyset vs Relay vs page numbers, weighted
  comparison, keyset + `(sortKey, id)` tuple, forward-only connections, actual sort modes
  (`created_at`, `due_date`, `position`; memberships use `user_id` as the tiebreaker), and the
  no-arbitrary-page-jump trade-off.
- **ADR 0019 — cursor format and integrity.** Documents the code in
  `apps/api/src/lib/cursor.ts`: one base64url JSON envelope
  `{v,k,p,i,s}`, `v = "1"`, HMAC-SHA256 over `v|k|p|i`, signature truncated to 16 base64url
  characters, timing-safe compare, strict `INVALID_INPUT` at the service boundary. Secret is
  `CURSOR_HMAC_SECRET` with `JWT_SECRET` fallback, minimum 16 characters. Says explicitly that
  there is **no TTL, no user/org binding and no encryption** — these are deliberate
  non-features, not omissions.
- **ADR 0020 — live SQL aggregation.** One filtered CTE per `taskSummary`; `projectId` required
  per ADR 0016; overdue uses `app.org_today`. Only measured numbers already in
  `docs/QUERY_PATTERNS.md` / `docs/PROGRESS.md` are cited: **23–47 ms per aggregate** on
  pm_bench's 100k-task project and **0.3–1.8 ms** on the seeded 2,400-task dataset. The
  trigger/no-counter trade-off and the ~100 ms revisit trigger are stated as a decision
  threshold, not a measurement.
- **DESIGN_DECISIONS.md** covers schema-first thin resolvers, membership-based RLS, keyset +
  HMAC cursors, live aggregation, per-request transaction + GUC, DataLoaders, the single policy
  module, `jose` JWT + dev token, and hardening at depth 8 / cost 500 / alias 20 / IP 100/min /
  user 500/min / org-create 5/hour / 100 KB body / masked errors / pino redaction.
- **FUTURE_WORK.md:** rank retry (`8bc4ac7`), alias+cost limit (`c4ad4f6`, `9ef52de`,
  `d7fcf62`), org cap (`7e15a6e`) and pool timeouts (`d164bdf`, `9ef52de`) marked done. Added:
  inert `membersCanInvite`, per-process in-memory rate limits, dual `graphql` realms (app
  16.15.0 vs Yoga's 17.1.0), and `listComments`/`listActivity` relying on RLS only. Item 1
  (FK/removeMember) was stale and was corrected: the service unassigns and audits in the same
  transaction; the FK intentionally stays `NO ACTION`.
- **PROGRESS.md:** status row now **Done (Tasks 1–9)**; Task 7 section formalised; Task 8 and
  Task 9 added; final gates table added. The Phase 5 section was left untouched as instructed
  (it still says Phase 4 is in progress — pre-existing text, not edited here).

## Gates (re-run after the final edits; MEASURED, this machine)

| Gate         | Command                                   | Result                                                                  |
| ------------ | ----------------------------------------- | ----------------------------------------------------------------------- |
| Lint         | `npm run lint`                            | pass, 0 errors / 0 warnings                                             |
| Format       | `npm run format:check`                    | pass, all files Prettier-clean                                          |
| Typecheck    | `npm run typecheck`                       | pass (api + web)                                                        |
| Tests        | `npm test`                                | **229 passed** (API 212 / 21 files + web 17 / 5 files)                  |
| Build        | `npm run build`                           | pass (api `tsc`; web Vite 907.94 kB / 268.15 kB gzip, existing warning) |
| Schema drift | `npm run schema:check`                    | `part1/schema.sql matches the migrations.`                              |
| Prod audit   | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                                       |
| Compose      | `docker compose config --quiet`           | valid                                                                   |

## Brief deviations (actual code wins over the brief)

1. **Cursor envelope.** The brief specifies `base64url(payload).base64url(signature)`, payload
   `{v,pos,id}`, `CURSOR_SECRET` min 32, and tampered → `NOT_FOUND`. The shipped code uses a
   single base64url JSON envelope with an embedded truncated signature
   (`{v,k,p,i,s}`), `CURSOR_HMAC_SECRET` (fallback `JWT_SECRET`, min 16), and tampered →
   `INVALID_INPUT`. The ADR documents the shipped behaviour; it does not invent a TTL or a
   two-part envelope that does not exist. A cursor is client input, not a resource, so
   `INVALID_INPUT` is the honest error code.
2. **Aggregation shape.** The brief describes "5 index-only scans". The production repository
   folds the aggregates into one statement over a single filtered CTE, and the overdue count is
   planner-sensitive (Seq Scan at 100k in `QUERY_PATTERNS.md`). Both facts are stated.
3. **Schema header link.** Added comment lines only (ADR references) to satisfy the brief's
   "linked from schema.graphql header" without changing the frozen SDL.

## Concerns / residual items

- `apps/api/src/lib/cursor.ts` reads `CURSOR_HMAC_SECRET` directly from `process.env`, not via
  the Zod env schema, and accepts 16 characters while `JWT_SECRET` requires 32. The ADR
  recommends a dedicated 32+ character secret; moving the variable into `config/env.ts` would
  be a code change outside this documentation task.
- The 96-bit truncated signature is deliberate and documented; if a reviewer expects the full
  HMAC digest, this is a visible design choice, not an implementation accident.
- `docs/PROGRESS.md`'s Phase 5 section still says Phase 4 is in progress because the task
  explicitly said to leave it untouched. It is now stale.
- Pre-existing working-tree changes (web app, package files, task 7/8 reports) were not touched.
