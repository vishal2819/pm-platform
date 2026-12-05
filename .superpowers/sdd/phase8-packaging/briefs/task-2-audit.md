# Task 2 — traceability, word counts, transcript notes, final audit

## Goal

Close the submission with evidence: every assignment deliverable mapped to a real file, every
documented length measured, docs consistent, transcript commentary current, all gates green.

## Steps

1. **Traceability.** Re-read `docs/PLAN.md`'s assignment→deliverable table (rows 1–24). For each
   row confirm the path/claim exists and is accurate in this repo. Record PASS or a concrete gap.
2. **Word/page counts.** Use `scripts/wordcount.mjs` (and line/page estimates) for:
   `docs/TECHNICAL_DESIGN.md` (2–3 pages), `docs/CRITIQUE.md` + the human analysis (500–750
   words for the critique/analysis deliverable — verify which file the assignment means),
   `apps/web/DESIGN_DECISIONS.md` (200–300 words), `part3/RFC-task-board-performance.md`
   (2–3 pages). Report actual numbers; fix only genuine overruns/underruns.
3. **Links and consistency.** Check README, PROGRESS, PLAN links resolve; status tables agree
   (Phases 0–8 done); no stale "next phase" text; repo map matches the tree.
4. **Transcript deliverables.** Update `ai-transcript/PROMPT_LOG.md` and
   `ai-transcript/PROMPTING_STRATEGY.md` for Phases 5–8: what was prompted, what was validated,
   what was rejected. Do **not** edit or generate `ai-transcript/raw/`; note plainly that raw
   session exports are supplied by the candidate and must be complete before submission.
5. **PROGRESS + README.** Add the Phase 8 section (clean-clone evidence from Task 1, audit
   table/results, final gate table) and flip the status row. Update README status/quickstart if
   needed.
6. **Final gates** on the working tree:
   `npm run lint && npm run format:check && npm run typecheck && npm test && npm run build &&
   npm run schema:check && npm audit --omit=dev --audit-level=high && docker compose config --quiet`.
7. Write `.superpowers/sdd/phase8-packaging/reports/task-2-audit.md` with the traceability
   result, counts, gaps found/fixed, gate lines, and remaining risks.

## Constraints

- No product changes; docs/transcript-commentary only.
- Never fabricate a number or transcript entry. Label MEASURED vs REPORTED vs PROPOSED.
- Do not touch `ai-transcript/raw/` or the pre-existing `.gitignore` edit.
- Do not commit.
