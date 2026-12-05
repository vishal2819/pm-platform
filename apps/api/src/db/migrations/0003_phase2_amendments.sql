-- 0003_phase2_amendments.sql — Phase 2 amendments before Phase 3.
--
-- Changes in this migration (all additive/replacements; no data loss):
--
-- 1. Overdue semantics: add `app.org_today(uuid)` that returns the current
--    calendar date in an organization's timezone (from organization_settings).
--    The overdue partial index is replaced to also exclude tasks where
--    `completed_at IS NOT NULL` (a completed-but-past-due task is not overdue
--    for counting purposes, matching ADR 0015 and the assignment filter spec).
--
-- 2. Keyset collation: drop and recreate tasks_column_position_uq and
--    tasks_board_idx so their DDL text carries `"position" COLLATE "C"`
--    explicitly rather than inheriting it silently from the column declaration.
--    Per-query COLLATE is removed from query patterns in the doc; the index now
--    self-documents the invariant.
--
-- 3. Drop tasks_board_idx: pg_stat_user_indexes shows idx_scan = 0 on
--    tasks_board_idx because every board query uses tasks_column_position_uq
--    instead (organization_id filter is applied as a post-index RLS check, not
--    a leading key). The index is redundant and wastes write amplification.
--    Noted in ADR 0011 — board queries proved they don't need the org-leading
--    key because RLS already guarantees tenant isolation.

-- ---------------------------------------------------------------------------
-- 1. Per-organization "today": returns the calendar date in the org's timezone
-- ---------------------------------------------------------------------------

CREATE FUNCTION app.org_today(p_organization_id uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT (now() AT TIME ZONE COALESCE(
    (SELECT timezone FROM public.organization_settings
     WHERE organization_id = p_organization_id),
    'UTC'
  ))::date
$$;

REVOKE ALL ON FUNCTION app.org_today(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_today(uuid) TO pm_app;

COMMENT ON FUNCTION app.org_today(uuid) IS
  'Returns the current calendar date in the organization''s timezone. '
  'Used for overdue calculations so all members of an org agree on "today" '
  'regardless of server timezone.';

-- ---------------------------------------------------------------------------
-- 2. Overdue partial index: exclude completed tasks
--
-- The old tasks_assignee_due_idx counted completed-but-past-due tasks as
-- overdue because it only filtered on deleted_at and assignee_id. Adding
-- `completed_at IS NULL` matches the semantic "this task is still open and
-- its due date has passed in the org's timezone". The board filter and
-- taskSummary overdue count must match this definition.
-- ---------------------------------------------------------------------------

DROP INDEX IF EXISTS tasks_assignee_due_idx;

CREATE INDEX tasks_assignee_due_idx
  ON tasks (organization_id, assignee_id, due_date)
  WHERE deleted_at IS NULL
    AND assignee_id IS NOT NULL
    AND completed_at IS NULL;

COMMENT ON INDEX tasks_assignee_due_idx IS
  '"My overdue" and per-assignee overdue counts. Partial condition excludes '
  'deleted, unassigned, and completed tasks; the query adds the org-specific '
  'today boundary via app.org_today().';

-- ---------------------------------------------------------------------------
-- 3. Keyset collation: explicit COLLATE "C" in index DDL
--
-- The column already declares COLLATE "C", so Postgres inherits it; but the
-- DDL text in pg_indexes omits it (noise-free output). To self-document the
-- invariant and make it explicit in the migration file, we recreate the index
-- with COLLATE "C" in the index expression.
--
-- tasks_board_idx is dropped entirely (see §4 below); only
-- tasks_column_position_uq survives and is recreated here.
-- ---------------------------------------------------------------------------

DROP INDEX IF EXISTS tasks_column_position_uq;

CREATE UNIQUE INDEX tasks_column_position_uq
  ON tasks (project_id, status_id, "position" COLLATE "C")
  WHERE deleted_at IS NULL;

COMMENT ON INDEX tasks_column_position_uq IS
  'Rank uniqueness per column and keyset board pagination. COLLATE "C" is '
  'declared explicitly so the invariant is visible in the DDL and the index '
  'can answer ORDER BY position COLLATE "C" without an additional sort step.';

-- ---------------------------------------------------------------------------
-- 4. Drop tasks_board_idx (redundant)
--
-- After running ANALYZE and EXPLAIN on the benchmark data:
--   tasks_board_idx (org, project, status, position, id) — idx_scan = 0
--   tasks_column_position_uq (project, status, position) — used by all board
--     page queries; org isolation is enforced by RLS, not an index leading key.
--
-- The board index was added under the assumption that having organization_id
-- as the leading key would help the planner filter early; EXPLAIN (ANALYZE,
-- BUFFERS) shows the planner prefers the unique index on (project, status,
-- position) in every case, applying the RLS org check as a filter rather than
-- an index condition. Carrying the larger index costs write amplification on
-- every task INSERT/UPDATE with no measurable plan benefit.
--
-- Decision recorded in ADR 0011 (ordering / board indexes).
-- ---------------------------------------------------------------------------

DROP INDEX IF EXISTS tasks_board_idx;

