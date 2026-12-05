# API design decisions

Part 2.1 · backend · ~250 words of prose

---

## Contract and resolvers

`part1/schema.graphql` is the contract. Resolvers are thin: they validate arguments, call one
service method and map the result to GraphQL types. They contain no SQL, no business rules and
no authorization decisions. SQL lives only in `repositories/`; business logic and permissions
live in `services/`.

## Security boundary

Tenancy is membership-based RLS, not an `organization_id` filter in application code. Every
request opens one transaction and sets `app.current_user_id` with
`set_config(..., true)`, so the value reverts at commit or rollback and cannot leak through the
pool. The runtime role `pm_app` is not the table owner and cannot bypass RLS. Repository
`organization_id` predicates are defence in depth. Cross-tenant access returns `NOT_FOUND`,
never `FORBIDDEN`.

Roles follow one policy module (ADR 0008): services call `authorizeOrgAction`, and per-command
RLS policies are the database backstop. No resolver compares role strings.

## Pagination and aggregation

Connections use keyset pagination over `(sort key, id)` with versioned, HMAC-SHA256-signed
cursors (ADRs 0018–0019). A tampered cursor is `INVALID_INPUT`; `first` is clamped to 100.
`taskSummary` is live SQL scoped to a required `projectId` (ADRs 0016, 0020); no counter table
until measurements justify its write amplification.

## Fetching and auth

Per-request DataLoaders batch nested user, status, label and project lookups (the N+1 test
asserts five business statements for 100 tasks). `jose` verifies HS256 JWTs; a dev-token script
issues local tokens, and the web client keeps them in memory only.

## Hardening

Depth 8, cost 500, alias amplification 20; per-IP 100/min, per-user 500/min, organization
creation 5/hour. Requests are capped at 100 KB, introspection is disabled in production, typed
error codes survive `maskError` while unknown errors become `INTERNAL`, and pino redacts
credentials and PII headers.
