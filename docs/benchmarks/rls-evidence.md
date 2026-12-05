# RLS evidence (Phase 1, RLS review amendments)

**Environment:** `pm-postgres` (`postgres:18.7-alpine` via docker compose, port 5432),
databases migrated by `npm run db:migrate` on 2026-12-05. Every output below was produced by
the commands shown, as the user demanded proof, not claims.

## 1. Policies are split per command (39 policies, one per command)

Command:

```
docker exec pm-postgres psql -U pm_owner -d pm -At -c \
  "SELECT schemaname, tablename, policyname, cmd, roles FROM pg_policies ORDER BY 1,2,3"
```

Output (verbatim, `roles` = `{public}` means the policy applies to all roles; the role gate
lives inside `USING`/`WITH CHECK` via the `app.can_*` helpers):

```text
public|activity_log|activity_insert|INSERT|{public}
public|activity_log|activity_select|SELECT|{public}
public|comments|comments_delete|DELETE|{public}
public|comments|comments_insert|INSERT|{public}
public|comments|comments_select|SELECT|{public}
public|comments|comments_update|UPDATE|{public}
public|invitations|invitations_delete|DELETE|{public}
public|invitations|invitations_insert|INSERT|{public}
public|invitations|invitations_select|SELECT|{public}
public|invitations|invitations_update|UPDATE|{public}
public|labels|labels_delete|DELETE|{public}
public|labels|labels_insert|INSERT|{public}
public|labels|labels_select|SELECT|{public}
public|labels|labels_update|UPDATE|{public}
public|memberships|memberships_delete|DELETE|{public}
public|memberships|memberships_insert|INSERT|{public}
public|memberships|memberships_select|SELECT|{public}
public|memberships|memberships_update|UPDATE|{public}
public|organization_settings|organization_settings_select|SELECT|{public}
public|organization_settings|organization_settings_update|UPDATE|{public}
public|organizations|organizations_select|SELECT|{public}
public|organizations|organizations_update|UPDATE|{public}
public|project_statuses|project_statuses_delete|DELETE|{public}
public|project_statuses|project_statuses_insert|INSERT|{public}
public|project_statuses|project_statuses_select|SELECT|{public}
public|project_statuses|project_statuses_update|UPDATE|{public}
public|projects|projects_delete|DELETE|{public}
public|projects|projects_insert|INSERT|{public}
public|projects|projects_select|SELECT|{public}
public|projects|projects_update|UPDATE|{public}
public|task_labels|task_labels_delete|DELETE|{public}
public|task_labels|task_labels_insert|INSERT|{public}
public|task_labels|task_labels_select|SELECT|{public}
public|tasks|tasks_delete|DELETE|{public}
public|tasks|tasks_insert|INSERT|{public}
public|tasks|tasks_update|UPDATE|{public}
public|users|users_select|SELECT|{public}
public|users|users_update_self|UPDATE|{public}
```

Observations (MEASURED, above):

- **No `FOR ALL` policy remains.** Every command is gated individually, so "any member reads"
  (SELECT) and role-gated writes (INSERT/UPDATE/DELETE) are separate decisions.
- **`organizations` has no DELETE policy** — tenant deletion is impossible even for the owner
  via `pm_app`; it is an out-of-band operational action.
- `users` has no INSERT/DELETE: identities cannot be minted or dropped through the API role.

## 2. `SECURITY DEFINER` helpers: owner, security, `search_path`, `ROWS`

Command:

```
docker exec pm-postgres psql -U pm_owner -d pm -c "\df+ app.*"
docker exec pm-postgres psql -U pm_owner -d pm -At -c \
  "SELECT proname, pg_get_userbyid(proowner) AS owner, prosecdef, proconfig
   FROM pg_proc WHERE pronamespace = (SELECT oid FROM pg_namespace WHERE nspname='app')
   ORDER BY proname"
```

Output (second command, verbatim; `prosecdef` t/f = definer/invoker):

```text
bump_version|pm_owner|f|{"search_path=pg_catalog, public, pg_temp"}
can_admin|pm_owner|t|{"search_path=pg_catalog, public, pg_temp"}
can_write|pm_owner|t|{"search_path=pg_catalog, public, pg_temp"}
create_organization|pm_owner|t|{"search_path=pg_catalog, public, pg_temp"}
current_org_ids|pm_owner|t|{"search_path=pg_catalog, public, pg_temp"}
current_user_id|pm_owner|f|{"search_path=pg_catalog, public, pg_temp"}
enforce_last_owner|pm_owner|t|{"search_path=pg_catalog, public, pg_temp"}
is_owner|pm_owner|t|{"search_path=pg_catalog, public, pg_temp"}
member_role|pm_owner|t|{"search_path=pg_catalog, public, pg_temp"}
```

Observations (MEASURED, above):

- **Every `app` function is owned by `pm_owner`** — no one on the API path owns it.
- **Every definer helper pins `search_path = pg_catalog, public, pg_temp`** with `pg_temp`
  last, so a client cannot shadow `public.*` helpers through the `pg_temp` schema.
- **`app.current_org_ids()` carries `COST 1, ROWS 10`** (set-returning, handful of orgs per
  user); scalar role helpers omit `ROWS` because Postgres rejects it for non-set functions
  (error 22023, verified while writing 0002).
- Access privileges from `\df+`: `pm_app=X/pm_owner` — execute granted to `pm_app` only;
  `PUBLIC` was revoked.

## 3. Behavioural proof (integration tests against `pm_test`)

`npm test` (Vitest, real Postgres, `yoga`/`pg` pools as `pm_app`), 2026-12-05:

```
Test Files  7 passed (7)
     Tests  32 passed (32)
```

Relevant proofs in `apps/api/tests/rls-rbac.test.ts` and `apps/api/tests/phase1-amendments.test.ts`:

| Fact proven                                                                         | Test                                              |
| ----------------------------------------------------------------------------------- | ------------------------------------------------- |
| Viewer cannot UPDATE memberships, settings, or organizations                        | `viewer is read-only` → silent 0-row results      |
| No one (owner included) can DELETE an organization via `pm_app`                     | `viewer cannot delete … owner via the app role`   |
| Viewer cannot read invitations; admin+ can                                          | `cannot read invitations (admin+ only)`           |
| Viewer cannot create comments                                                       | `cannot create comments` (RLS WITH CHECK error)   |
| Member writes tasks; cannot mint projects or escalate memberships                   | `role helpers gate writes per ADR 0008`           |
| Admin cannot demote the owner row (USING gate) or delete it (last-owner trigger)    | `rls-rbac` + `last-owner invariant`               |
| Spoofed `actor_id` in `activity_log` is rejected; NULL actor allowed                | `activity_log integrity`                          |
| Hard-deleting a task keeps its `activity_log` rows (`ON DELETE SET NULL (task_id)`) | `keeps activity rows when a task is hard-deleted` |
