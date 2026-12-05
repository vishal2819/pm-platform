# ADR 0016: Bounded Queries — taskSummary, organizations, labels

**Date**: 2026-12-05
**Status**: Accepted

## Context

The architecture critique (Part 1.3) identified unbounded queries that would break at scale:

1. `taskSummary(projectId:)` — `projectId` was optional, meaning "all projects the caller can see across all their organizations". With a user in 10 orgs and 15 projects per org, this could scan 150 projects × thousands of tasks.

2. `Query.organizations` — returned all organizations the user belongs to. No cap on membership count.

3. `Organization.labels` — returned all labels for an org. No cap on label count.

These are product-facing queries, not internal scans. They must have explicit bounds to keep latency predictable.

## Decision

### 1. `taskSummary(projectId: ID!)` — required

- `projectId` becomes **required (non-nullable)** in the GraphQL SDL.
- The "across all projects" use case is deferred to a future materialized counter table (Part 3) or a hard-capped endpoint with `first: 100` and cursor pagination.
- Update: `part1/schema.graphql` — `taskSummary(projectId: ID!): TaskSummary`

### 2. `organizations` — service-layer cap of 10

- A user cannot belong to more than 10 organizations.
- Enforced in the service layer (`createOrganization`, `inviteMember`), **not** as a DB constraint.
- Documented in SDL header: `"organizations" returns at most 10 organizations per user`.
- This is a product limit; the database schema allows any number of memberships.

### 3. `labels` — service-layer cap of 100 per organization

- An organization cannot have more than 100 labels.
- Enforced in the service layer (`createLabel`), **not** as a DB constraint.
- Documented in SDL header: `"labels" returns at most 100 labels per organization`.
- The database allows more, but the API will reject creates beyond the cap.

## Consequences

- **Positive**: Predictable latency for `taskSummary`, `organizations`, and `labels`. No full-tenant scans.
- **Positive**: Service-layer caps are easier to adjust than migrations; they are product decisions, not schema invariants.
- **Negative**: The database itself does not enforce these caps. A direct SQL insert by `pm_owner` could exceed them. This is acceptable — the API is the contract surface.
- **Migration**: No schema migration needed. The change is in `part1/schema.graphql` (SDL) and service-layer code (Phase 4+).

## Alternatives Considered

| Alternative                                       | Why Rejected                                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| DB `CHECK` constraints on membership/label counts | Hard to maintain; counts are per-user or per-org and change on delete. Service layer is simpler.     |
| `LIMIT 10` in the resolver for `organizations`    | Silent truncation is worse than an explicit error. The cap is a product rule, not a pagination hint. |
| Keep `taskSummary` optional, add `first`/`after`  | The return type is an aggregate object, not a connection. Pagination doesn't apply.                  |

## References

- Part 1.3 critique findings: S-2 (unbounded `taskSummary`), N-4 (unbounded `organizations` and `labels`)
- `part1/schema.graphql` (updated)
- `docs/QUERY_PATTERNS.md` (updated search contract + org_today invoker note)
