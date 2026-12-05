# SDD ledger — phase 7 (RFC)

BASE commit: d5b1e49

## Rulings

- The approved spec is `docs/ASSIGNMENT.md` Part 3 + `docs/PLAN.md`; the user asked to finish
  the project, so no separate design conversation. The RFC itself is the design artifact.
- Measurements cited must come from Phase 6 artifacts; the brief's 6–8 s is REPORTED.
- RFC recommends the shape already implemented rather than a fictional rewrite; implementation
  plan describes how a team would adopt it, with this repo as the reference.

## Tasks

1. Write RFC, update PROGRESS/README, SDD ledger/report — **done**.
2. Review, fix, commit — review findings applied; commit pending.

## Task 1 outcome

- Deliverable: `part3/RFC-task-board-performance.md` — 1,574 words of prose by
  `scripts/wordcount.mjs` (2,049 including tables and headings; the assignment's 2–3 page limit is
  the binding constraint, 1,300–1,800 prose the internal target).
- Recommendation: keep the implemented shape (per-column keyset pagination + server filters +
  one `taskSummary` + optimistic `moveTask`), flagged per org; defer the materialised realtime
  read model until concurrent editing dominates. B 4.25, C 3.60, A 2.50.

## Review findings applied (2026-12-06)

- **due_date index row corrected:** `tasks_assignee_due_idx` is `(organization_id, assignee_id,
  due_date)` partial on `assignee_id IS NOT NULL AND completed_at IS NULL`, so it cannot serve a
  project-scoped overdue sort. The row now says "none usable". Added the measured plan (Seq Scan of
  2,100 rows + top-N Sort; 0.57 ms warm on this machine, 1.95 ms on a second run) and the two
  indexes a 10k project needs.
- **Page vs board ratios separated:** 19×/42×/21× now describe one page versus one traversal only;
  a five-column first paint is stated as ≈139 kB / ≈65 statements (≈8× / ≈4×), and the
  6 × 50 ≈ 300-row figure is labelled ILLUSTRATIVE.
- **Rollout rewritten:** the legacy dual path is something a migrating team must build (in this
  repo the paginated shape is the only path); ship order (settings column + flag → client
  `INVALID_INPUT` reset → enable); canary starts with the 1–5 largest projects; rollback compares
  against the 200 ms §5 budget and the pre-rollout baseline; statements guardrail is 18 vs a 15
  target.
- **Budgets aligned:** payload 35,000 B (27,738 measured), statements ≤ 15, load-more ≤ 30 ms
  staging, plus a filter-change p95 target.
- **Other fixes:** B scored 4 on concurrent-edit correctness (4.25 weighted) with prose pointing at
  risk 1; hybrid A+B/gzip paragraph added; synthetic `optimistic:` cursor duplicate edge documented
  with mitigation; `set_config(..., true)` instead of "SET LOCAL"; "three triggers"; ASSUMED label
  for "expensive path is the common path"; "one aggregate statement plus the `org_today` lookup";
  96-bit truncated HMAC; decision ask stated for the PM.
- Length cut from 2,253 to 2,049 words total to stay inside 2–3 rendered pages.

- Gates re-run on the docs-only tree; see `reports/task-1-report.md` for actual final lines.
- No product code, benchmark artifact, `package-lock.json`, `.gitignore` or `ai-transcript/raw/`
  file was touched. No commit.
