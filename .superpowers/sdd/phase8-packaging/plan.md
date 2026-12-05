# Phase 8 plan — packaging + audit

Exit gate (docs/PLAN.md): clean-clone quickstart verified, traceability re-checked, word counts,
final gates green.

## Tasks

1. **Clean-clone verification.** Clone HEAD into a temp directory, install from the lockfile
   (`npm ci`), point the clone at fresh `pm_clean` / `pm_clean_test` databases, run migrate,
   seed, the full gates and a quick benchmark. Fix any packaging/README/`.env.example` defect
   found; do not fix unrelated product features.
2. **Final audit and docs.** Re-check the assignment→deliverable traceability table, all
   documented word/page counts, links, phase status; update `PROMPT_LOG.md` and
   `PROMPTING_STRATEGY.md` for phases 5–8 (raw transcripts are candidate-supplied and are never
   edited or generated); final full gate run; commit.

## Constraints

- No new features. Fixes only for things a fresh clone cannot run.
- Do not fabricate transcript content; do not touch `ai-transcript/raw/`.
- Do not touch `.gitignore`'s pre-existing unrelated edit.
- One commit per task; final phase summary after all gates.
