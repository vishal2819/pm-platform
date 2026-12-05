-- bench2-explains.sql — Phase 2 amendments EXPLAIN evidence.
--
-- Database: pm_bench (249,949 tasks, 27 orgs, 152 projects, skewed)
-- Identity:  owner@acme-bench.test  (uuid 01a245f1-e318-7f26-8f87-98d0906f3e26)
-- Mega-project (acme-bench): 01a245f1-e31e-7ed6-aa14-8fb3629b1f64
-- Started status in mega-project: 01a245f1-e327-7f09-bd29-6cb6a0ca21ae
-- Cursor: pos='0000001c', id='01a245f1-e376-7558-a39c-3f2017ddcb08' (row 101 of that column)
--
-- All queries run AFTER VACUUM ANALYZE (run by build-bench.ts).
-- Run as pm_app inside a request-shaped transaction.

BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);

-- -------------------------------------------------------------------------
-- 1. Board page 1 (mega-project, started column)
-- -------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'
  AND t.status_id  = '01a245f1-e327-7f09-bd29-6cb6a0ca21ae'
  AND t.organization_id IN (SELECT app.current_org_ids())
  AND t.deleted_at IS NULL
ORDER BY t.position, t.id
LIMIT 101;

-- -------------------------------------------------------------------------
-- 2. Board page N (keyset cursor at row 101)
-- -------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'
  AND t.status_id  = '01a245f1-e327-7f09-bd29-6cb6a0ca21ae'
  AND t.organization_id IN (SELECT app.current_org_ids())
  AND t.deleted_at IS NULL
  AND (t.position, t.id) > ('0000001c', '01a245f1-e376-7558-a39c-3f2017ddcb08')
ORDER BY t.position, t.id
LIMIT 101;

-- -------------------------------------------------------------------------
-- 3. My overdue tasks (updated overdue query: completed_at IS NULL, per-org today)
-- -------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
WHERE t.deleted_at IS NULL
  AND t.completed_at IS NULL
  AND t.assignee_id = app.current_user_id()
  AND t.due_date IS NOT NULL
  AND t.due_date < (now() AT TIME ZONE
      COALESCE(
        (SELECT s.timezone FROM organization_settings s
         WHERE s.organization_id = t.organization_id),
        'UTC'))::date
ORDER BY t.due_date, t.id
LIMIT 100;

-- -------------------------------------------------------------------------
-- 4. taskSummary — mega-project (expect seq scan at this scale)
-- -------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT status_id, count(*) FROM tasks
WHERE project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'
  AND organization_id IN (SELECT app.current_org_ids())
  AND deleted_at IS NULL
GROUP BY status_id;

EXPLAIN (ANALYZE, BUFFERS)
SELECT priority, count(*) FROM tasks
WHERE project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'
  AND organization_id IN (SELECT app.current_org_ids())
  AND deleted_at IS NULL
GROUP BY priority;

EXPLAIN (ANALYZE, BUFFERS)
SELECT assignee_id, count(*) FROM tasks
WHERE project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'
  AND organization_id IN (SELECT app.current_org_ids())
  AND deleted_at IS NULL
GROUP BY assignee_id;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM tasks
WHERE project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'
  AND organization_id IN (SELECT app.current_org_ids())
  AND deleted_at IS NULL
  AND due_date IS NOT NULL
  AND completed_at IS NULL
  AND due_date < (now() AT TIME ZONE
      COALESCE(
        (SELECT s.timezone FROM organization_settings s
         WHERE s.organization_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'),
        'UTC'))::date;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM tasks
WHERE project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'
  AND organization_id IN (SELECT app.current_org_ids())
  AND deleted_at IS NULL;

-- -------------------------------------------------------------------------
-- 5. Activity feed (keyset, with organization_id filter)
-- -------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT a.id, a.action, a.field, a.old_value, a.new_value, a.created_at
FROM activity_log a
WHERE a.organization_id IN (SELECT app.current_org_ids())
  AND a.task_id = (SELECT t.id FROM tasks t
                  WHERE t.project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'
                    AND t.deleted_at IS NULL
                  ORDER BY t.id LIMIT 1)
ORDER BY a.created_at DESC, a.id DESC
LIMIT 50;

-- -------------------------------------------------------------------------
-- 6. Plain task fetch by primary key
-- -------------------------------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM tasks
WHERE id = '01a245f1-e376-7558-a39c-3f2017ddcb08'
  AND organization_id IN (SELECT app.current_org_ids());

ROLLBACK;

-- -------------------------------------------------------------------------
-- 7. pg_stat_user_indexes — check idx_scan after the above queries
--    Run outside the transaction (stats are updated after COMMIT).
-- -------------------------------------------------------------------------
SELECT indexrelname, idx_scan, idx_tup_read, idx_tup_fetch
FROM pg_stat_user_indexes
WHERE relname = 'tasks'
ORDER BY indexrelname;

