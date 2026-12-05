-- Benchmark measurement for Task 1: taskSummary per-aggregate + tasks_overdue_idx decision
-- Run as pm_app inside BEGIN; SELECT set_config('app.current_user_id', <owner-uuid>, true); ... ROLLBACK;

-- ============================================================================
-- PROJECT 1: 100k tasks (01a245f1-e31e-7ed6-aa14-8fb3629b1f64)
-- Organization: 01a245f1-e30f-7fa8-801c-443ce8f5eb01 (acme-bench)
-- Owner: 01a245f1-e318-7f26-8f87-98d0906f3e26
-- ============================================================================

-- 100k project - TOTAL aggregate
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'::uuid
  AND deleted_at IS NULL;
ROLLBACK;

-- 100k project - BY STATUS aggregate
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT status_id, COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'::uuid
  AND deleted_at IS NULL
GROUP BY status_id;
ROLLBACK;

-- 100k project - BY PRIORITY aggregate
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT priority, COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'::uuid
  AND deleted_at IS NULL
GROUP BY priority;
ROLLBACK;

-- 100k project - BY ASSIGNEE aggregate
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT assignee_id, COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'::uuid
  AND deleted_at IS NULL
GROUP BY assignee_id;
ROLLBACK;

-- 100k project - OVERDUE aggregate (BEFORE index)
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f1-e31e-7ed6-aa14-8fb3629b1f64'::uuid
  AND deleted_at IS NULL
  AND completed_at IS NULL
  AND due_date IS NOT NULL
  AND due_date < CURRENT_DATE;
ROLLBACK;

-- ============================================================================
-- PROJECT 2: ~600 tasks (01a245f3-0000-0000-0000-000000000001)
-- Organization: 01a245f1-e30f-7fa8-801c-443ce8f5eb01 (acme-bench)
-- Owner: 01a245f1-e318-7f26-8f87-98d0906f3e26
-- ============================================================================

-- 600 project - TOTAL aggregate
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f3-0000-0000-0000-000000000001'::uuid
  AND deleted_at IS NULL;
ROLLBACK;

-- 600 project - BY STATUS aggregate
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT status_id, COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f3-0000-0000-0000-000000000001'::uuid
  AND deleted_at IS NULL
GROUP BY status_id;
ROLLBACK;

-- 600 project - BY PRIORITY aggregate
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT priority, COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f3-0000-0000-0000-000000000001'::uuid
  AND deleted_at IS NULL
GROUP BY priority;
ROLLBACK;

-- 600 project - BY ASSIGNEE aggregate
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT assignee_id, COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f3-0000-0000-0000-000000000001'::uuid
  AND deleted_at IS NULL
GROUP BY assignee_id;
ROLLBACK;

-- 600 project - OVERDUE aggregate (BEFORE index)
BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT COUNT(*) 
FROM tasks 
WHERE organization_id = '01a245f1-e30f-7fa8-801c-443ce8f5eb01'::uuid
  AND project_id = '01a245f3-0000-0000-0000-000000000001'::uuid
  AND deleted_at IS NULL
  AND completed_at IS NULL
  AND due_date IS NOT NULL
  AND due_date < CURRENT_DATE;
ROLLBACK;