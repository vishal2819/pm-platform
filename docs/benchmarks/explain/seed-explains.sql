-- EXPLAIN evidence, seeded `pm` database (2,400 tasks), as pm_app inside a request-shaped
-- transaction. Every plan is wrapped so RLS applies exactly as in production.
-- Identity: owner@acme.test (uuid 01a245c0-20fc-7d1a-a4c8-400c8ae45657)

BEGIN;
SELECT set_config('app.current_user_id', '01a245c0-20fc-7d1a-a4c8-400c8ae45657', true);

-- 1. Board query, one column (keyset page, one over the limit for hasNextPage)
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = '01a245c0-2115-73ee-b535-55ad9a306f80'
  AND t.status_id = '01a245c0-211d-7dc8-bc61-5eb0866eeed8'
  AND t.deleted_at IS NULL
ORDER BY t.position COLLATE "C", t.id
LIMIT 101;

-- 1b. Same board column, second page (keyset cursor from the last row)
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.position, t.version
FROM tasks t
WHERE t.project_id = '01a245c0-2115-73ee-b535-55ad9a306f80'
  AND t.status_id = '01a245c0-211d-7dc8-bc61-5eb0866eeed8'
  AND t.deleted_at IS NULL
  AND (t.position, t.id) > ('0000000483', '01a245c0-0000-0000-0000-000000000000')
ORDER BY t.position COLLATE "C", t.id
LIMIT 101;

-- 2. My overdue tasks across every project (cross-projects view, RLS-scoped)
EXPLAIN (ANALYZE, BUFFERS)
SELECT t.id, t.title, t.due_date, t.project_id, t.status_id
FROM tasks t
WHERE t.deleted_at IS NULL
  AND t.assignee_id = app.current_user_id()
  AND t.due_date IS NOT NULL
  AND t.due_date < current_date
ORDER BY t.due_date, t.id
LIMIT 100;

-- 3. taskSummary for one project: the five aggregation queries the service composes
EXPLAIN (ANALYZE, BUFFERS)
SELECT status_id, count(*) FROM tasks
WHERE project_id = '01a245c0-2115-73ee-b535-55ad9a306f80' AND deleted_at IS NULL
GROUP BY status_id;

EXPLAIN (ANALYZE, BUFFERS)
SELECT priority, count(*) FROM tasks
WHERE project_id = '01a245c0-2115-73ee-b535-55ad9a306f80' AND deleted_at IS NULL
GROUP BY priority;

EXPLAIN (ANALYZE, BUFFERS)
SELECT assignee_id, count(*) FROM tasks
WHERE project_id = '01a245c0-2115-73ee-b535-55ad9a306f80' AND deleted_at IS NULL
GROUP BY assignee_id;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM tasks
WHERE project_id = '01a245c0-2115-73ee-b535-55ad9a306f80'
  AND deleted_at IS NULL
  AND due_date IS NOT NULL
  AND due_date < current_date;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM tasks
WHERE project_id = '01a245c0-2115-73ee-b535-55ad9a306f80' AND deleted_at IS NULL;

-- 4. Plain task fetch by primary key
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM tasks WHERE id = '01a245c0-2148-7435-aedd-eae948e27f6b';

ROLLBACK;
