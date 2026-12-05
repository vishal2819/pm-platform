-- 0002_row_level_security.sql — tenant isolation and role-gated writes.
--
-- Identity protocol (enforced in code): each request runs in a transaction and calls
--   SELECT set_config('app.current_user_id', $1, true);
-- The third argument is `is_local`, so the setting reverts at COMMIT/ROLLBACK and cannot
-- leak into the next request that reuses the pooled connection.
--
-- Read policy: any member of the organization may read tenant rows. Write policies are split
-- per command and gated by role helpers that mirror ADR 0008's matrix:
--   member+  tasks, task labels, comments, activity
--   admin+   organization settings/name, memberships, projects, statuses, labels, invitations
--   owner    the owner row itself; transfer is owner-only (plus the last-owner trigger)
-- pm_app has no DELETE policy on organizations at all. Deleting a tenant is an out-of-band
-- operational action, not an API mutation.
--
-- RLS is intentionally NOT `FORCE`d: the SECURITY DEFINER helpers must read memberships as the
-- schema owner, and FORCE would subject them to their own policies (recursion). The real
-- boundary is the role split — pm_app owns nothing and has NOBYPASSRLS. Every definer helper
-- pins a pg_temp-last search_path and is owned by pm_owner (verified in docs/benchmarks/rls-evidence.md).

CREATE SCHEMA IF NOT EXISTS app;

REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO pm_app;

-- Fail-closed: an unset or empty GUC yields NULL, which matches no rows.
CREATE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT nullif(current_setting('app.current_user_id', true), '')::uuid
$$;

REVOKE ALL ON FUNCTION app.current_user_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_user_id() TO pm_app;

-- The caller's orgs. No parameters, so a caller cannot ask about anyone else; EXECUTE is
-- not granted to PUBLIC. Uncorrelated use in policies lets the planner evaluate it once
-- per statement (hashed SubPlan), backed by memberships (user_id, organization_id).
CREATE FUNCTION app.current_org_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
ROWS 10
AS $$
  SELECT m.organization_id
  FROM public.memberships m
  WHERE m.user_id = app.current_user_id()
$$;

REVOKE ALL ON FUNCTION app.current_org_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_org_ids() TO pm_app;

-- The caller's role in one organization, or NULL when not a member. Definer so policies do
-- not recurse through memberships' own RLS policy. Backed by the memberships primary key.
CREATE FUNCTION app.member_role(p_organization_id uuid) RETURNS membership_role
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT m.role
  FROM public.memberships m
  WHERE m.organization_id = p_organization_id
    AND m.user_id = app.current_user_id()
$$;

-- Write gates. NULL role (not a member) makes every comparison NULL, i.e. denied.
CREATE FUNCTION app.can_write(p_organization_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT app.member_role(p_organization_id) IN ('owner', 'admin', 'member')
$$;

CREATE FUNCTION app.can_admin(p_organization_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT app.member_role(p_organization_id) IN ('owner', 'admin')
$$;

CREATE FUNCTION app.is_owner(p_organization_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT app.member_role(p_organization_id) = 'owner'
$$;

REVOKE ALL ON FUNCTION app.member_role(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.can_write(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.can_admin(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.is_owner(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.member_role(uuid) TO pm_app;
GRANT EXECUTE ON FUNCTION app.can_write(uuid) TO pm_app;
GRANT EXECUTE ON FUNCTION app.can_admin(uuid) TO pm_app;
GRANT EXECUTE ON FUNCTION app.is_owner(uuid) TO pm_app;

-- Creating an organization and its first owner is the one legitimate bootstrap path.
-- There is no INSERT policy on organizations or memberships, so tenants cannot mint rows;
-- this definer function owns the whole transition and takes the owner from the GUC.
CREATE FUNCTION app.create_organization(p_name text, p_slug text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid := app.current_user_id();
  v_org uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'app.current_user_id is not set' USING ERRCODE = '28000';
  END IF;

  INSERT INTO public.organizations (name, slug) VALUES (p_name, p_slug) RETURNING id INTO v_org;
  INSERT INTO public.memberships (organization_id, user_id, role)
    VALUES (v_org, v_user, 'owner');
  INSERT INTO public.organization_settings (organization_id) VALUES (v_org);

  RETURN v_org;
END
$$;

REVOKE ALL ON FUNCTION app.create_organization(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_organization(text, text) TO pm_app;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_statuses ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;

-- Organizations: read for members, rename for admin+. No INSERT (bootstrap function) and no
-- DELETE for the app role. Ownership transfer is a memberships operation.
CREATE POLICY organizations_select ON organizations FOR SELECT
  USING (id IN (SELECT app.current_org_ids()));
CREATE POLICY organizations_update ON organizations FOR UPDATE
  USING (app.can_admin(id))
  WITH CHECK (app.can_admin(id));

-- Teammates are visible; other tenants' users are not. A user edits only their own profile.
CREATE POLICY users_select ON users FOR SELECT
  USING (
    id = app.current_user_id()
    OR EXISTS (
      SELECT 1
      FROM memberships m
      WHERE m.user_id = users.id
        AND m.organization_id IN (SELECT app.current_org_ids())
    )
  );
CREATE POLICY users_update_self ON users FOR UPDATE
  USING (id = app.current_user_id())
  WITH CHECK (id = app.current_user_id());

-- Membership rows of every org the caller belongs to (member lists, assignee names).
-- Writes are admin+; the owner row may only be touched by an owner. The last-owner trigger
-- in 0001 is the backstop that makes "demote the only owner" impossible, including direct SQL.
CREATE POLICY memberships_select ON memberships FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY memberships_insert ON memberships FOR INSERT
  WITH CHECK (
    app.can_admin(organization_id)
    AND (role <> 'owner' OR app.is_owner(organization_id))
  );
CREATE POLICY memberships_update ON memberships FOR UPDATE
  USING (
    app.can_admin(organization_id)
    AND (role <> 'owner' OR app.is_owner(organization_id))
  )
  WITH CHECK (
    app.can_admin(organization_id)
    AND (role <> 'owner' OR app.is_owner(organization_id))
  );
CREATE POLICY memberships_delete ON memberships FOR DELETE
  USING (
    app.can_admin(organization_id)
    AND (role <> 'owner' OR app.is_owner(organization_id))
  );

-- Settings: read for members, edit for admin+.
CREATE POLICY organization_settings_select ON organization_settings FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY organization_settings_update ON organization_settings FOR UPDATE
  USING (app.can_admin(organization_id))
  WITH CHECK (app.can_admin(organization_id));

-- Projects: read for members, create/edit/archive for admin+ (ADR 0008).
CREATE POLICY projects_select ON projects FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY projects_insert ON projects FOR INSERT
  WITH CHECK (app.can_admin(organization_id));
CREATE POLICY projects_update ON projects FOR UPDATE
  USING (app.can_admin(organization_id))
  WITH CHECK (app.can_admin(organization_id));
CREATE POLICY projects_delete ON projects FOR DELETE
  USING (app.can_admin(organization_id));

-- Statuses: read for members, manage for admin+.
CREATE POLICY project_statuses_select ON project_statuses FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY project_statuses_insert ON project_statuses FOR INSERT
  WITH CHECK (app.can_admin(organization_id));
CREATE POLICY project_statuses_update ON project_statuses FOR UPDATE
  USING (app.can_admin(organization_id))
  WITH CHECK (app.can_admin(organization_id));
CREATE POLICY project_statuses_delete ON project_statuses FOR DELETE
  USING (app.can_admin(organization_id));

-- Tasks: every member reads, member+ writes.
CREATE POLICY tasks_select ON tasks FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY tasks_insert ON tasks FOR INSERT
  WITH CHECK (app.can_write(organization_id));
CREATE POLICY tasks_update ON tasks FOR UPDATE
  USING (app.can_write(organization_id))
  WITH CHECK (app.can_write(organization_id));
CREATE POLICY tasks_delete ON tasks FOR DELETE
  USING (app.can_write(organization_id));

-- Labels: read for members, manage for admin+.
CREATE POLICY labels_select ON labels FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY labels_insert ON labels FOR INSERT
  WITH CHECK (app.can_admin(organization_id));
CREATE POLICY labels_update ON labels FOR UPDATE
  USING (app.can_admin(organization_id))
  WITH CHECK (app.can_admin(organization_id));
CREATE POLICY labels_delete ON labels FOR DELETE
  USING (app.can_admin(organization_id));

-- Attaching labels is part of editing a task, so member+.
CREATE POLICY task_labels_select ON task_labels FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY task_labels_insert ON task_labels FOR INSERT
  WITH CHECK (app.can_write(organization_id));
CREATE POLICY task_labels_delete ON task_labels FOR DELETE
  USING (app.can_write(organization_id));

-- Comments: every member reads; member+ writes, but the author is the caller.
-- Update/delete is the author, or admin+ (moderation).
CREATE POLICY comments_select ON comments FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY comments_insert ON comments FOR INSERT
  WITH CHECK (
    app.can_write(organization_id)
    AND author_id = app.current_user_id()
  );
CREATE POLICY comments_update ON comments FOR UPDATE
  USING (
    organization_id IN (SELECT app.current_org_ids())
    AND (author_id = app.current_user_id() OR app.can_admin(organization_id))
  )
  WITH CHECK (
    app.can_write(organization_id)
    AND (author_id = app.current_user_id() OR app.can_admin(organization_id))
  );
CREATE POLICY comments_delete ON comments FOR DELETE
  USING (
    organization_id IN (SELECT app.current_org_ids())
    AND (author_id = app.current_user_id() OR app.can_admin(organization_id))
  );

-- Activity is append-only. The actor must be the caller, or NULL for system events.
CREATE POLICY activity_select ON activity_log FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY activity_insert ON activity_log FOR INSERT
  WITH CHECK (
    app.can_write(organization_id)
    AND (actor_id IS NULL OR actor_id = app.current_user_id())
  );

-- Invitations are admin+ only: a member must not learn who was invited.
CREATE POLICY invitations_select ON invitations FOR SELECT
  USING (app.can_admin(organization_id));
CREATE POLICY invitations_insert ON invitations FOR INSERT
  WITH CHECK (app.can_admin(organization_id));
CREATE POLICY invitations_update ON invitations FOR UPDATE
  USING (app.can_admin(organization_id))
  WITH CHECK (app.can_admin(organization_id));
CREATE POLICY invitations_delete ON invitations FOR DELETE
  USING (app.can_admin(organization_id));