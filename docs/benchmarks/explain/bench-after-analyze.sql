-- Post-ANALYZE re-run of the taskSummary plans on `pm_bench`, so the planner has real
-- statistics and a populated visibility map (what autovacuum would have provided).
-- Same four statements, as pm_app with the bench owner's identity.

BEGIN;
SELECT set_config('app.current_user_id', '01a245c7-472c-704c-b385-15371e5ac6dc', true);

EXPLAIN (ANALYZE, BUFFERS)
SELECT status_id, count(*) FROM tasks
WHERE project_id = '01a245c7-8019-7b63-802f-f6d30d018c03' AND deleted_at IS NULL
GROUP BY status_id;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM tasks
WHERE project_id = '01a245c7-8019-7b63-802f-f6d30d018c03'
  AND deleted_at IS NULL
  AND due_date IS NOT NULL
  AND due_date < current_date;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM tasks
WHERE project_id = '01a245c7-8019-7b63-802f-f6d30d018c03' AND deleted_at IS NULL;

ROLLBACK;
