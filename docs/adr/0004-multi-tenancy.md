# 0004 — Multi-tenancy: shared schema with membership-based RLS

- **Status:** Accepted (Phase 0); amended after review to make policies membership-based
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

500+ organizations share one product. A user can belong to several organizations and must be
able to read across all of them in one query ("my overdue tasks across projects"), while no
query may ever return another tenant's rows. Authorization also has to be enforced in the
service layer because RLS cannot express "viewer may not edit a task".

Three isolation models were considered against those two requirements, plus the operational
cost of 500 tenants on one team.

## Options

1. **Shared schema + RLS + service-layer authz** — every tenant table has
   `organization_id`; policies compare it to the caller's memberships.
2. **App-layer filtering only** — every repository query adds `WHERE organization_id = $1`.
3. **Schema per tenant** — one Postgres schema per organization, `search_path` per request.
4. **Database per tenant** — one database (or cluster) per organization.

## Comparison

| Option              | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ------------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Shared schema + RLS | 4           | 5        | 4       | 4    | 5        | 3     | **4.30** |
| App-layer only      | 3           | 2        | 5       | 5    | 5        | 4     | 3.70     |
| Schema per tenant   | 4           | 4        | 2       | 4    | 3        | 2     | 3.40     |
| Database per tenant | 4           | 4        | 2       | 4    | 2        | 2     | 3.30     |

RLS scores 3 on scalability because one cluster is one noisy neighbour away from a bad day;
schema/database isolation score lower still because 500 migrations, connection routing and
backup fan-out dominate a small team's capacity.

## Decision

**Shared schema, PostgreSQL RLS as defense in depth, service-layer authorization as the
primary control.**

The app connects as `pm_app`: a login role that owns nothing, is not superuser and has
`NOBYPASSRLS`. Migrations run as `pm_owner`. A boot assertion refuses to start if the runtime
role is superuser, has `rolbypassrls`, or owns a tenant table — because an accidentally
privileged connection silently disables every policy.

### Policy shape

```sql
-- Fail closed: unset GUC -> NULL -> no rows.
CREATE FUNCTION app_current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.current_user_id', true), '')::uuid
$$;

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY memberships_self ON memberships
  FOR SELECT USING (user_id = app_current_user_id());

ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY tasks_tenant ON tasks FOR ALL
  USING (
    organization_id IN (
      SELECT m.organization_id FROM memberships m
      WHERE m.user_id = app_current_user_id()
    )
  )
  WITH CHECK (
    organization_id IN (
      SELECT m.organization_id FROM memberships m
      WHERE m.user_id = app_current_user_id()
    )
  );
```

`memberships` needs its own self-read policy so the subquery inside every other policy only
sees the caller's rows; it does not recurse because that policy references the GUC, not the
table.

### Cost of the membership subquery

- The `IN (SELECT …)` is uncorrelated, so the planner evaluates it **once per statement** (a
  hashed SubPlan / semi-join), not once per candidate row. Cost is independent of table size;
  it scales with the number of orgs the user belongs to (typically < 50), not with 2,000 tasks.
- It is backed by `memberships (user_id, organization_id)`, so the subquery is an index-only
  scan of a handful of entries.
- Tenant tables lead their indexes with `organization_id`, so the policy predicate is also a
  usable filter, not a post-filter over the whole table.
- Phase 2 confirms the plan with `EXPLAIN (ANALYZE, BUFFERS)` on the seeded 2,000-task project
  rather than trusting the above.

### Request protocol

One pooled client per request, `BEGIN`, `SET LOCAL app.current_user_id = $1`, then the
`SET LOCAL` GUCs only inside that transaction. `SET` (session-scoped) is forbidden because a
pooled connection would leak one user's identity into the next request. Organization is not a
security boundary; repositories add `WHERE organization_id = $1` only as optional narrowing.

## Consequences

- **Good:** a forgotten `WHERE organization_id` in a repository cannot leak rows; the blast
  radius of an authz bug is reduced to "tenant-scoped but over-permissive".
- **Cost:** RLS is invisible in application code. Policies must be tested directly (Phase 4
  includes `SET ROLE`-style negative tests, not just GraphQL tests).
- **Cost:** a policy mistake affects every tenant equally. Mitigation: one policy macro per
  table, reviewed once, plus cross-tenant tests per entry point.
- **Cost:** long-running transactions hold a connection and a snapshot. Documented ceiling in
  Phase 4; the API is read-heavy and transactions are short.
- **Cost:** no PgBouncer in compose. Under transaction pooling, `SET LOCAL` still works, but
  any future session-level setting would need a pool reset hook.
- **Residual risk (accepted):** noisy neighbour. A single hot org can degrade the cluster.
- **Residual risk (accepted):** a membership removed mid-transaction is still visible to that
  transaction's snapshot. Acceptable for read consistency; role changes take effect on the
  next request.

## When I would revisit this

- One org exceeds ~30–40% of cluster load, or a contract demands physical isolation → move
  that org to its own schema/database while keeping the shared path for the long tail.
- Regulatory requirement for per-tenant encryption keys → database-per-tenant or per-tenant
  KMS keys with column encryption.
- Multi-region data residency → per-region clusters, which makes tenancy a routing concern.
