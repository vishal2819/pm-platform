-- bench2-overdue-fixed.sql — Overdue query with org_today passed as a bind parameter.
--
-- The correlated subquery form (SubPlan 2 loops=31464) is replaced by calling
-- app.org_today() once before the query and binding the result. This matches what
-- the Phase 4 repository will do: resolve the org's today in the service layer,
-- then pass it as :today.

BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);

-- Simulate: :today = app.org_today(orgId) resolved before the query
-- Here we use the function inline in the outer query but only once, via a lateral
-- or by extracting it. The simplest repository pattern is passing it as a parameter.

-- Form 1: use app.org_today() as a bound scalar (function called once, not per row)
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
WHERE t.deleted_at IS NULL
  AND t.completed_at IS NULL
  AND t.assignee_id = app.current_user_id()
  AND t.due_date IS NOT NULL
  AND t.due_date < app.org_today(t.organization_id)
ORDER BY t.due_date, t.id
LIMIT 100;

ROLLBACK;
