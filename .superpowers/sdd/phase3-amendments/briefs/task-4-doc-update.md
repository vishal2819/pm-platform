# Task 4 — Update TECHNICAL_DOCUMENTATION.md section 3 (E)

**Context**: After Task 1 (benchmark measurements) and Task 2 (cross-org re-measure), update the "Indexing strategy and performance" section (section 3) of `part1/TECHNICAL_DOCUMENTATION.md` with the new per-aggregate numbers for both the 100k-task project and the ~600-task project, before/after the tasks_overdue_idx decision. Also update the cross-org overdue numbers (from Task 2) and the org_today CTE pattern.

**Requirements**:

1. Replace the existing section 3 text with the measured numbers:
   - Board column query: time on both projects (index-driven, should be ~few ms).
   - My-overdue (single-project bind param): 9.5 ms baseline vs new CTE cross-org measurement.
   - taskSummary per aggregate:
     - 100k project: status (index-only), priority (index-only), assignee (index-only), overdue (seq scan vs index if index added).
     - ~600 project: same aggregates — note whether index-only holds at small scale.
   - Plain task fetch: ~1 ms.
   - Cross-org overdue with org_today CTE: measured time vs 9.5 ms baseline.
   - Two-org boundary test result summary (passed, org K = overdue, org H = not overdue).
2. Word count must stay in 1,000–1,500 prose words. Re-run `node scripts/wordcount.mjs` after edit and update the footer note.
3. Do not touch other sections.

**Deliverables**:

- Updated `part1/TECHNICAL_DOCUMENTATION.md` with revised section 3.
- Updated word-count footer.

**Global constraints**: Prose word count (exclude code blocks, tables, Mermaid, headings) in 1,000–1,500. MEASURED numbers only; label ILLUSTRATIVE where the 250k scratch DB is used.
