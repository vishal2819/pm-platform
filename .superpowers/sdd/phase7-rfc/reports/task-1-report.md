# Task 1 report — Part 3 RFC

## Status

DONE (docs only, no commit). Reviewer findings applied 2026-12-06.

## Files

| File | Change |
| --- | --- |
| `part3/RFC-task-board-performance.md` | **new** — the RFC (revised after review) |
| `docs/PROGRESS.md` | Phase 7 section + status table row flipped to Done |
| `README.md` | status line + "Part 3 — performance RFC" section linking the RFC |
| `.superpowers/sdd/phase7-rfc/progress.md` | ledger updated with review rulings |
| `.superpowers/sdd/phase7-rfc/reports/task-1-report.md` | this report |

Nothing under `apps/web/**`, `apps/api/**`, `docs/benchmarks/**`, `package-lock.json`,
`.gitignore` or `ai-transcript/raw/` was modified.

## Word count

`node scripts/wordcount.mjs part3/RFC-task-board-performance.md` → **1,574 prose words** (excludes
headings, tables and code). Whole-file token count **2,049**, i.e. ~475 words of tables and
headings. The assignment's binding limit is 2–3 pages; 1,300–1,800 prose is the internal target.

## Required-section checklist

| Requirement (brief) | Where | Notes |
| --- | --- | --- |
| Problem statement with data/metrics framing | §2 | REPORTED vs MEASURED vs PROPOSED separated; page ratios distinguished from board first paint |
| ≥2 options with trade-offs | §3 | A, B, C plus an A+B hybrid (paginate + virtualize + gzip/ETag) in prose |
| Decision matrix, explicit criteria | §3 | 7 weighted criteria; 2.50 / 4.25 / 3.60 |
| Recommended solution + implementation plan | §1, §4 | API contract, cursor rules, sort-mode→index table with the real index situation, cache key/merge + known defect, optimistic move + rollback, RLS/role matrix, 5-step adoption order |
| Performance targets | §5 | 9 PROPOSED budgets incl. filter-change, each with measurement method and MEASURED reference or "not measured" |
| Rollout without breaking users | §6 | settings-column flag, ship order, legacy dual path to build, largest-project cohort then 1→10→100%, guardrails vs pre-rollout baseline, telemetry, indexes + one settings column, comms |
| Risks / open questions | §7 | rank stability (drives B's 4), cursor invalidation, summary staleness, fan-out, pool plateau, single-machine limits, multi-tab |
| Appendix: method and scope | Appendix | loopback, 2,100-task project, nearest-rank, A9 |
| Number labelling | throughout | MEASURED names artifact/command; 6–8 s REPORTED; targets PROPOSED; hybrid ratio and 300-row figure ILLUSTRATIVE; "expensive path is common" ASSUMED |
| Repo evidence linked | throughout | schema.ts, repositories/tasks.ts, apollo.ts, board-cache.ts, ADR 0019, phase6-results.md |

## Reviewer findings — how each MAJOR was resolved

1. **due_date index row false.** Row now reads `none usable (partial index requires an assignee)`;
   prose states the exact partial predicate, quotes the measured plan (Seq Scan of 2,100 project
   rows + top-N Sort, 0.57 ms warm on this machine and 1.95 ms on a second run, one-off EXPLAIN
   2026-12-06), and names both indexes to add `CONCURRENTLY` at 10k tasks:
   `(project_id, created_at, id)` and `(project_id, due_date, id)` partial on
   `deleted_at IS NULL AND completed_at IS NULL`.
2. **Page-level ratios separated.** 19×/42×/21× are explicitly "one page versus one traversal"; the
   5-column first paint is ≈139 kB (5 × 27,738 B) and ≈65 statements (≈8×/≈4× less than the
   traversal); the 6 × 50 ≈ 300-row figure is labelled ILLUSTRATIVE.
3. **"No field removed or made stricter" removed.** §6 now says the paginated shape is the only path
   in this repo (`first` defaults to 50, clamps 1–100) and that a migrating team must *build* the
   dual path for clients that omit `first`/`after`, with the 1% deprecation rule.
4. **Rollback threshold.** Now "page p95 exceeds the §5 first-page budget (200 ms) for two
   consecutive hours against the pre-rollout production baseline from step 1"; statements guardrail
   is > 18 against a ≤ 15 target.
5. **Canary order.** Largest-project cohort (1–5 projects, internal/first customer) first, then
   1% → 10% → 100% of organizations, 24 h per step.
6. **Rollout mechanics.** Added ship order (settings column + flag → client `INVALID_INPUT`
   reset-to-page-1 → enable server-side), the one additive `organization_settings` column, and the
   statement that cursor v2 is already live while the web app has no reset handler — a client
   release item, not an assumption. "Indexes only" became "indexes plus one additive settings
   column".

## MINOR / NIT resolutions

- Payload target ≤ 35,000 B; statements target ≤ 15 with guardrail > 18; load-more ≤ 30 ms staging
  p95 with the 22.84 vs 24.77 reference kept.
- "Fixed-size index range" replaced: page 2 is flat because the 2,100-row project is small enough
  to scan and sort; only `position` is index-backed today; tied to the index prerequisite.
- Synthetic `optimistic:<id>` cursor duplicate edge documented in §4 with two mitigations.
- Matrix: B correctness 4, weighted 4.25; prose says the winner is unchanged and points at risk 1.
- Hybrid/transport paragraph added (gzip ~270 kB, ILLUSTRATIVE, weakens but does not erase the
  payload argument); no new matrix column.
- Filter-change p95 target added; explicit PM ask added in §1.
- `SET LOCAL` replaced with transaction-local `set_config('app.current_user_id', $1, true)` wording.
- Word count, "three triggers", ASSUMED label, one aggregate statement + `org_today`, 96-bit HMAC.

## Recommendation (one sentence)

Keep the implemented shape — server-side per-column keyset pagination, server filters, one
`taskSummary` aggregate and optimistic `moveTask` — behind a per-organization flag, and revisit the
materialised realtime read model only when concurrent editing, not payload size, is the complaint.

## Gates

See the final response for the actual last lines of `node scripts/wordcount.mjs`,
`npm run format:check`, `npm run lint`, and the full gate chain.

## Evidence used

- `docs/benchmarks/results/phase6-20261205-234710-827.json` — full run.
- `docs/benchmarks/results/phase6-20261205-234727-839.json` — quick run and sweep.
- One-off `EXPLAIN (ANALYZE, BUFFERS)` as `pm_app` on the local `pm` database (2026-12-06) for the
  project-scoped overdue sort; no benchmark artifact was written or edited.
- `docs/adr/0018`, `0019`; `apps/api/src/graphql/schema.ts`, `apps/api/src/repositories/tasks.ts`,
  `apps/web/src/hooks/useTaskBoard.ts`, `apps/web/src/lib/apollo.ts`, `apps/web/src/lib/board-cache.ts`.

## Concerns / open items

1. **Targets have no production data.** The staging probe and RUM instrumentation the RFC describes
   do not exist; only the Phase 6 localhost baselines do.
2. **DnD and filter-change budgets unmeasured.** Both rows say "not measured" rather than inventing
   a reference.
3. **`board.perColumnPagination` is proposed, not code.** No flag or settings column exists today.
4. **Index gap confirmed.** Only `position` is index-backed; the two project-scoped indexes the RFC
   requires are not created.
5. **Length.** 2,049 total words keeps it at ~3 rendered pages; further cuts would remove the
   decision matrix or the targets table.
6. **Working tree note.** `.gitignore` shows a pre-existing edit (`secrets.txt`), untouched here.
7. **Overdue plan timing differs from the review figure** (0.57 ms warm vs 1.95 ms); the RFC states
   both and the plan shape is identical, so no claim rests on the exact milliseconds.
