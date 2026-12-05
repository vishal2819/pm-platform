# 0001 — API stack: GraphQL server

- **Status:** Accepted (Phase 0)
- **Date:** 2026-12-05
- **Weights** (same scale in every ADR): correctness 25%, security 25%, DX/time-to-ship 20%,
  performance 15%, reviewer-runnability 10%, scalability 5%. Scores are 1–5.

## Context

We need a Node GraphQL server for a 4–5 hour build: thin resolvers over a service layer,
server-side authorization, query hardening (depth, cost, introspection, masked errors), and a
test harness that can execute operations without binding a port. The schema is authored as
SDL in `part1/schema.graphql` and must be the single source of truth.

## Options

1. **GraphQL Yoga 6** — standards-compliant server on `@whatwg-node/server`, `createSchema`,
   Envelop plugin ecosystem.
2. **Apollo Server 5** — largest ecosystem, own plugin/landing-page story, integrates with
   Apollo Client by default.
3. **Mercurius** — Fastify plugin; JSON-schema-first, JIT compilation, fast.
4. **NestJS + @nestjs/graphql** — framework with DI, decorators, schema-first or code-first.

## Comparison

| Option          | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| --------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| GraphQL Yoga 6  | 4           | 4        | 5       | 5    | 5        | 4     | **4.45** |
| Apollo Server 5 | 4           | 4        | 4       | 4    | 4        | 5     | 4.05     |
| Mercurius       | 4           | 3        | 3       | 5    | 3        | 3     | 3.55     |
| NestJS GraphQL  | 4           | 4        | 2       | 3    | 2        | 4     | 3.25     |

Security for Mercurius is lower only because depth/cost/rate limiting need hand-assembled
Fastify plugins; Yoga ships them as Envelop plugins. NestJS loses on time-to-ship: DI modules
and decorator metadata are more scaffolding than a four-hour API can justify.

## Decision

**GraphQL Yoga 6.1.1** with schema-first SDL and `graphql@16.15.0`.

The deciding factor is `yoga.fetch(request)` — the same handler the HTTP server mounts can be
called directly in tests, so integration tests exercise the real request pipeline without a
port. That is also how Phase 0 avoids a duplicate-`graphql` module problem (see 0005).

## Consequences

- **Good:** no framework scaffolding; masked errors and CORS are first-class options; the
  schema can be loaded from `part1/schema.graphql` at boot, making design/implementation
  divergence structurally impossible; Envelop provides depth/cost/rate-limit plugins.
- **Cost:** smaller ecosystem than Apollo, so plugin documentation must be checked against
  the installed version rather than assumed (Phase 4 verifies depth-limit and cost-limit
  plugin names against current docs).
- **Cost:** Node ≥22.15 is required by Yoga 6. Acceptable: `.nvmrc` pins 24.13.0.
- **Cost:** schema-first means resolvers are typed by hand rather than generated; a small
  amount of resolver-map discipline replaces codegen.
- `graphql` is pinned to 16.15.0: 17.x publishes parallel dev/prod builds that Vitest loaded
  as two instances, which triggered graphql-js's duplicate-module guard.

## When I would revisit this

- Federation or schema stitching across services → Apollo Federation (or GraphQL Mesh).
- Heavy HTTP middleware needs (uploads, proxying) → Fastify + Mercurius.
- The team already standardises on NestJS → consistency beats this comparison.
