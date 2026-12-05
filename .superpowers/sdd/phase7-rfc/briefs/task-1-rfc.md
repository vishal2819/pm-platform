# Task 1 — Part 3 RFC

## Goal

Write `part3/RFC-task-board-performance.md`: an internal RFC proposing how to make the task
board fast at 2,000+ tasks for 500+ organizations. 2–3 pages of markdown (target 1,300–1,800
words), written for the engineering team and a product manager.

Read first: `docs/ASSIGNMENT.md` Part 3 (lines ~90–107), `docs/PLAN.md` Phase 7 row,
`docs/benchmarks/phase6-results.md`, `docs/PROGRESS.md` Phase 4/5/6 sections,
`docs/adr/0017-web-architecture-and-charts.md`, `docs/adr/0018-keyset-pagination.md`,
`docs/adr/0019-cursor-format.md`, `docs/FUTURE_WORK.md`.

## Required content (assignment)

1. **Problem statement with data/metrics framing.** Use the brief's reported 6–8 s page load
   (label REPORTED) and our Phase 6 measurements (label MEASURED, cite artifact). Explain the
   mechanism: cost scales with tasks fetched, not with what the user sees; refetch on filter
   and status change amplifies it; 500+ orgs means the expensive path is the common path.
2. **At least two options with trade-offs and a decision matrix.** At minimum:
   - A. Keep one fetch, add client virtualization and memoisation (minimal API change).
   - B. Server-side per-column keyset pagination + server-side filters + one summary aggregate,
     optimistic moves (the implemented shape).
   - C. Materialised board read model / event-driven projection with realtime patches (future).
   Score against explicit criteria (first-load latency, per-page payload, DB work, correctness
   under concurrent edits, implementation cost, operational cost, ceiling at 10k tasks).
3. **Recommended solution with implementation plan.** Recommend B now and say when C becomes
   worth it. Describe the concrete API surface already implemented (`tasks(projectId, first,
   after, filter)`, `taskSummary(projectId, filter)`, `moveTask(expectedVersion, placement,
   siblingTaskId)`), cursor rules (opaque HMAC v2, mode-tagged, max page 100), indexes/sort
   modes, per-column DataLoader/caching, Apollo cache merge policy, optimistic move + rollback.
   Give a staged plan (already shipped in this repo; what a team adopting it would do step by
   step), not a fictional greenfield rewrite.
4. **Performance targets — what "good" looks like.** A table of PROPOSED budgets with how each
   is measured and the measured reference point. Suggested: first board page server p95;
   payload per 50-task page; summary p95/bytes; load-more p95; optimistic DnD feedback and
   commit p95; statements per page; initial board interactive. Every target labelled PROPOSED;
   every reference labelled MEASURED with artifact. Do not imply production SLOs from localhost.
5. **Rollout strategy without breaking existing users.** Feature flag by org/project; additive,
   backwards-compatible API (no schema break); dual path for old clients; canary 1% → 10% →
   100%; guardrails and rollback; observability; no destructive migration; communication.
6. **Risks / open questions** including rank stability under concurrent moves, cursor
   invalidation on filter change, summary staleness, per-column query fan-out, pool saturation
   (measured plateau ~169 req/s at c=10), multi-tab, and the limits of a single-machine benchmark.
7. **Appendix — measurement method and scope.** Short: real hardened app, loopback HTTP,
   2,100-task project, nearest-rank p50/p95, environment-scoped (A9), no browser/network.

## Style and honesty

- Direct internal-RFC voice: decision-first, short paragraphs, tables where they compress.
- State the recommendation up front, then evidence.
- Label every number: MEASURED (artifact filename), REPORTED (assignment brief), PROPOSED
  (target), ILLUSTRATIVE. Never present the 6–8 s as our measurement. Never invent adoption or
  traffic numbers; if the RFC needs a traffic assumption, label it ASSUMED with its basis.
- Link repo evidence with relative paths; reference ADRs.
- No marketing language, no filler sections. 2–3 pages is a hard upper bound.

## Docs to update

- `docs/PROGRESS.md`: add a Phase 7 section (status, deliverable, headline recommendation,
  targets, gates) and flip the status table row to **Done**.
- Root `README.md`: make the Part 3 link point at the RFC file if it is not already exact.
- Write `.superpowers/sdd/phase7-rfc/progress.md` (task done, word count, decisions) and
  `.superpowers/sdd/phase7-rfc/reports/task-1-report.md` (files, word count, evidence, concerns).

## Constraints

- Docs only. No product code, no dependency changes.
- Do not touch `apps/web/**`, `apps/api/**`, benchmark artifacts, or `ai-transcript/raw/`.
- No commit. Do not dispatch subagents.

## Gates

`npm run lint && npm run format:check && npm run typecheck && npm test && npm run build && npm run schema:check && npm audit --omit=dev --audit-level=high`

## Report

Return: status, word count, required-section checklist, the recommendation in one sentence,
gate results, concerns.
