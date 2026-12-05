# Task 9 — ADRs & DESIGN_DECISIONS.md

## Context

Write three ADRs documenting key architectural decisions and a DESIGN_DECISIONS.md summary (200-300 words).

## Requirements

### 1. ADR 0017: Keyset Pagination vs Offset

- **Context**: GraphQL connections need pagination. Offset pagination breaks with concurrent inserts/deletes.
- **Decision**: Keyset pagination with opaque HMAC-signed cursors
- **Cursor format**: `base64url(payload).base64url(signature)`, payload = `{v, pos, id, ...}`, v=1
- **Trade-offs**: Cannot jump to arbitrary page; requires stable sort key (position + id)
- **Rejected**: Offset/limit (unstable), Relay cursor (over-engineered)

### 2. ADR 0018: Cursor Format & Security

- **Context**: Cursors must be tamper-proof and not leak internal structure
- **Decision**: HMAC-SHA256 with separate CURSOR_SECRET (min 32 chars)
- **Payload**: versioned JSON, base64url encoded
- **Signature**: base64url encoded HMAC
- **Rejection**: Tampered cursors return NOT_FOUND (no existence leak)
- **Versioning**: v=1; future versions add fields, reject unknown v

### 3. ADR 0019: Aggregation Approach — Live SQL vs Materialized Counters

- **Context**: `taskSummary` needs counts by status/priority/assignee/overdue
- **Decision**: Live SQL aggregates (5 index-only scans) for now
- **Rationale**:
  - pm_bench 100k-task project: 23-47 ms per aggregate (MEASURED)
  - Materialized counters add write amplification, reconciliation complexity, eventual consistency
  - Live SQL is strongly consistent, simpler, fast enough for current scale
- **Future**: If p95 > 100ms, introduce materialized counter table with async refresh
- **Cap**: projectId required (ADR 0016) prevents cross-project scans

### 4. DESIGN_DECISIONS.md (apps/api/DESIGN_DECISIONS.md)

- 200-300 words covering:
  - Schema-first GraphQL with thin resolvers
  - Membership-based RLS as security boundary (not org_id filters)
  - Keyset pagination with HMAC-signed cursors
  - Live SQL aggregation for taskSummary (no materialized views yet)
  - Per-request transactions with GUC for RLS
  - DataLoaders for N+1 prevention
  - Role matrix in single policy module (service + DB backstop)
  - JWT auth with jose, dev token script
  - Production hardening: cost limit, depth limit, rate limit, masked errors, pino redaction

## Files to Create

- `docs/adr/0017-keyset-pagination.md`
- `docs/adr/0018-cursor-format.md`
- `docs/adr/0019-aggregation-approach.md`
- `apps/api/DESIGN_DECISIONS.md`

## Tests

- ADRs exist and are linked from schema.graphql header
- DESIGN_DECISIONS.md word count in range

## Gates

All gates must pass: lint, format:check, typecheck, test, build
