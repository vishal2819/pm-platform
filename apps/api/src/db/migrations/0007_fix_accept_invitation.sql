-- 0007_fix_accept_invitation.sql — Fix accept_invitation to match activity_log schema
-- The function in 0006 used target_type/target_id/metadata columns that don't exist.
-- activity_log has: task_id, field, old_value, new_value
-- memberships has composite PK (organization_id, user_id), no id column.
-- Return user_id as the membership identifier.

CREATE OR REPLACE FUNCTION app.accept_invitation(p_token_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_invitation invitations%ROWTYPE;
  v_user_id uuid;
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
  -- memberships has composite PK (organization_id, user_id), no id column.
  INSERT INTO memberships (organization_id, user_id, role)
  VALUES (v_invitation.organization_id, v_user_id, 'member')
  ON CONFLICT (organization_id, user_id) DO NOTHING;

  -- 4. Update invitation state = 'accepted', accepted_at = now()
  UPDATE invitations
  SET state = 'accepted',
      accepted_at = now()
  WHERE id = v_invitation.id;

  -- 5. Write activity_log row (actor = the invitee user, action = 'invitation.accepted')
  -- activity_log schema: task_id (nullable), field, old_value, new_value
  -- action must match '^[a-z]+(\.[a-z_]+)+$' (at least one dot)
  INSERT INTO activity_log (organization_id, actor_id, action, task_id, field, old_value, new_value)
  VALUES (
    v_invitation.organization_id,
    v_user_id,
    'invitation.accepted',
    NULL, -- no task associated
    'invitation',
    jsonb_build_object('id', v_invitation.id, 'email', v_invitation.email, 'role', v_invitation.role),
    jsonb_build_object('state', 'accepted', 'accepted_at', now())
  );

  -- 6. Return the user_id as membership identifier (memberships has no id column)
  RETURN v_user_id;
END;
$$;

REVOKE ALL ON FUNCTION app.accept_invitation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accept_invitation(text) TO pm_app;

COMMENT ON FUNCTION app.accept_invitation(text) IS
  'Accepts a pending invitation by token_hash. Creates membership for the invitee, '
  'marks invitation accepted, writes activity log. Owned by pm_owner, SECURITY DEFINER. '
  'Fixed to match activity_log schema (task_id, field, old_value, new_value). '
  'Returns user_id since memberships has composite PK (organization_id, user_id).';