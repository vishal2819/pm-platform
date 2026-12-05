-- GENERATED FILE - do not edit by hand.
-- Source of truth: apps/api/src/db/migrations/*.sql
-- Regenerate: npm run schema:export   |   Verify: npm run schema:check
--
-- PostgreSQL database dump
--

-- Dumped from database version 18.7
-- Dumped by pg_dump version 18.7

--
-- Name: app; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA app;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

-- *not* creating schema, since initdb creates it

--
-- Name: citext; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;

--
-- Name: EXTENSION citext; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION citext IS 'data type for case-insensitive character strings';

--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

--
-- Name: EXTENSION pg_trgm; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';

--
-- Name: invitation_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.invitation_state AS ENUM (
    'pending',
    'accepted',
    'revoked',
    'expired'
);

--
-- Name: membership_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.membership_role AS ENUM (
    'owner',
    'admin',
    'member',
    'viewer'
);

--
-- Name: status_category; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.status_category AS ENUM (
    'backlog',
    'unstarted',
    'started',
    'completed',
    'canceled'
);

--
-- Name: bump_version(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.bump_version() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  NEW.version = OLD.version + 1;
  RETURN NEW;
END;
$$;

--
-- Name: can_admin(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_admin(p_organization_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT app.member_role(p_organization_id) IN ('owner', 'admin')
$$;

--
-- Name: can_write(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_write(p_organization_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT app.member_role(p_organization_id) IN ('owner', 'admin', 'member')
$$;

--
-- Name: create_organization(text, text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.create_organization(p_name text, p_slug text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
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

--
-- Name: current_org_ids(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.current_org_ids() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER ROWS 10
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT m.organization_id
  FROM public.memberships m
  WHERE m.user_id = app.current_user_id()
$$;

--
-- Name: current_user_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.current_user_id() RETURNS uuid
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT nullif(current_setting('app.current_user_id', true), '')::uuid
$$;

--
-- Name: enforce_last_owner(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.enforce_last_owner() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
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

--
-- Name: is_owner(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_owner(p_organization_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT app.member_role(p_organization_id) = 'owner'
$$;

--
-- Name: member_role(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.member_role(p_organization_id uuid) RETURNS public.membership_role
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT m.role
  FROM public.memberships m
  WHERE m.organization_id = p_organization_id
    AND m.user_id = app.current_user_id()
$$;

--
-- Name: org_today(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.org_today(p_organization_id uuid) RETURNS date
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT (now() AT TIME ZONE COALESCE(
    (SELECT timezone FROM public.organization_settings
     WHERE organization_id = p_organization_id),
    'UTC'
  ))::date
$$;

--
-- Name: FUNCTION org_today(p_organization_id uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.org_today(p_organization_id uuid) IS 'Returns the current calendar date in the organization''s timezone. Used for overdue calculations so all members of an org agree on "today" regardless of server timezone.';

--
-- Name: set_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

--
-- Name: activity_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.activity_log (
    id uuid DEFAULT uuidv7() NOT NULL,
    organization_id uuid NOT NULL,
    task_id uuid,
    actor_id uuid,
    action text NOT NULL,
    field text,
    old_value jsonb,
    new_value jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT activity_log_action_check CHECK ((action ~ '^[a-z]+(\.[a-z_]+)+$'::text)),
    CONSTRAINT activity_log_field_check CHECK (((field IS NULL) OR (field ~ '^[a-z][a-z0-9_]*$'::text)))
);

--
-- Name: comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.comments (
    id uuid DEFAULT uuidv7() NOT NULL,
    organization_id uuid NOT NULL,
    task_id uuid NOT NULL,
    author_id uuid,
    body text NOT NULL,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT comments_body_check CHECK (((char_length(btrim(body)) >= 1) AND (char_length(btrim(body)) <= 10000)))
);

--
-- Name: invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invitations (
    id uuid DEFAULT uuidv7() NOT NULL,
    organization_id uuid NOT NULL,
    email public.citext NOT NULL,
    role public.membership_role NOT NULL,
    invited_by uuid,
    token_hash text NOT NULL,
    state public.invitation_state DEFAULT 'pending'::public.invitation_state NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invitations_email_check CHECK (((email)::text ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'::text)),
    CONSTRAINT invitations_role_check CHECK ((role <> 'owner'::public.membership_role))
);

--
-- Name: labels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.labels (
    id uuid DEFAULT uuidv7() NOT NULL,
    organization_id uuid NOT NULL,
    name public.citext NOT NULL,
    color text DEFAULT '#6B7280'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT labels_color_check CHECK ((color ~ '^#[0-9A-Fa-f]{6}$'::text)),
    CONSTRAINT labels_name_check CHECK (((char_length(btrim((name)::text)) >= 1) AND (char_length(btrim((name)::text)) <= 60)))
);

--
-- Name: memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.memberships (
    organization_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role public.membership_role NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: organization_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organization_settings (
    organization_id uuid NOT NULL,
    timezone text DEFAULT 'UTC'::text NOT NULL,
    week_start smallint DEFAULT 1 NOT NULL,
    board_page_size integer DEFAULT 50 NOT NULL,
    members_can_invite boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT organization_settings_board_page_size_check CHECK (((board_page_size >= 10) AND (board_page_size <= 100))),
    CONSTRAINT organization_settings_timezone_check CHECK (((char_length(btrim(timezone)) >= 1) AND (char_length(btrim(timezone)) <= 64))),
    CONSTRAINT organization_settings_week_start_check CHECK (((week_start >= 0) AND (week_start <= 6)))
);

--
-- Name: organizations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organizations (
    id uuid DEFAULT uuidv7() NOT NULL,
    name text NOT NULL,
    slug public.citext NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT organizations_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 120))),
    CONSTRAINT organizations_slug_check CHECK ((((slug)::text = lower((slug)::text)) AND ((slug)::text ~ '^[a-z0-9][a-z0-9-]{1,62}$'::text)))
);

--
-- Name: TABLE organizations; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.organizations IS 'Tenant root. Every other tenant table points here via organization_id.';

--
-- Name: project_statuses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_statuses (
    id uuid DEFAULT uuidv7() NOT NULL,
    organization_id uuid NOT NULL,
    project_id uuid NOT NULL,
    name text NOT NULL,
    category public.status_category NOT NULL,
    sort_order integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_statuses_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 60))),
    CONSTRAINT project_statuses_sort_order_check CHECK ((sort_order >= 0))
);

--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id uuid DEFAULT uuidv7() NOT NULL,
    organization_id uuid NOT NULL,
    name text NOT NULL,
    key public.citext NOT NULL,
    description text,
    created_by uuid,
    archived_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT projects_description_check CHECK ((char_length(description) <= 5000)),
    CONSTRAINT projects_key_check CHECK (((key)::text ~ '^[A-Z]{2,6}$'::text)),
    CONSTRAINT projects_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 120)))
);

--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    filename text NOT NULL,
    checksum text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: task_labels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.task_labels (
    organization_id uuid NOT NULL,
    task_id uuid NOT NULL,
    label_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tasks (
    id uuid DEFAULT uuidv7() NOT NULL,
    organization_id uuid NOT NULL,
    project_id uuid NOT NULL,
    status_id uuid NOT NULL,
    title text NOT NULL,
    description text,
    priority smallint DEFAULT 0 NOT NULL,
    assignee_id uuid,
    due_date date,
    "position" text NOT NULL COLLATE pg_catalog."C",
    version integer DEFAULT 1 NOT NULL,
    created_by uuid,
    completed_at timestamp with time zone,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tasks_description_check CHECK ((char_length(description) <= 20000)),
    CONSTRAINT tasks_position_check CHECK (("position" ~ '^[0-9A-Za-z]{1,64}$'::text)),
    CONSTRAINT tasks_priority_check CHECK (((priority >= 0) AND (priority <= 4))),
    CONSTRAINT tasks_title_check CHECK (((char_length(btrim(title)) >= 1) AND (char_length(btrim(title)) <= 500))),
    CONSTRAINT tasks_version_check CHECK ((version >= 1))
);

--
-- Name: COLUMN tasks.priority; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.tasks.priority IS '0 none, 1 low, 2 medium, 3 high, 4 urgent.';

--
-- Name: COLUMN tasks."position"; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.tasks."position" IS 'Fractional index (base62). One row moves on drag-and-drop.';

--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT uuidv7() NOT NULL,
    email public.citext NOT NULL,
    display_name text NOT NULL,
    timezone text DEFAULT 'UTC'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT users_display_name_check CHECK (((char_length(btrim(display_name)) >= 1) AND (char_length(btrim(display_name)) <= 120))),
    CONSTRAINT users_email_check CHECK (((email)::text ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'::text)),
    CONSTRAINT users_timezone_check CHECK (((char_length(btrim(timezone)) >= 1) AND (char_length(btrim(timezone)) <= 64)))
);

--
-- Name: TABLE users; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.users IS 'Global identity. Visibility is limited to shared organizations by RLS.';

--
-- Name: activity_log activity_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_log
    ADD CONSTRAINT activity_log_pkey PRIMARY KEY (id);

--
-- Name: comments comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_pkey PRIMARY KEY (id);

--
-- Name: invitations invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_pkey PRIMARY KEY (id);

--
-- Name: invitations invitations_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_token_hash_key UNIQUE (token_hash);

--
-- Name: labels labels_organization_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.labels
    ADD CONSTRAINT labels_organization_id_id_key UNIQUE (organization_id, id);

--
-- Name: labels labels_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.labels
    ADD CONSTRAINT labels_organization_id_name_key UNIQUE (organization_id, name);

--
-- Name: labels labels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.labels
    ADD CONSTRAINT labels_pkey PRIMARY KEY (id);

--
-- Name: memberships memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_pkey PRIMARY KEY (organization_id, user_id);

--
-- Name: organization_settings organization_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_settings
    ADD CONSTRAINT organization_settings_pkey PRIMARY KEY (organization_id);

--
-- Name: organizations organizations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);

--
-- Name: organizations organizations_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_slug_key UNIQUE (slug);

--
-- Name: project_statuses project_statuses_organization_id_project_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_statuses
    ADD CONSTRAINT project_statuses_organization_id_project_id_id_key UNIQUE (organization_id, project_id, id);

--
-- Name: project_statuses project_statuses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_statuses
    ADD CONSTRAINT project_statuses_pkey PRIMARY KEY (id);

--
-- Name: project_statuses project_statuses_sort_order_uq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_statuses
    ADD CONSTRAINT project_statuses_sort_order_uq UNIQUE (organization_id, project_id, sort_order) DEFERRABLE;

--
-- Name: projects projects_organization_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_organization_id_id_key UNIQUE (organization_id, id);

--
-- Name: projects projects_organization_id_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_organization_id_key_key UNIQUE (organization_id, key);

--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);

--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (filename);

--
-- Name: task_labels task_labels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.task_labels
    ADD CONSTRAINT task_labels_pkey PRIMARY KEY (task_id, label_id);

--
-- Name: tasks tasks_organization_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT tasks_organization_id_id_key UNIQUE (organization_id, id);

--
-- Name: tasks tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT tasks_pkey PRIMARY KEY (id);

--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);

--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

--
-- Name: activity_task_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX activity_task_idx ON public.activity_log USING btree (organization_id, task_id, created_at DESC, id DESC);

--
-- Name: comments_task_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX comments_task_idx ON public.comments USING btree (organization_id, task_id, created_at, id) WHERE (deleted_at IS NULL);

--
-- Name: invitations_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitations_email_idx ON public.invitations USING btree (email);

--
-- Name: invitations_pending_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX invitations_pending_uq ON public.invitations USING btree (organization_id, email) WHERE (state = 'pending'::public.invitation_state);

--
-- Name: memberships_user_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX memberships_user_org_idx ON public.memberships USING btree (user_id, organization_id);

--
-- Name: task_labels_label_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX task_labels_label_idx ON public.task_labels USING btree (organization_id, label_id);

--
-- Name: tasks_assignee_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_assignee_due_idx ON public.tasks USING btree (organization_id, assignee_id, due_date) WHERE ((deleted_at IS NULL) AND (assignee_id IS NOT NULL) AND (completed_at IS NULL));

--
-- Name: INDEX tasks_assignee_due_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.tasks_assignee_due_idx IS '"My overdue" and per-assignee overdue counts. Partial condition excludes deleted, unassigned, and completed tasks; the query adds the org-specific today boundary via app.org_today().';

--
-- Name: tasks_column_position_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tasks_column_position_uq ON public.tasks USING btree (project_id, status_id, "position") WHERE (deleted_at IS NULL);

--
-- Name: INDEX tasks_column_position_uq; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.tasks_column_position_uq IS 'Rank uniqueness per column and keyset board pagination. COLLATE "C" is declared explicitly so the invariant is visible in the DDL and the index can answer ORDER BY position COLLATE "C" without an additional sort step.';

--
-- Name: tasks_summary_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_summary_idx ON public.tasks USING btree (organization_id, project_id) INCLUDE (status_id, priority, assignee_id, due_date) WHERE (deleted_at IS NULL);

--
-- Name: tasks_title_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_title_trgm_idx ON public.tasks USING gin (title public.gin_trgm_ops) WHERE (deleted_at IS NULL);

--
-- Name: comments comments_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER comments_set_updated_at BEFORE UPDATE ON public.comments FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

--
-- Name: invitations invitations_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER invitations_set_updated_at BEFORE UPDATE ON public.invitations FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

--
-- Name: memberships memberships_last_owner; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER memberships_last_owner BEFORE DELETE OR UPDATE ON public.memberships FOR EACH ROW EXECUTE FUNCTION app.enforce_last_owner();

--
-- Name: memberships memberships_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER memberships_set_updated_at BEFORE UPDATE ON public.memberships FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

--
-- Name: organization_settings organization_settings_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER organization_settings_set_updated_at BEFORE UPDATE ON public.organization_settings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

--
-- Name: organizations organizations_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER organizations_set_updated_at BEFORE UPDATE ON public.organizations FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

--
-- Name: project_statuses project_statuses_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER project_statuses_set_updated_at BEFORE UPDATE ON public.project_statuses FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

--
-- Name: projects projects_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER projects_set_updated_at BEFORE UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

--
-- Name: tasks tasks_bump_version; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER tasks_bump_version BEFORE UPDATE ON public.tasks FOR EACH ROW EXECUTE FUNCTION app.bump_version();

--
-- Name: tasks tasks_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER tasks_set_updated_at BEFORE UPDATE ON public.tasks FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

--
-- Name: users users_set_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

--
-- Name: activity_log activity_log_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_log
    ADD CONSTRAINT activity_log_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: activity_log activity_log_organization_id_task_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_log
    ADD CONSTRAINT activity_log_organization_id_task_id_fkey FOREIGN KEY (organization_id, task_id) REFERENCES public.tasks(organization_id, id) ON DELETE SET NULL (task_id);

--
-- Name: comments comments_author_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: comments comments_organization_id_task_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_organization_id_task_id_fkey FOREIGN KEY (organization_id, task_id) REFERENCES public.tasks(organization_id, id) ON DELETE CASCADE;

--
-- Name: invitations invitations_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: invitations invitations_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: labels labels_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.labels
    ADD CONSTRAINT labels_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: memberships memberships_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: memberships memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.memberships
    ADD CONSTRAINT memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: organization_settings organization_settings_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_settings
    ADD CONSTRAINT organization_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: project_statuses project_statuses_organization_id_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_statuses
    ADD CONSTRAINT project_statuses_organization_id_project_id_fkey FOREIGN KEY (organization_id, project_id) REFERENCES public.projects(organization_id, id) ON DELETE CASCADE;

--
-- Name: projects projects_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: projects projects_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

--
-- Name: task_labels task_labels_organization_id_label_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.task_labels
    ADD CONSTRAINT task_labels_organization_id_label_id_fkey FOREIGN KEY (organization_id, label_id) REFERENCES public.labels(organization_id, id) ON DELETE CASCADE;

--
-- Name: task_labels task_labels_organization_id_task_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.task_labels
    ADD CONSTRAINT task_labels_organization_id_task_id_fkey FOREIGN KEY (organization_id, task_id) REFERENCES public.tasks(organization_id, id) ON DELETE CASCADE;

--
-- Name: tasks tasks_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT tasks_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: tasks tasks_organization_id_assignee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT tasks_organization_id_assignee_id_fkey FOREIGN KEY (organization_id, assignee_id) REFERENCES public.memberships(organization_id, user_id) ON DELETE SET NULL;

--
-- Name: tasks tasks_organization_id_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT tasks_organization_id_project_id_fkey FOREIGN KEY (organization_id, project_id) REFERENCES public.projects(organization_id, id) ON DELETE CASCADE;

--
-- Name: tasks tasks_organization_id_project_id_status_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT tasks_organization_id_project_id_status_id_fkey FOREIGN KEY (organization_id, project_id, status_id) REFERENCES public.project_statuses(organization_id, project_id, id) ON DELETE RESTRICT;

--
-- Name: activity_log activity_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY activity_insert ON public.activity_log FOR INSERT WITH CHECK ((app.can_write(organization_id) AND ((actor_id IS NULL) OR (actor_id = app.current_user_id()))));

--
-- Name: activity_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.activity_log ENABLE ROW LEVEL SECURITY;

--
-- Name: activity_log activity_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY activity_select ON public.activity_log FOR SELECT USING ((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: comments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;

--
-- Name: comments comments_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY comments_delete ON public.comments FOR DELETE USING (((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)) AND ((author_id = app.current_user_id()) OR app.can_admin(organization_id))));

--
-- Name: comments comments_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY comments_insert ON public.comments FOR INSERT WITH CHECK ((app.can_write(organization_id) AND (author_id = app.current_user_id())));

--
-- Name: comments comments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY comments_select ON public.comments FOR SELECT USING ((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: comments comments_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY comments_update ON public.comments FOR UPDATE USING (((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)) AND ((author_id = app.current_user_id()) OR app.can_admin(organization_id)))) WITH CHECK ((app.can_write(organization_id) AND ((author_id = app.current_user_id()) OR app.can_admin(organization_id))));

--
-- Name: invitations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;

--
-- Name: invitations invitations_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitations_delete ON public.invitations FOR DELETE USING (app.can_admin(organization_id));

--
-- Name: invitations invitations_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitations_insert ON public.invitations FOR INSERT WITH CHECK (app.can_admin(organization_id));

--
-- Name: invitations invitations_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitations_select ON public.invitations FOR SELECT USING (app.can_admin(organization_id));

--
-- Name: invitations invitations_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitations_update ON public.invitations FOR UPDATE USING (app.can_admin(organization_id)) WITH CHECK (app.can_admin(organization_id));

--
-- Name: labels; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.labels ENABLE ROW LEVEL SECURITY;

--
-- Name: labels labels_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY labels_delete ON public.labels FOR DELETE USING (app.can_admin(organization_id));

--
-- Name: labels labels_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY labels_insert ON public.labels FOR INSERT WITH CHECK (app.can_admin(organization_id));

--
-- Name: labels labels_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY labels_select ON public.labels FOR SELECT USING ((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: labels labels_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY labels_update ON public.labels FOR UPDATE USING (app.can_admin(organization_id)) WITH CHECK (app.can_admin(organization_id));

--
-- Name: memberships; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;

--
-- Name: memberships memberships_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY memberships_delete ON public.memberships FOR DELETE USING ((app.can_admin(organization_id) AND ((role <> 'owner'::public.membership_role) OR app.is_owner(organization_id))));

--
-- Name: memberships memberships_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY memberships_insert ON public.memberships FOR INSERT WITH CHECK ((app.can_admin(organization_id) AND ((role <> 'owner'::public.membership_role) OR app.is_owner(organization_id))));

--
-- Name: memberships memberships_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY memberships_select ON public.memberships FOR SELECT USING ((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: memberships memberships_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY memberships_update ON public.memberships FOR UPDATE USING ((app.can_admin(organization_id) AND ((role <> 'owner'::public.membership_role) OR app.is_owner(organization_id)))) WITH CHECK ((app.can_admin(organization_id) AND ((role <> 'owner'::public.membership_role) OR app.is_owner(organization_id))));

--
-- Name: organization_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.organization_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: organization_settings organization_settings_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY organization_settings_select ON public.organization_settings FOR SELECT USING ((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: organization_settings organization_settings_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY organization_settings_update ON public.organization_settings FOR UPDATE USING (app.can_admin(organization_id)) WITH CHECK (app.can_admin(organization_id));

--
-- Name: organizations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;

--
-- Name: organizations organizations_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY organizations_select ON public.organizations FOR SELECT USING ((id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: organizations organizations_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY organizations_update ON public.organizations FOR UPDATE USING (app.can_admin(id)) WITH CHECK (app.can_admin(id));

--
-- Name: project_statuses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.project_statuses ENABLE ROW LEVEL SECURITY;

--
-- Name: project_statuses project_statuses_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY project_statuses_delete ON public.project_statuses FOR DELETE USING (app.can_admin(organization_id));

--
-- Name: project_statuses project_statuses_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY project_statuses_insert ON public.project_statuses FOR INSERT WITH CHECK (app.can_admin(organization_id));

--
-- Name: project_statuses project_statuses_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY project_statuses_select ON public.project_statuses FOR SELECT USING ((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: project_statuses project_statuses_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY project_statuses_update ON public.project_statuses FOR UPDATE USING (app.can_admin(organization_id)) WITH CHECK (app.can_admin(organization_id));

--
-- Name: projects; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;

--
-- Name: projects projects_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY projects_delete ON public.projects FOR DELETE USING (app.can_admin(organization_id));

--
-- Name: projects projects_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY projects_insert ON public.projects FOR INSERT WITH CHECK (app.can_admin(organization_id));

--
-- Name: projects projects_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY projects_select ON public.projects FOR SELECT USING ((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: projects projects_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY projects_update ON public.projects FOR UPDATE USING (app.can_admin(organization_id)) WITH CHECK (app.can_admin(organization_id));

--
-- Name: task_labels; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.task_labels ENABLE ROW LEVEL SECURITY;

--
-- Name: task_labels task_labels_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY task_labels_delete ON public.task_labels FOR DELETE USING (app.can_write(organization_id));

--
-- Name: task_labels task_labels_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY task_labels_insert ON public.task_labels FOR INSERT WITH CHECK (app.can_write(organization_id));

--
-- Name: task_labels task_labels_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY task_labels_select ON public.task_labels FOR SELECT USING ((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: tasks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;

--
-- Name: tasks tasks_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tasks_delete ON public.tasks FOR DELETE USING (app.can_write(organization_id));

--
-- Name: tasks tasks_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tasks_insert ON public.tasks FOR INSERT WITH CHECK (app.can_write(organization_id));

--
-- Name: tasks tasks_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tasks_select ON public.tasks FOR SELECT USING ((organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)));

--
-- Name: tasks tasks_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tasks_update ON public.tasks FOR UPDATE USING (app.can_write(organization_id)) WITH CHECK (app.can_write(organization_id));

--
-- Name: users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

--
-- Name: users users_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY users_select ON public.users FOR SELECT USING (((id = app.current_user_id()) OR (EXISTS ( SELECT 1
   FROM public.memberships m
  WHERE ((m.user_id = users.id) AND (m.organization_id IN ( SELECT app.current_org_ids() AS current_org_ids)))))));

--
-- Name: users users_update_self; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY users_update_self ON public.users FOR UPDATE USING ((id = app.current_user_id())) WITH CHECK ((id = app.current_user_id()));

--
-- Name: SCHEMA app; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA app TO pm_app;

--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO pm_app;

--
-- Name: FUNCTION can_admin(p_organization_id uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_admin(p_organization_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_admin(p_organization_id uuid) TO pm_app;

--
-- Name: FUNCTION can_write(p_organization_id uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_write(p_organization_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_write(p_organization_id uuid) TO pm_app;

--
-- Name: FUNCTION create_organization(p_name text, p_slug text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.create_organization(p_name text, p_slug text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.create_organization(p_name text, p_slug text) TO pm_app;

--
-- Name: FUNCTION current_org_ids(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.current_org_ids() FROM PUBLIC;
GRANT ALL ON FUNCTION app.current_org_ids() TO pm_app;

--
-- Name: FUNCTION current_user_id(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.current_user_id() FROM PUBLIC;
GRANT ALL ON FUNCTION app.current_user_id() TO pm_app;

--
-- Name: FUNCTION is_owner(p_organization_id uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_owner(p_organization_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_owner(p_organization_id uuid) TO pm_app;

--
-- Name: FUNCTION member_role(p_organization_id uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.member_role(p_organization_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.member_role(p_organization_id uuid) TO pm_app;

--
-- Name: FUNCTION org_today(p_organization_id uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.org_today(p_organization_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.org_today(p_organization_id uuid) TO pm_app;

--
-- Name: TABLE activity_log; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.activity_log TO pm_app;

--
-- Name: TABLE comments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.comments TO pm_app;

--
-- Name: TABLE invitations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.invitations TO pm_app;

--
-- Name: TABLE labels; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.labels TO pm_app;

--
-- Name: TABLE memberships; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.memberships TO pm_app;

--
-- Name: TABLE organization_settings; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.organization_settings TO pm_app;

--
-- Name: TABLE organizations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.organizations TO pm_app;

--
-- Name: TABLE project_statuses; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.project_statuses TO pm_app;

--
-- Name: TABLE projects; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.projects TO pm_app;

--
-- Name: TABLE schema_migrations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.schema_migrations TO pm_app;

--
-- Name: TABLE task_labels; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.task_labels TO pm_app;

--
-- Name: TABLE tasks; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.tasks TO pm_app;

--
-- Name: TABLE users; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.users TO pm_app;

--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE pm_owner IN SCHEMA public GRANT SELECT,USAGE ON SEQUENCES TO pm_app;

--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE pm_owner IN SCHEMA public GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO pm_app;

--
-- PostgreSQL database dump complete
--
