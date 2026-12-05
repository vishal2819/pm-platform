-- 0002_row_level_security.sql — tenant isolation.
--
-- Identity protocol (enforced in code): each request runs in a transaction and calls
--   SELECT set_config('app.current_user_id', $1, true);
-- The third argument is `is_local`, so the setting reverts at COMMIT/ROLLBACK and cannot
-- leak into the next request that reuses the pooled connection.
--
-- The caller's organization ids come from a SECURITY DEFINER helper. A self-only policy on
-- memberships would hide teammates (assignee names, member lists), so every tenant policy
-- uses the helper instead.
--
-- RLS is intentionally NOT `FORCE`d: the helper must be able to read memberships as the
-- schema owner, and it would otherwise be subject to its own policy (recursion). The real
-- boundary is the role split — pm_app owns nothing and has NOBYPASSRLS.

CREATE SCHEMA IF NOT EXISTS app;

REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO pm_app;

-- Fail-closed: an unset or empty GUC yields NULL, which matches no rows.
CREATE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE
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
SET search_path = pg_catalog, public
AS $$
  SELECT m.organization_id
  FROM public.memberships m
  WHERE m.user_id = app.current_user_id()
$$;

REVOKE ALL ON FUNCTION app.current_org_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_org_ids() TO pm_app;

-- Creating an organization and its first owner is the one legitimate bootstrap path.
-- There is no INSERT policy on organizations or memberships, so tenants cannot mint rows;
-- this definer function owns the whole transition and takes the owner from the GUC.
CREATE FUNCTION app.create_organization(p_name text, p_slug text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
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

-- Read/update/delete only: no INSERT policy, so only app.create_organization() can create a
-- tenant (and it always creates the owner membership in the same transaction).
CREATE POLICY organizations_select ON organizations FOR SELECT
  USING (id IN (SELECT app.current_org_ids()));
CREATE POLICY organizations_update ON organizations FOR UPDATE
  USING (id IN (SELECT app.current_org_ids()))
  WITH CHECK (id IN (SELECT app.current_org_ids()));
CREATE POLICY organizations_delete ON organizations FOR DELETE
  USING (id IN (SELECT app.current_org_ids()));

-- Teammates are visible; other tenants' users are not.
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

-- Membership rows of every org the caller belongs to: needed for member lists and assignees.
CREATE POLICY memberships_tenant ON memberships FOR ALL
  USING (organization_id IN (SELECT app.current_org_ids()))
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));

CREATE POLICY organization_settings_tenant ON organization_settings FOR ALL
  USING (organization_id IN (SELECT app.current_org_ids()))
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));

CREATE POLICY projects_tenant ON projects FOR ALL
  USING (organization_id IN (SELECT app.current_org_ids()))
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));

CREATE POLICY project_statuses_tenant ON project_statuses FOR ALL
  USING (organization_id IN (SELECT app.current_org_ids()))
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));

CREATE POLICY tasks_tenant ON tasks FOR ALL
  USING (organization_id IN (SELECT app.current_org_ids()))
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));

CREATE POLICY labels_tenant ON labels FOR ALL
  USING (organization_id IN (SELECT app.current_org_ids()))
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));

CREATE POLICY task_labels_tenant ON task_labels FOR ALL
  USING (organization_id IN (SELECT app.current_org_ids()))
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));

CREATE POLICY comments_tenant ON comments FOR ALL
  USING (organization_id IN (SELECT app.current_org_ids()))
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));

CREATE POLICY invitations_tenant ON invitations FOR ALL
  USING (organization_id IN (SELECT app.current_org_ids()))
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));

-- Activity is append-only from the app's point of view: reads and inserts, no update/delete.
CREATE POLICY activity_select ON activity_log FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY activity_insert ON activity_log FOR INSERT
  WITH CHECK (organization_id IN (SELECT app.current_org_ids()));
