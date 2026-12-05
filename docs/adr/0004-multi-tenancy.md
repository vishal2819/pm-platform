# 0004 — Multi-tenancy: shared schema with membership-based RLS

- **Status:** Accepted (Phase 0), **revised in Phase 1** after the first policy design hid teammates
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

500+ organizations share one product. A user can belong to several organizations and must read
across all of them in one query ("my overdue tasks"), while no query may return another
tenant's rows. Users must also see their **teammates** — assignee names, per-assignee counts,
member lists — which the first draft's self-only membership policy made impossible.

Service-layer authorization is still required for role checks: RLS cannot express "a viewer may
not edit a task".

## Options

1. **Shared schema + RLS + service authz** — tenant tables carry `organization_id`; policies
   compare it to the caller's memberships via a `SECURITY DEFINER` helper.
2. **App-layer filtering only** — every query adds `WHERE organization_id = $1`.
3. **Schema per tenant** — one schema per organization, `search_path` per request.
4. **Database per tenant** — one database/cluster per organization.

## Comparison

| Option                | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| --------------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Shared + RLS + helper | 4           | 5        | 4       | 4    | 5        | 3     | **4.30** |
| App-layer only        | 3           | 2        | 5       | 5    | 5        | 4     | 3.70     |
| Schema per tenant     | 4           | 4        | 2       | 4    | 3        | 2     | 3.40     |
| Database per tenant   | 4           | 4        | 2       | 4    | 2        | 2     | 3.30     |

## Decision

**Shared schema, RLS as defense in depth, service-layer authorization as the primary control.**
The API connects as `pm_app`: a login role that owns nothing, is not superuser and has
`NOBYPASSRLS`. Migrations run as `pm_owner`. A boot assertion refuses to start if the runtime
role is superuser, has `rolbypassrls`, or owns a tenant table.

### The viewer helper (not a self-only policy)

`memberships_self` (`user_id = current_user_id`) was rejected: it hides teammates and makes
assignee names and per-assignee counts impossible. Instead one helper answers "which orgs may
this caller see", and **every** tenant policy — including `memberships` and `users` — uses it:

```sql
CREATE FUNCTION app.current_org_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp   -- pg_temp last: it cannot shadow public
ROWS 10                                          -- planner hint: a handful of memberships
AS $$
  SELECT m.organization_id
  FROM public.memberships m
  WHERE m.user_id = app.current_user_id()
$$;
```

Every `SECURITY DEFINER` helper uses that pg_temp-last `search_path` and is owned by
`pm_owner`; `docs/benchmarks/rls-evidence.md` prints the ownership, `prosecdef` and
`proconfig` values. Scalar role helpers use `ROWS 1`.

### Policies are split per command and gated by role

A single `FOR ALL` policy cannot distinguish "a viewer may read" from "a viewer may write".
Each table therefore has one SELECT policy (membership = any member) and per-command write
policies that call `app.can_write(org)`, `app.can_admin(org)` or `app.is_owner(org)`:

```sql
CREATE POLICY memberships_select ON memberships FOR SELECT
  USING (organization_id IN (SELECT app.current_org_ids()));
CREATE POLICY memberships_update ON memberships FOR UPDATE
  USING (app.can_admin(organization_id)
         AND (role <> 'owner' OR app.is_owner(organization_id)))
  WITH CHECK (app.can_admin(organization_id)
         AND (role <> 'owner' OR app.is_owner(organization_id)));
```

The matrix in ADR 0008 maps directly: viewers only ever match SELECT policies; members may
write tasks, task labels, comments and activity; admin+ may write projects, statuses, labels,
settings, memberships and invitations. `organizations` has no DELETE policy for `pm_app` at
all — tenant deletion is an out-of-band operational action. The last-owner trigger in `0001`
backstops the owner-row guard for direct SQL updates and deletes.

Why this is safe and why it does not recurse:

- The function is `SECURITY DEFINER` and owned by the schema owner, so its read of
  `memberships` bypasses that table's policy. Without this it would recurse.
- **RLS is not `FORCE`d.** `FORCE` would subject the owner to policies too, turning the helper
  into a recursive/empty lookup. The security boundary is the role split (`pm_app` owns
  nothing), not `FORCE`. If `FORCE` ever becomes mandatory, the helper must be owned by a
  separate `BYPASSRLS` role — recorded as the upgrade path.
- The function takes no parameters and reads only the caller's GUC, so a caller cannot ask for
  someone else's memberships. `EXECUTE` is revoked from `PUBLIC`.
- Fail-closed: unset GUC → `NULL` → the helper returns no rows → no policies match.

### Creating an organization and its first owner under RLS

There is deliberately **no INSERT policy** on `organizations` or `memberships`, so a tenant
cannot mint rows directly. Bootstrap goes through one definer function that also prevents the
"org with no owner" state:

```sql
CREATE FUNCTION app.create_organization(p_name text, p_slug text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user uuid := app.current_user_id();
  v_org  uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'app.current_user_id is not set' USING ERRCODE = '28000';
  END IF;
  INSERT INTO public.organizations (name, slug) VALUES (p_name, p_slug) RETURNING id INTO v_org;
  INSERT INTO public.memberships (organization_id, user_id, role) VALUES (v_org, v_user, 'owner');
  INSERT INTO public.organization_settings (organization_id) VALUES (v_org);
  RETURN v_org;
END $$;
```

The caller cannot choose the owner: it is always the authenticated user from the GUC. Account
creation (a user with no organization yet) is out of scope; seed data inserts users as
`pm_owner`. A production sign-up would add `app.create_user(...)` with the same pattern.

### Setting the identity without leaking across pooled connections

`SET LOCAL app.current_user_id = $1` is invalid — `SET` does not accept bind parameters. The
repository/transaction helper uses `set_config`, whose third argument makes the setting
transaction-local:

```sql
SELECT set_config('app.current_user_id', $1, true);
```

The call is inside `BEGIN … COMMIT` on a client checked out of the pool. `true` means the
value is reverted at transaction end, so a connection returned to the pool cannot carry one
user's identity into the next request. `set_config(..., false)` (session scope) is forbidden.

### Cost of the helper

- Called once per statement (uncorrelated `IN (SELECT …)`), so cost is independent of the
  tenant row count; it scales with how many orgs the user belongs to.
- Backed by `memberships (user_id, organization_id)`, making it an index-only scan of a
  handful of rows.
- Tenant tables lead their indexes with `organization_id`, so the policy predicate is a usable
  filter rather than a post-filter over the whole table.
- Phase 2 confirms the plan with `EXPLAIN (ANALYZE, BUFFERS)` on the seeded 2,000-task project.

## Consequences

- **Good:** a forgotten `WHERE organization_id` cannot leak rows; teammates are visible; the
  blast radius of an authz bug is "tenant-scoped but over-permissive".
- **Cost:** policies are invisible in application code, so they need their own tests. Phase 1
  ships RLS tests for teammate visibility, cross-tenant reads/writes and unset-GUC behaviour;
  Phase 4 adds GraphQL-level negative tests.
- **Cost:** a policy mistake affects every tenant. Mitigation: one helper, one policy shape.
- **Cost:** `pm_owner` bypasses RLS by ownership. That is required for migrations and the
  definer functions; the boot assertion keeps the API from ever using it.
- **Residual risk:** noisy neighbour — one hot org can degrade the shared cluster.
- **Residual risk:** a membership removed mid-transaction stays visible to that transaction's
  snapshot; role changes apply on the next request.
- **Residual risk:** `memberships` INSERT is tenant-scoped, not role-scoped at the DB. A member
  could add a membership for their own org if they bypassed the service layer; the service
  layer is the role gate, and ADR 0008 documents it.

## When I would revisit this

- `FORCE ROW LEVEL SECURITY` becomes a requirement → move the helper to a dedicated
  `BYPASSRLS` role and keep the same policy shape.
- One org exceeds ~30–40% of cluster load → dedicated schema/database for that org.
- Per-tenant encryption keys or data residency → database-per-tenant or per-region clusters.
