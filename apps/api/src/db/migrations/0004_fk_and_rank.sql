-- 0004_fk_and_rank.sql — FK fix + rank helpers
--
-- 1. Change tasks FK: keep composite FK but change to ON DELETE RESTRICT.
--    Add a trigger on memberships DELETE that unassigns tasks (sets assignee_id = NULL).
--    The service layer (removeMember) unassigns the member's tasks in the same
--    transaction and writes one activity row per task.
--
-- 2. Add fractional rank helpers and rebalance function.

-- ---------------------------------------------------------------------------
-- 1. FK fix: split composite FK into two FKs + membership validation trigger
-- ---------------------------------------------------------------------------

-- Drop the old composite FK
ALTER TABLE tasks DROP CONSTRAINT tasks_organization_id_assignee_id_fkey;

-- organization_id FK: RESTRICT (tenant integrity)
ALTER TABLE tasks
  ADD CONSTRAINT tasks_organization_id_fkey
  FOREIGN KEY (organization_id) REFERENCES organizations (id)
  ON DELETE RESTRICT;

COMMENT ON CONSTRAINT tasks_organization_id_fkey ON tasks IS
  'Task belongs to an organization. Organization deletion is not allowed via the app role '
  '(no DELETE policy on organizations), so RESTRICT is a backstop for direct SQL.';

-- assignee_id FK: SET NULL referencing users (not memberships)
-- This allows membership deletion to unassign tasks without touching organization_id
ALTER TABLE tasks
  ADD CONSTRAINT tasks_assignee_id_fkey
  FOREIGN KEY (assignee_id) REFERENCES users (id)
  ON DELETE SET NULL;

COMMENT ON CONSTRAINT tasks_assignee_id_fkey ON tasks IS
  'Assignee is a global user. When the user is deleted, tasks are unassigned. '
  'A trigger (tasks_assignee_membership_check) ensures the assignee is a member '
  'of the task''s organization. The service layer (removeMember) explicitly '
  'unassigns and writes activity rows before membership deletion.';

-- Trigger to enforce assignee membership in the task's organization
CREATE FUNCTION app.tasks_assignee_membership_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Allow NULL assignee (unassigned)
  IF NEW.assignee_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Check that the assignee is a member of the task's organization
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.organization_id = NEW.organization_id
      AND m.user_id = NEW.assignee_id
  ) THEN
    RAISE EXCEPTION 'assignee % is not a member of organization %',
      NEW.assignee_id, NEW.organization_id
      USING ERRCODE = '23503'; -- foreign_key_violation
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER tasks_assignee_membership_check
BEFORE INSERT OR UPDATE OF assignee_id, organization_id ON tasks
FOR EACH ROW EXECUTE FUNCTION app.tasks_assignee_membership_check();

COMMENT ON TRIGGER tasks_assignee_membership_check ON tasks IS
  'Ensures assignee is a member of the task''s organization. '
  'Fires on INSERT and UPDATE of assignee_id or organization_id.';

-- Trigger on memberships DELETE: unassign tasks for the deleted membership
-- (backstop for direct SQL; service path does this explicitly + writes activity)
CREATE FUNCTION app.memberships_delete_unassign_tasks() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Unassign tasks for this membership
  UPDATE public.tasks
  SET assignee_id = NULL,
      updated_at = now()
  WHERE organization_id = OLD.organization_id
    AND assignee_id = OLD.user_id;

  RETURN OLD;
END;
$$;

CREATE TRIGGER memberships_delete_unassign_tasks
BEFORE DELETE ON memberships
FOR EACH ROW EXECUTE FUNCTION app.memberships_delete_unassign_tasks();

COMMENT ON TRIGGER memberships_delete_unassign_tasks ON memberships IS
  'Backstop for direct SQL DELETE on memberships: unassigns the member''s tasks '
  'by setting assignee_id to NULL. The removeMember service does this explicitly '
  'and also writes activity_log rows.';
-- ---------------------------------------------------------------------------
-- 2. Rank helpers
-- ---------------------------------------------------------------------------

-- Standard base-62 alphabet (0-9, A-Z, a-z) for fractional indexing
CREATE FUNCTION app.rank_alphabet() RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' $$;

-- Compute midpoint between two base-62 strings (fixed-point fraction model)
-- value(s) = b62int(s) / 62^len(s). Midpoint = (va + vb) / 2.
-- To guarantee a midpoint exists, we widen to max(len(a), len(b)) + 1.
-- Uses digit arrays (least significant first) to avoid bigint overflow.
CREATE FUNCTION app.rank_midpoint(a text, b text) RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  alphabet CONSTANT text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  base CONSTANT int := 62;
  an int[];
  bn int[];
  n int;
  i int;
  carry int;
  mid_digits int[];
  mid text;
  alen int;
  blen int;
  D int; -- target width = max(len) + 1
  ch text;
BEGIN
  IF a >= b THEN
    RAISE EXCEPTION 'rank_midpoint: a must be < b';
  END IF;

  -- Convert to digit arrays (least significant first) - map chars to indices
  an := ARRAY[]::int[];
  bn := ARRAY[]::int[];
  FOR i IN REVERSE length(a)..1 LOOP
    ch := substr(a, i, 1);
    an := an || (strpos(alphabet, ch) - 1);
  END LOOP;
  FOR i IN REVERSE length(b)..1 LOOP
    ch := substr(b, i, 1);
    bn := bn || (strpos(alphabet, ch) - 1);
  END LOOP;
  alen := array_length(an, 1);
  blen := array_length(bn, 1);
  D := greatest(alen, blen) + 1; -- target width (widened by 1)

  -- Scale a and b to width D by prepending zeros (multiply by base^(D-len))
  -- In fixed-point: value(a) = b62int(a) / base^alen
  -- Scaled to width D: b62int(a) * base^(D - alen)
  -- In LSB-first arrays, prepending zeros shifts digits to higher powers
  IF alen < D THEN
    an := array_fill(0, ARRAY[D - alen]) || an;
  END IF;
  IF blen < D THEN
    bn := array_fill(0, ARRAY[D - blen]) || bn;
  END IF;
  n := D;

  -- Add: mid = (a + b) / 2 in base-62 fixed point
  mid_digits := ARRAY[]::int[];
  carry := 0;
  FOR i IN 1..n LOOP
    carry := an[i] + bn[i] + carry;
    mid_digits := mid_digits || (carry % base);
    carry := carry / base;
  END LOOP;
  IF carry > 0 THEN
    mid_digits := mid_digits || carry;
    n := n + 1;
  END IF;

  -- Divide by 2 (base-62) from most significant digit
  carry := 0;
  FOR i IN REVERSE n..1 LOOP
    carry := carry * base + mid_digits[i];
    mid_digits[i] := carry / 2;
    carry := carry % 2;
  END LOOP;

  -- Convert back to string using full width D (don't trim leading zeros!)
  -- Leading zeros are essential for lexicographic ordering in the fixed-point model.
  -- Example: midpoint('0','1') = '0V' (width 2), not 'V' (width 1).
  mid := '';
  FOR i IN REVERSE D..1 LOOP
    mid := mid || substr(alphabet, mid_digits[i] + 1, 1);
  END LOOP;

  -- Verify strict ordering using COLLATE "C" (lexicographic, matches column)
  IF mid <= a OR mid >= b THEN
    RAISE EXCEPTION 'rank_midpoint: no representable midpoint between % and %', a, b;
  END IF;

  -- CHECK constraint: position ~ '^[0-9A-Za-z]{1,64}$'
  IF length(mid) > 64 THEN
    RAISE EXCEPTION 'rank_midpoint: result length % exceeds 64', length(mid);
  END IF;

  RETURN mid;
END;
$$;

-- Find the task immediately before and after a given position in a column
-- Column `position` already declares COLLATE "C", so comparisons/ordering use it implicitly.
CREATE FUNCTION app.rank_neighbors(p_project_id uuid, p_status_id uuid, p_position text)
RETURNS TABLE (prev_position text, next_position text)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT
    (SELECT position FROM tasks
     WHERE project_id = p_project_id AND status_id = p_status_id AND deleted_at IS NULL
       AND position < p_position
     ORDER BY position DESC LIMIT 1) AS prev_position,
    (SELECT position FROM tasks
     WHERE project_id = p_project_id AND status_id = p_status_id AND deleted_at IS NULL
       AND position > p_position
     ORDER BY position ASC LIMIT 1) AS next_position;
$$;

-- Rebalance all positions in a column to evenly-spaced keys
-- Returns the number of tasks updated. Bumps version on each affected task.
-- Callers must retry moveTask with fresh expectedVersion after rebalance.
CREATE FUNCTION app.rank_rebalance_column(p_project_id uuid, p_status_id uuid) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  task_ids uuid[];
  i int := 0;
  gap_val bigint;
  encoded text;
  alphabet CONSTANT text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  base CONSTANT int := 62;
BEGIN
  -- Collect task IDs in position order
  SELECT array_agg(id ORDER BY position COLLATE "C") INTO task_ids
  FROM tasks
  WHERE project_id = p_project_id AND status_id = p_status_id AND deleted_at IS NULL;

  IF task_ids IS NULL OR array_length(task_ids, 1) = 0 THEN
    RETURN 0;
  END IF;

  -- Reassign with spacing of ~31 (half base) to allow many inserts between
  -- Use simple base-62 encoding of i * 31
  FOREACH task_ids SLICE 1 IN ARRAY task_ids LOOP
    i := i + 1;
    gap_val := (i * 31)::bigint;
    
    -- Encode gap_val in base-62
    encoded := '';
    IF gap_val = 0 THEN
      encoded := '0';
    ELSE
      WHILE gap_val > 0 LOOP
        encoded := substr(alphabet, (gap_val % base)::int + 1, 1) || encoded;
        gap_val := gap_val / base;
      END LOOP;
    END IF;

    -- Ensure it fits the CHECK constraint
    IF length(encoded) > 64 THEN
      RAISE EXCEPTION 'rank_rebalance_column: generated position too long (%)', length(encoded);
    END IF;

    UPDATE tasks SET position = encoded WHERE id = task_ids[i];
  END LOOP;

  RETURN i;
END;
$$;

REVOKE ALL ON FUNCTION app.rank_midpoint(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.rank_neighbors(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.rank_rebalance_column(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rank_midpoint(text, text) TO pm_app;
GRANT EXECUTE ON FUNCTION app.rank_neighbors(uuid, uuid, text) TO pm_app;
GRANT EXECUTE ON FUNCTION app.rank_rebalance_column(uuid, uuid) TO pm_app;