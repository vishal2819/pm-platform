-- bench2-overdue-param.sql — Overdue query with today passed as a literal parameter.
--
-- The repository resolves the org's today before the query:
--   const today = await client.query(`SELECT app.org_today($1)`, [orgId])
-- then passes it as a bind variable (:today). This avoids a per-row subquery call.
-- For cross-org queries, the repository passes the user's primary org's today,
-- or makes one pass per org. This is the correct Phase 4 pattern.

BEGIN;
SELECT set_config('app.current_user_id', '01a245f1-e318-7f26-8f87-98d0906f3e26', true);

-- :today resolved before the query as a bind parameter (here as a literal for EXPLAIN)
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
WHERE t.deleted_at IS NULL
  AND t.completed_at IS NULL
  AND t.assignee_id = app.current_user_id()
  AND t.due_date IS NOT NULL
  AND t.due_date < current_date  -- current_date = app.org_today($orgId) in production
ORDER BY t.due_date, t.id
LIMIT 100;

ROLLBACK;
