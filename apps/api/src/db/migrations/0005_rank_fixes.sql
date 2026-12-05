-- 0005_rank_fixes.sql — Standard fractional-indexing algorithm + proper rebalance
-- Replaces the custom rank_midpoint (grows 1 char/insert) with standard algorithm
-- that only grows when keys are truly adjacent. Also fixes rebalance to bump version.

-- ---------------------------------------------------------------------------
-- 1. Standard base-62 fractional-indexing midpoint (shortest key between a and b)
-- ---------------------------------------------------------------------------

-- Alphabet order: '0'-'9' < 'A'-'Z' < 'a'-'z' (ASCII order, matches column COLLATE "C")
CREATE OR REPLACE FUNCTION app.rank_alphabet() RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' $$;

-- Core function: return shortest string strictly between a and b (lexicographic, base-62)
-- Algorithm (Figma "Order Maintenance in a Distributed System" / fractional-indexing):
-- 1. Find first position i where a[i] + 1 < b[i] in base-62 values.
-- 2. If found: return a[0..i-1] + char(a[i] + 1)
-- 3. Else: a is prefix of b or all equal up to minlen → return a + middleChar
-- This guarantees minimal key length; width only grows when a and b are adjacent.
CREATE OR REPLACE FUNCTION app.rank_midpoint(a text, b text) RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  alphabet CONSTANT text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  base CONSTANT int := 62;
  mid_char CONSTANT char := 'V'; -- alphabet[31] (base/2), the "middle" character
  i int;
  ai int;
  bi int;
  alen int := length(a);
  blen int := length(b);
  maxlen int := greatest(alen, blen);
BEGIN
  IF a >= b THEN
    RAISE EXCEPTION 'rank_midpoint: a must be < b, got a=%, b=%', a, b;
  END IF;

  -- Scan for first position where a[i] + 1 < b[i]
  FOR i IN 0..maxlen LOOP
    -- Get base-62 value of a[i] (0 if past end), b[i] (base-1 if past end)
    IF i < alen THEN
      ai := strpos(alphabet, substr(a, i + 1, 1)) - 1;
    ELSE
      ai := 0; -- implicit '0' (smallest char) for shorter string
    END IF;

    IF i < blen THEN
      bi := strpos(alphabet, substr(b, i + 1, 1)) - 1;
    ELSE
      bi := base - 1; -- implicit 'z' (largest char) for shorter string
    END IF;

    -- Can we increment a[i] and still be < b[i]?
    IF ai + 1 < bi THEN
      -- Return a[0..i-1] + char(ai + 1)
      RETURN substr(a, 1, i) || substr(alphabet, ai + 2, 1);
    END IF;

    -- If a[i] > b[i], ordering violated (should not happen if a < b)
    IF ai > bi THEN
      RAISE EXCEPTION 'rank_midpoint: internal error a>=b at pos % (a=%, b=%)', i, a, b;
    END IF;
    -- Else ai == bi, continue to next position
  END LOOP;

  -- No position found where we can increment: a is prefix of b or equal up to minlen
  -- Return a + middle character (guaranteed between a and b)
  RETURN a || mid_char;
END;
$$;

-- Verify ordering (guards against edge cases)
-- CHECK constraint: position ~ '^[0-9A-Za-z]{1,64}$'
-- The result length must not exceed 64
DO $$
DECLARE
  mid text;
BEGIN
  mid := app.rank_midpoint('0', '1');
  IF mid <= '0' OR mid >= '1' THEN
    RAISE EXCEPTION 'rank_midpoint failed basic test';
  END IF;
  IF length(mid) > 64 THEN
    RAISE EXCEPTION 'rank_midpoint result too long';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Neighbors function (unchanged logic, uses COLLATE "C" implicitly)
-- ---------------------------------------------------------------------------

-- Already exists from 0004; keeping for reference. No change needed.

-- ---------------------------------------------------------------------------
-- 3. Rebalance column: evenly-spaced keys + bump version
-- ---------------------------------------------------------------------------

-- Rebalance all positions in a column to evenly-spaced keys using standard algorithm.
-- Returns the number of tasks updated. Bumps version on each affected task.
-- Callers must retry moveTask with fresh expectedVersion after rebalance.
-- Generates keys starting from middle of alphabet ('V') and stepping forward.
CREATE OR REPLACE FUNCTION app.rank_rebalance_column(p_project_id uuid, p_status_id uuid) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  task_ids uuid[];
  tid uuid;
  i int := 0;
  n int;
  mid text;
  alphabet CONSTANT text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  base CONSTANT int := 62;
  mid_idx CONSTANT int := 31; -- index of 'V' (base/2)
  cur_idx int := mid_idx;
BEGIN
  -- Collect task IDs in current position order
  SELECT array_agg(id ORDER BY position COLLATE "C") INTO task_ids
  FROM tasks
  WHERE project_id = p_project_id AND status_id = p_status_id AND deleted_at IS NULL;

  IF task_ids IS NULL OR array_length(task_ids, 1) = 0 THEN
    RETURN 0;
  END IF;

  n := array_length(task_ids, 1);

  -- Generate evenly-spaced keys starting from 'V' (middle of alphabet)
  -- Each subsequent key increments the base-62 index
  -- This produces: 'V', 'W', 'X', ..., 'Z', 'a', 'b', ...
  -- For more than (base - mid_idx) tasks, keys grow to 2 chars: 'V0', 'V1', etc.
  FOREACH tid IN ARRAY task_ids LOOP
    i := i + 1;
    
    -- Encode cur_idx in base-62
    mid := '';
    IF cur_idx = 0 THEN
      mid := '0';
    ELSE
      DECLARE
        val int := cur_idx;
      BEGIN
        WHILE val > 0 LOOP
          mid := substr(alphabet, (val % base)::int + 1, 1) || mid;
          val := val / base;
        END LOOP;
      END;
    END IF;
    
    -- Ensure it fits the CHECK constraint
    IF length(mid) > 64 THEN
      RAISE EXCEPTION 'rank_rebalance_column: generated position too long (%)', length(mid);
    END IF;

    -- Update position and bump version in single statement
    UPDATE tasks
    SET position = mid,
        version = version + 1,
        updated_at = now()
    WHERE id = tid;
    
    cur_idx := cur_idx + 1; -- next key
  END LOOP;

  RETURN i;
END;
$$;

REVOKE ALL ON FUNCTION app.rank_midpoint(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.rank_rebalance_column(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rank_midpoint(text, text) TO pm_app;
GRANT EXECUTE ON FUNCTION app.rank_rebalance_column(uuid, uuid) TO pm_app;

-- ---------------------------------------------------------------------------
-- 4. Helper: generate initial positions for a new column (used by tests/seeds)
-- ---------------------------------------------------------------------------
-- Generate n evenly-spaced keys starting from middle of alphabet ('V')
CREATE OR REPLACE FUNCTION app.rank_initial_positions(p_count int) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  alphabet CONSTANT text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  base CONSTANT int := 62;
  mid_idx CONSTANT int := 31; -- index of 'V' (base/2)
  cur_idx int := mid_idx;
  mid text;
  result text[] := '{}';
  i int;
BEGIN
  FOR i IN 1..p_count LOOP
    -- Encode cur_idx in base-62
    mid := '';
    IF cur_idx = 0 THEN
      mid := '0';
    ELSE
      DECLARE
        val int := cur_idx;
      BEGIN
        WHILE val > 0 LOOP
          mid := substr(alphabet, (val % base)::int + 1, 1) || mid;
          val := val / base;
        END LOOP;
      END;
    END IF;
    
    result := result || mid;
    cur_idx := cur_idx + 1;
  END LOOP;
  RETURN result;
END;
$$;

GRANT EXECUTE ON FUNCTION app.rank_initial_positions(int) TO pm_app;