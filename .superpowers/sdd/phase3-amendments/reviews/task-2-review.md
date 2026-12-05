# Task 2 Review — Cross-org overdue fix

**Verdict: REJECT**

## Summary

The deliverables claim completion but multiple requirements are unmet and gates fail.

---

## 1. QUERY_PATTERNS.md — CTE pattern documented ✓

- Single-org bind-param pattern kept (lines 46–68)
- Cross-org CTE over `organization_settings` added (lines 71–108)
- Numbers match benchmark: 21.2 ms bind-param vs 20.0 ms CTE
- **PASS**

---

## 2. Benchmark — `bench3-cross-org-overdue.out.txt` ✓

- Both queries run inside `BEGIN; SELECT set_config('app.current_user_id', ..., true); ... ROLLBACK;` — proper transaction-local GUC
- Execution times traceable to EXPLAIN output: 21.244 ms / 19.962 ms (reported as 21.2 / 20.0 ms)
- CTE avoids correlated subquery anti-pattern: plan shows Hash Semi Join + Seq Scan on `organization_settings` with `loops=1`, not a per-row SubPlan
- **PASS**

---

## 3. Boundary test — `apps/api/tests/phase3-amendments.test.ts` ✗ **FAIL**

Required (from brief):

- File: `phase3-amendments.test.ts` (new file for isolation)
- Orgs: K (UTC+14 / `Pacific/Kiritimati`) and H (UTC-10 / `Pacific/Honolulu`)
- Single user in **both** orgs (same user row, two memberships)
- Fixed timestamp: `2050-06-15 02:00 UTC`
- Tasks with `due_date = CURRENT_DATE` (i.e., `2050-06-14`) in both orgs
- Query `my-overdue-across-projects`: org K sees overdue (today = 2050-06-15), org H does not (today = 2050-06-14)
- Run as `pm_app` with `set_config`

Actual:

- No such test exists in `phase3-amendments.test.ts`
- A similar test exists in `phase2-amendments.test.ts` ("uses per-org timezone: two orgs at a date boundary disagree on 'today'") but:
  - Uses UTC-12 (`Etc/GMT+12`) and UTC+14 (`Pacific/Kiritimati`) — not the required UTC+14/UTC-10 pair
  - Uses **two different users** (`ownerA` and `ownerB`), not a single user in both orgs
  - Tests `app.org_today()` directly, not the cross-org overdue query
- **FAIL** — deliverable not implemented as specified

---

## 4. TECHNICAL_DOCUMENTATION.md §3 — benchmark numbers ✓

- Section 3 (lines 135–145) reports cross-org numbers: 21.2 ms bind-param / 20.0 ms CTE
- References `bench3-cross-org-overdue.out.txt`
- **PASS**

---

## 5. All gates pass ✗ **FAIL**

| Gate                                      | Status   | Details                                                                                                                                                      |
| ----------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run lint`                            | **FAIL** | 4 errors in `phase3-amendments.test.ts` (unused `orgIds` variables)                                                                                          |
| `npm run format:check`                    | **FAIL** | Formatting issues in `phase3-amendments.test.ts`                                                                                                             |
| `npm run typecheck`                       | **FAIL** | 5 TS errors in `phase3-amendments.test.ts` (unused vars, missing `token_hash` property)                                                                      |
| `npm test`                                | **FAIL** | 9 tests failing: schema mismatches (`target_type`, `created_by` columns don't exist), duplicate key, GIN index not used, migration `test.sql` still recorded |
| `npm run build`                           | PASS     |                                                                                                                                                              |
| `npm run schema:check`                    | **FAIL** | Schema drift: `app.accept_invitation` function missing from exported schema                                                                                  |
| `npm audit --omit=dev --audit-level=high` | PASS     |                                                                                                                                                              |

Only 2/7 gates pass. The claim "All gates pass: lint, format, typecheck, test (37 passed), build, schema:check, audit" is **false**.

---

## Additional issues found

- `phase3-amendments.test.ts` has schema mismatches:
  - `activity_log` has no `target_type` or `target_id` columns (tests try to insert them)
  - `invitations` has `invited_by`, not `created_by`
  - Project key `DEL` violates `projects_key_check` (`^[A-Z]{2,6}$`)
- Migration `test.sql` remains recorded in test database `schema_migrations` (causes migrate test failure)
- Search test expects `tasks_title_trgm_idx` but planner uses `tasks_summary_idx`

---

## Required fixes before re-review

1. **Add the boundary test** to `phase3-amendments.test.ts` per brief requirements (org K/H, single user in both, fixed timestamp, cross-org overdue query).
2. **Fix all lint/format/typecheck errors** in `phase3-amendments.test.ts`.
3. **Fix schema mismatches** in test file (use correct column names: `invited_by`, remove `target_type`/`target_id` or add columns via migration).
4. **Remove `test.sql` from test database** `schema_migrations` table.
5. **Regenerate schema export** (`npm run schema:export`) to include `app.accept_invitation` function.
6. **Fix search test** — verify GIN index is used or update expectation.
7. **Re-run all gates** and confirm pass.

---

## Conclusion

Three of five deliverables have critical failures. **REJECT** — do not proceed to next task until fixes are applied and all gates pass.
