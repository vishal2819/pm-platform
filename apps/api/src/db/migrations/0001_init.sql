-- 0001_init.sql — core schema.
--
-- Conventions in this file:
--   * every tenant table carries organization_id;
--   * composite foreign keys pin children to the same tenant *and* the same parent
--     (a task cannot reference a status from another project or organization);
--   * text ranks use COLLATE "C" so ordering does not depend on the database locale;
--   * partial indexes exclude soft-deleted rows, so tombstones cost nothing to skip.

CREATE EXTENSION IF NOT EXISTS citext;
-- Trigram index for case-insensitive title search. The API escapes `%` and `_` and caps
-- the term at 100 characters; the index keeps a 2+ character prefix from scanning the table.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TYPE membership_role AS ENUM ('owner', 'admin', 'member', 'viewer');
CREATE TYPE status_category AS ENUM ('backlog', 'unstarted', 'started', 'completed', 'canceled');
CREATE TYPE invitation_state AS ENUM ('pending', 'accepted', 'revoked', 'expired');

-- Application-owned functions (identity helpers, invariants). The schema is created here
-- because triggers in this file use it; policies are added in 0002.
CREATE SCHEMA app;

-- ---------------------------------------------------------------------------
-- Organizations, users, memberships
-- ---------------------------------------------------------------------------

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  slug citext NOT NULL UNIQUE CHECK (
    slug::text = lower(slug::text)
    AND slug::text ~ '^[a-z0-9][a-z0-9-]{1,62}$'
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE organizations IS 'Tenant root. Every other tenant table points here via organization_id.';

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  email citext NOT NULL UNIQUE CHECK (
    email::text ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ),
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 120),
  timezone text NOT NULL DEFAULT 'UTC' CHECK (char_length(btrim(timezone)) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE users IS 'Global identity. Visibility is limited to shared organizations by RLS.';

CREATE TABLE memberships (
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role membership_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);

-- Supports app.current_org_ids() as an index-only scan on every policy evaluation.
CREATE INDEX memberships_user_org_idx ON memberships (user_id, organization_id);

-- Invitations are the only way a new person joins an organization. Keeping the email here
-- instead of looking it up in users means inviteMember returns the same shape whether or not
-- an account exists, so the mutation cannot be used to enumerate users.
CREATE TABLE invitations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  email citext NOT NULL CHECK (
    email::text ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ),
  role membership_role NOT NULL CHECK (role <> 'owner'),
  invited_by uuid REFERENCES users (id) ON DELETE SET NULL,
  -- SHA-256 of a random token; the raw token is only ever sent to the invitee.
  token_hash text NOT NULL UNIQUE,
  state invitation_state NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One live invitation per email per organization; re-inviting rotates the token instead.
CREATE UNIQUE INDEX invitations_pending_uq ON invitations (organization_id, email)
  WHERE state = 'pending';
CREATE INDEX invitations_email_idx ON invitations (email);

CREATE TABLE organization_settings (
  organization_id uuid PRIMARY KEY REFERENCES organizations (id) ON DELETE CASCADE,
  timezone text NOT NULL DEFAULT 'UTC' CHECK (char_length(btrim(timezone)) BETWEEN 1 AND 64),
  week_start smallint NOT NULL DEFAULT 1 CHECK (week_start BETWEEN 0 AND 6),
  board_page_size integer NOT NULL DEFAULT 50 CHECK (board_page_size BETWEEN 10 AND 100),
  members_can_invite boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Projects and per-project statuses
-- ---------------------------------------------------------------------------

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  key citext NOT NULL CHECK (key::text ~ '^[A-Z]{2,6}$'),
  description text CHECK (char_length(description) <= 5000),
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- FK target for children that must stay inside this organization.
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, key)
);

CREATE TABLE project_statuses (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  category status_category NOT NULL,
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- FK targets: by project (tenant + parent) and by (project, status) for tasks.
  UNIQUE (organization_id, project_id, id),
  -- Deferrable so a reorder can swap two values inside one transaction.
  CONSTRAINT project_statuses_sort_order_uq UNIQUE (organization_id, project_id, sort_order)
    DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id)
    ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Tasks
-- ---------------------------------------------------------------------------

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  status_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 500),
  description text CHECK (char_length(description) <= 20000),
  -- 0 none, 1 low, 2 medium, 3 high, 4 urgent. Smallint keeps the index narrow and lets the
  -- API expose an enum without a database type migration when a value is added.
  priority smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 4),
  assignee_id uuid,
  due_date date,
  -- Base62 fractional index. COLLATE "C" makes ordering byte-wise and locale-independent.
  position text COLLATE "C" NOT NULL CHECK (position ~ '^[0-9A-Za-z]{1,64}$'),
  -- Optimistic concurrency token for moveTask/updateTask: the service writes
  -- `WHERE id = $1 AND version = $expected`; zero rows means CONFLICT, not a silent overwrite.
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  completed_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id)
    ON DELETE CASCADE,
  -- Status must belong to this project and therefore this tenant.
  FOREIGN KEY (organization_id, project_id, status_id)
    REFERENCES project_statuses (organization_id, project_id, id) ON DELETE RESTRICT,
  -- Assignee must be a member of this tenant; leaving the org unassigns their tasks.
  FOREIGN KEY (organization_id, assignee_id) REFERENCES memberships (organization_id, user_id)
    ON DELETE SET NULL
);

COMMENT ON COLUMN tasks.position IS 'Fractional index (base62). One row moves on drag-and-drop.';
COMMENT ON COLUMN tasks.priority IS '0 none, 1 low, 2 medium, 3 high, 4 urgent.';

-- A duplicate rank inside a column is a bug, not a tie.
CREATE UNIQUE INDEX tasks_column_position_uq ON tasks (project_id, status_id, position)
  WHERE deleted_at IS NULL;

-- Board page: tenant filter, column filter, keyset order (position, id), index-only id.
CREATE INDEX tasks_board_idx ON tasks (organization_id, project_id, status_id, position, id)
  WHERE deleted_at IS NULL;

-- "My tasks" and "overdue assigned to me": tenant + assignee, sorted by due date.
CREATE INDEX tasks_assignee_due_idx ON tasks (organization_id, assignee_id, due_date)
  WHERE deleted_at IS NULL AND assignee_id IS NOT NULL;

-- taskSummary: one covering scan per project instead of four passes.
CREATE INDEX tasks_summary_idx ON tasks (organization_id, project_id)
  INCLUDE (status_id, priority, assignee_id, due_date)
  WHERE deleted_at IS NULL;

-- Case-insensitive title search (`title ILIKE '%term%'`) without a full scan. Trigram works
-- for infix matches; the API escapes %/_ and caps the term so the pattern stays selective.
CREATE INDEX tasks_title_trgm_idx ON tasks USING gin (title gin_trgm_ops)
  WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Labels
-- ---------------------------------------------------------------------------

CREATE TABLE labels (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  name citext NOT NULL CHECK (char_length(btrim(name::text)) BETWEEN 1 AND 60),
  color text NOT NULL DEFAULT '#6B7280' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);

CREATE TABLE task_labels (
  organization_id uuid NOT NULL,
  task_id uuid NOT NULL,
  label_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, label_id),
  -- Both composite FKs make a cross-tenant label attachment impossible at the DB level.
  FOREIGN KEY (organization_id, task_id) REFERENCES tasks (organization_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (organization_id, label_id) REFERENCES labels (organization_id, id)
    ON DELETE CASCADE
);

-- Reverse lookup for "tasks with this label" (future filter).
CREATE INDEX task_labels_label_idx ON task_labels (organization_id, label_id);

-- ---------------------------------------------------------------------------
-- Comments and activity
-- ---------------------------------------------------------------------------

CREATE TABLE comments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL,
  task_id uuid NOT NULL,
  author_id uuid REFERENCES users (id) ON DELETE SET NULL,
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 10000),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, task_id) REFERENCES tasks (organization_id, id)
    ON DELETE CASCADE
);

-- Task comment feed, newest first, keyset on (created_at, id).
CREATE INDEX comments_task_idx ON comments (organization_id, task_id, created_at, id)
  WHERE deleted_at IS NULL;

CREATE TABLE activity_log (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL,
  -- Nullable on purpose: deleting a task must not erase its audit trail. The composite FK
  -- sets only task_id to NULL (Postgres column-list form), keeping the tenant on the row.
  task_id uuid,
  actor_id uuid REFERENCES users (id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action ~ '^[a-z]+(\.[a-z_]+)+$'),
  field text CHECK (field IS NULL OR field ~ '^[a-z][a-z0-9_]*$'),
  old_value jsonb,
  new_value jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, task_id) REFERENCES tasks (organization_id, id)
    ON DELETE SET NULL (task_id)
);

-- Task activity feed, newest first, keyset on (created_at, id).
CREATE INDEX activity_task_idx ON activity_log (organization_id, task_id, created_at DESC, id DESC);

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------

CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER organizations_set_updated_at BEFORE UPDATE ON organizations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER memberships_set_updated_at BEFORE UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER organization_settings_set_updated_at BEFORE UPDATE ON organization_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER projects_set_updated_at BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER project_statuses_set_updated_at BEFORE UPDATE ON project_statuses
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER tasks_set_updated_at BEFORE UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER comments_set_updated_at BEFORE UPDATE ON comments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER invitations_set_updated_at BEFORE UPDATE ON invitations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Invariants the service layer must never be able to bypass
-- ---------------------------------------------------------------------------

-- Bumps the optimistic-concurrency token on every task update. The service still compares
-- `version` in its WHERE clause, so a stale write affects zero rows and surfaces as CONFLICT.
CREATE FUNCTION app.bump_version() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  NEW.version = OLD.version + 1;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tasks_bump_version BEFORE UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();

-- An organization must always keep at least one owner. `FOR UPDATE` on the organization row
-- serialises concurrent demotions/removals, so two admins cannot each remove "the other" and
-- leave zero owners. SECURITY DEFINER keeps the count independent of the caller's RLS view.
CREATE FUNCTION app.enforce_last_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (TG_OP = 'DELETE' AND OLD.role = 'owner')
     OR (TG_OP = 'UPDATE' AND OLD.role = 'owner' AND NEW.role <> 'owner') THEN
    PERFORM 1 FROM public.organizations WHERE id = OLD.organization_id FOR UPDATE;

    IF NOT EXISTS (
      SELECT 1 FROM public.memberships
      WHERE organization_id = OLD.organization_id
        AND role = 'owner'
        AND user_id <> OLD.user_id
    ) THEN
      RAISE EXCEPTION 'organization % must keep at least one owner', OLD.organization_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER memberships_last_owner BEFORE UPDATE OR DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION app.enforce_last_owner();
