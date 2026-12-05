# Future work

Deliberately deferred. Required deliverables come first; each item below names when it would
become worth doing.

## Product / UX

- **Drag-and-drop** (dnd-kit) with optimistic move + rollback, keyboard-accessible. Priority
  stretch for Phase 5, shipped only if all required states and tests are green.
- **Board virtualization** — measured in Phase 6; introduce only if per-column pagination
  alone does not meet the target p95.
- **Realtime board** — subscriptions or a sync engine once concurrent editing matters.
- **Saved filters / views**, bulk edit, task detail drawer, mentions.

## Backend

- Keyset pagination for comments and activity feeds (same cursor codec, different sort key).
- Materialised summary counters if `taskSummary` becomes a hot path; must come with a
  reconciliation job (the consistency trade-off is recorded in the Phase 4 ADR).
- Read replica routing for heavy aggregate queries.
- Outbox/event table for webhooks and notifications instead of writing them inline.
- OIDC/JWKS auth with refresh-token rotation and session revocation.

## Operations

- PgBouncer in transaction mode (needs the session-GUC audit described in ADR 0004).
- OpenTelemetry traces, pino redaction audit, dashboards for p95 by resolver.
- Load testing beyond the single-project benchmark (Phase 6) to find the noisy-neighbour
  threshold.
- Backup/restore drill and point-in-time recovery runbook.

## Known limitations at submission

- Benchmarks are single-machine, Windows + Docker Desktop; relative conclusions only.
- No multi-region or data-residency story.
- Activity log is row-per-field; high-frequency edits will grow it faster than a diff model.
