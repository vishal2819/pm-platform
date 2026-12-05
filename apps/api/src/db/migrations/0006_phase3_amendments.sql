-- 0006_phase3_amendments.sql — Critique fixes: C-2, C-1, SEC-1, SEC-2, SEC-3, I-5
--
-- C-2: tasks DELETE policy → can_admin (deny for plain members)
-- C-1: activity_log org FK ON DELETE CASCADE
-- SEC-1: app.accept_invitation SECURITY DEFINER function
-- SEC-2: org_today — invoker rights (drop SECURITY DEFINER)
-- SEC-3: Revoke DML on schema_migrations from pm_app
-- I-5: Search contract = ILIKE (doc update only, no DDL)

-- ---------------------------------------------------------------------------
-- C-2: tasks DELETE policy → can_admin
-- ---------------------------------------------------------------------------

-- Drop the existing tasks_delete policy (allows can_write)
DROP POLICY IF EXISTS tasks_delete ON tasks;

-- Create new policy: only admins+ can delete (soft-delete via UPDATE deleted_at)
-- DELETE policies only have USING clause (no WITH CHECK)
CREATE POLICY tasks_delete ON tasks
  FOR DELETE TO pm_app
  USING (app.can_admin(organization_id));

COMMENT ON POLICY tasks_delete ON tasks IS
  'Only admins+ can DELETE tasks. Plain members (can_write) can only soft-delete '
  'via UPDATE tasks SET deleted_at = now().';

-- ---------------------------------------------------------------------------
-- C-1: activity_log org FK ON DELETE CASCADE
-- ---------------------------------------------------------------------------

-- Add FK from activity_log.organization_id to organizations(id) ON DELETE CASCADE
-- All existing rows are live-tenant rows → no data loss.
ALTER TABLE activity_log
  ADD CONSTRAINT activity_log_organization_id_fkey
  FOREIGN KEY (organization_id) REFERENCES organizations (id)
  ON DELETE CASCADE;

COMMENT ON CONSTRAINT activity_log_organization_id_fkey ON activity_log IS
  'Activity log rows are deleted when their organization is deleted (out-of-band). '
  'CASCADE ensures cleanup without orphans.';

-- ---------------------------------------------------------------------------
-- SEC-1: app.accept_invitation SECURITY DEFINER function
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.accept_invitation(p_token_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_invitation invitations%ROWTYPE;
  v_user_id uuid;
  v_membership_id uuid;
BEGIN
  -- 1. Find pending + unexpired invitation by token_hash
  SELECT * INTO v_invitation
  FROM invitations
  WHERE token_hash = p_token_hash
    AND state = 'pending'
    AND expires_at > now();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid or expired invitation token'
      USING ERRCODE = 'P0001';
  END IF;

  -- 2. Resolve user by invitation.email → users.id
  SELECT id INTO v_user_id
  FROM users
  WHERE email = v_invitation.email;

  IF NOT FOUND THEN
    -- User doesn't exist yet; in production this would trigger sign-up flow
    -- For now, treat as failure (uniform error, no membership created)
    RAISE EXCEPTION 'User not found for invitation email'
      USING ERRCODE = 'P0001';
  END IF;

  -- 3. Insert membership (organization_id, user_id, role='member')
  INSERT INTO memberships (organization_id, user_id, role)
  VALUES (v_invitation.organization_id, v_user_id, 'member')
  ON CONFLICT (organization_id, user_id) DO NOTHING
  RETURNING id INTO v_membership_id;

  -- If membership already existed, get its id
  IF v_membership_id IS NULL THEN
    SELECT id INTO v_membership_id
    FROM memberships
    WHERE organization_id = v_invitation.organization_id
      AND user_id = v_user_id;
  END IF;

  -- 4. Update invitation state = 'accepted', accepted_at = now()
  UPDATE invitations
  SET state = 'accepted',
      accepted_at = now()
  WHERE id = v_invitation.id;

  -- 5. Write activity_log row (actor = the invitee user, action = 'accept_invitation')
  INSERT INTO activity_log (organization_id, actor_id, action, target_type, target_id, metadata)
  VALUES (
    v_invitation.organization_id,
    v_user_id,
    'accept_invitation',
    'invitation',
    v_invitation.id,
    jsonb_build_object('email', v_invitation.email, 'role', 'member')
  );

  -- 6. Return the new membership id
  RETURN v_membership_id;
END;
$$;

REVOKE ALL ON FUNCTION app.accept_invitation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accept_invitation(text) TO pm_app;

COMMENT ON FUNCTION app.accept_invitation(text) IS
  'Accepts a pending invitation by token_hash. Creates membership for the invitee, '
  'marks invitation accepted, writes activity log. Owned by pm_owner, SECURITY DEFINER.';

-- ---------------------------------------------------------------------------
-- SEC-2: org_today — invoker rights (drop SECURITY DEFINER)
-- ---------------------------------------------------------------------------

-- Drop the SECURITY DEFINER version and recreate as invoker rights (LANGUAGE sql STABLE)
-- As invoker, it reads organization_settings under RLS (SELECT policy = any member).
-- Cross-tenant call by a non-member → RLS returns 0 rows → COALESCE picks UTC.

DROP FUNCTION IF EXISTS app.org_today(uuid);

CREATE OR REPLACE FUNCTION app.org_today(p_organization_id uuid) RETURNS date
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT (now() AT TIME ZONE COALESCE(
    (SELECT timezone FROM organization_settings WHERE organization_id = p_organization_id),
    'UTC'
  ))::date;
$$;

REVOKE ALL ON FUNCTION app.org_today(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_today(uuid) TO pm_app;

COMMENT ON FUNCTION app.org_today(uuid) IS
  'Returns the organization''s calendar date in its own timezone. '
  'Invoker rights (not SECURITY DEFINER): reads organization_settings under RLS. '
  'Non-members see 0 rows → COALESCE falls back to UTC.';

-- ---------------------------------------------------------------------------
-- SEC-3: Revoke DML on schema_migrations from pm_app
-- ---------------------------------------------------------------------------

REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM pm_app;
-- pm_app retains SELECT (for version checks); migration runner uses pm_owner.

COMMENT ON TABLE schema_migrations IS
  'Migration history. pm_app has SELECT only; DML restricted to pm_owner via migration runner.';

-- ---------------------------------------------------------------------------
-- I-5: Search contract = ILIKE
-- ---------------------------------------------------------------------------
-- No DDL change needed. The search implementation in resolvers uses ILIKE.
-- Documented in docs/QUERY_PATTERNS.md and schema.graphql header.