# Task 2 — Cross-org overdue fix (A: CTE per org, re-measure vs 9.5 ms baseline, boundary test)

**Context**: The critique showed `app.org_today(t.organization_id)` as a correlated subquery costs 508 ms at 250k rows (anti-pattern). The current repo pattern passes `:today` as a bind parameter for single-project queries (9.5 ms baseline in `bench2-overdue-param.out.txt`). For cross-org queries (my-overdue-across-projects, cross-org taskSummary), we must compute today once per org (CTE/join over organization_settings), not per row.

**Requirements**:

1. Rewrite the my-overdue-across-projects SQL pattern in `docs/QUERY_PATTERNS.md` and the doc (TECHNICAL_DOCUMENTATION.md section 3) to use a CTE:

   ```sql
   WITH org_today AS (
     SELECT os.organization_id,
            (now() AT TIME ZONE COALESCE(os.timezone, 'UTC'))::date AS today
     FROM organization_settings os
     WHERE os.organization_id = ANY (app.current_org_ids())
   )
   SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
   FROM tasks t
   JOIN org_today ot ON ot.organization_id = t.organization_id
   WHERE t.deleted_at IS NULL
     AND t.completed_at IS NULL
     AND t.assignee_id = app.current_user_id()
     AND t.due_date IS NOT NULL
     AND t.due_date < ot.today
   ORDER BY t.due_date, t.id
   LIMIT 100;
   ```

   Single-project queries keep the bind parameter `:today = app.org_today($orgId)`.

2. Re-measure on pm_bench (250k rows) as `pm_app` with the user who owns orgs `acme-bench` and another org. Save plans to `docs/benchmarks/explain/bench3-cross-org-overdue.sql/.out.txt`. Target: match or beat the 9.5 ms single-project baseline.

3. **Two-org/two-timezone boundary test**:
   - Create org K (timezone `Pacific/Kiritimati` = UTC+14) and org H (timezone `Pacific/Honolulu` = UTC-10).
   - Create a test user who is a member of both orgs (same email/user row, two memberships).
   - Insert tasks with `due_date = CURRENT_DATE` in both orgs (server `now()` in UTC).
   - Query my-overdue-across-projects for that user: org K should consider those tasks overdue (K's today = UTC date + 1), org H should NOT (H's today = UTC date - 1).
   - Run as a test in `apps/api/tests/phase3-amendments.test.ts` (new file or extend phase2-amendments.test.ts? → new file for isolation).
   - Run the test as `pm_app` with the test user's ID.

4. Update `docs/QUERY_PATTERNS.md` with the new cross-org pattern. Keep the single-project bind-param pattern documented too.

**Deliverables**:

- Migration 0004 (part of it): no schema change needed for the CTE pattern, but the test file and doc updates.
- `docs/benchmarks/explain/bench3-cross-org-overdue.sql/.out.txt` — re-measured plans.
- `apps/api/tests/phase3-amendments.test.ts` — boundary test.
- Updated `docs/QUERY_PATTERNS.md` and `part1/TECHNICAL_DOCUMENTATION.md` section 3.

**Global constraints**: Postgres 18.7-alpine, transaction with `set_config(..., true)`. All numbers MEASURED. Tests must pass on a reset-and-re-migrated dev DB.
