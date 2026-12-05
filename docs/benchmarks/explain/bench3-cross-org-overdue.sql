-- bench3-cross-org-overdue.sql — Cross-org overdue query with CTE vs single-org bind param
-- Run as pm_app inside BEGIN; SELECT set_config('app.current_user_id', <user-id>, true); ... ROLLBACK;
-- User owns acme-bench (UTC) and startup-bench (America/New_York)

BEGIN;
SELECT set_config('app.current_user_id', '01a2463c-6476-7872-a178-3057ad45ad21', true);

-- Query 1: Single-org style (today passed as bind parameter / current_date)
-- This uses the server's current_date (UTC) for all orgs — INCORRECT at timezone boundaries
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
WHERE t.deleted_at IS NULL
  AND t.completed_at IS NULL
  AND t.assignee_id = app.current_user_id()
  AND t.due_date IS NOT NULL
  AND t.due_date < current_date  -- current_date = app.org_today($orgId) in production (single org)
ORDER BY t.due_date, t.id
LIMIT 100;

-- Query 2: CTE approach (cross-org, per-org today)
-- Computes today once per org from organization_settings.timezone — CORRECT at timezone boundaries
WITH org_today AS (
  SELECT os.organization_id,
         (now() AT TIME ZONE COALESCE(os.timezone, 'UTC'))::date AS today
  FROM organization_settings os
  WHERE os.organization_id IN (SELECT * FROM app.current_org_ids())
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

ROLLBACK;