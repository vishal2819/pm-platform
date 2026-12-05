-- EXPLAIN evidence, scratch `pm_bench` database (240,000 tasks in one project, ILLUSTRATIVE
-- volume, MEASURED timings), as pm_app inside a request-shaped transaction.
-- Identity: bench@acme.test (uuid 01a245c7-472c-704c-b385-15371e5ac6dc, sole owner).

BEGIN;
SELECT set_config('app.current_user_id', '01a245c7-472c-704c-b385-15371e5ac6dc', true);

-- 1. Board query, one column (keyset page)
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = '01a245c7-8019-7b63-802f-f6d30d018c03'
  AND t.status_id = '01a245c7-b9e2-7970-bdfe-64c72767e665'
  AND t.deleted_at IS NULL
ORDER BY t.position COLLATE "C", t.id
LIMIT 101;

-- 1b. Second page of the same column (keyset cursor)
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = '01a245c7-8019-7b63-802f-f6d30d018c03'
  AND t.status_id = '01a245c7-b9e2-7970-bdfe-64c72767e665'
  AND t.deleted_at IS NULL
  AND (t.position, t.id) > ('0000000501', '01a245c9-fb53-7a94-9840-03a36bab060a')
ORDER BY t.position COLLATE "C", t.id
LIMIT 101;

-- 2. My overdue tasks across every project
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
WHERE t.deleted_at IS NULL
  AND t.assignee_id = app.current_user_id()
  AND t.due_date IS NOT NULL
  AND t.due_date < current_date
ORDER BY t.due_date, t.id
LIMIT 100;

-- 3. taskSummary for the 240k-task project
EXPLAIN (ANALYZE, BUFFERS)
SELECT status_id, count(*) FROM tasks
WHERE project_id = '01a245c7-8019-7b63-802f-f6d30d018c03' AND deleted_at IS NULL
GROUP BY status_id;

EXPLAIN (ANALYZE, BUFFERS)
SELECT priority, count(*) FROM tasks
WHERE project_id = '01a245c7-8019-7b63-802f-f6d30d018c03' AND deleted_at IS NULL
GROUP BY priority;

EXPLAIN (ANALYZE, BUFFERS)
SELECT assignee_id, count(*) FROM tasks
WHERE project_id = '01a245c7-8019-7b63-802f-f6d30d018c03' AND deleted_at IS NULL
GROUP BY assignee_id;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM tasks
WHERE project_id = '01a245c7-8019-7b63-802f-f6d30d018c03'
  AND deleted_at IS NULL
  AND due_date IS NOT NULL
  AND due_date < current_date;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM tasks
WHERE project_id = '01a245c7-8019-7b63-802f-f6d30d018c03' AND deleted_at IS NULL;

-- 4. Plain task fetch by primary key
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM tasks WHERE id = '01a245c9-fb53-7a94-9840-03a36bab060a';

ROLLBACK;
