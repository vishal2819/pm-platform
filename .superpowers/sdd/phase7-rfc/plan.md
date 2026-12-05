# Phase 7 plan — Part 3 RFC

Exit gate (docs/PLAN.md): options, decision matrix, rollout, targets tied to Phase 6 numbers.

## Context

- Deliverable: `part3/RFC-task-board-performance.md`, 2–3 pages, audience = engineering + PM.
- Assignment scenario: 500+ orgs, board unusably slow at 2,000+ tasks, current implementation
  fetches everything in one query and refetches on every filter/status change; reported 6–8 s
  page loads. That 6–8 s is **REPORTED** in the brief, not measured here.
- The repo already implements the recommended shape (Phase 4 API, Phase 5 web), and Phase 6
  measured it on the 2,100-task project.
- Phase 6 data (MEASURED, `docs/benchmarks/results/phase6-20261205-234710-827.json`):
  board page p50 18.84 / p95 24.77 ms, 27,738 B, 13 statements (9 SELECTs);
  full 2,100-task load 21 requests, 362.72 ms, 1,164,119 B, 273 statements.
- Honesty rules: every number labelled MEASURED (artifact), REPORTED (brief), PROPOSED
  (target), or ILLUSTRATIVE. No invented production numbers.

## RFC required sections

1. Problem statement with data/metrics framing.
2. Options (≥2) with trade-offs + decision matrix.
3. Recommended solution + implementation plan.
4. Performance targets ("good").
5. Rollout strategy without breaking existing users.
6. Risks / open questions.
7. Appendix: how the numbers were measured, scope limits.

## Tasks

1. Write the RFC and update PROGRESS/README + SDD ledger/report.
2. Independent review (content accuracy, number traceability, length, missing requirements),
   apply findings, commit Phase 7.

## Constraints

- No product code changes in Phase 7.
- Do not touch Phase 5/6 artifacts except links.
- Do not invent metrics; do not edit `ai-transcript/raw/`.
- All repo gates still pass (docs-only change). Do not commit until review passes.
