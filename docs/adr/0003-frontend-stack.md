# 0003 — Frontend stack: data fetching and state

- **Status:** Accepted (Phase 0)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

The board needs per-column cursor pagination (`fetchMore`), a summary query that must not be
refetched on every drag, and — the Part 3 lever — partial cache updates after `moveTask`
instead of a full refetch. Filters change the task list; the summary should survive those
changes when its inputs did not change.

## Options

1. **Apollo Client 4** — normalized cache, `fetchMore`, `cache.modify`, optimistic responses.
2. **urql 5** — lighter, document caching by default, `graphcache` optional for normalization.
3. **TanStack Query 5 + graphql-request** — generic cache keyed by query + variables; no
   GraphQL-aware normalization.

## Comparison

| Option                     | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| -------------------------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Apollo Client 4            | 4           | 4        | 4       | 3    | 4        | 4     | **3.85** |
| urql 5                     | 4           | 4        | 3       | 4    | 4        | 4     | 3.80     |
| TanStack + graphql-request | 3           | 4        | 3       | 4    | 4        | 3     | 3.50     |

Performance scores Apollo lowest because the normalized cache costs bundle size and can
require manual eviction; TanStack is fastest/smallest but loses correctness for GraphQL
because updating "task 42 moved to Done" means invalidating whole query keys.

## Decision

**Apollo Client 4** (Phase 5), with normalised cache updates for `moveTask`.

The RFC recommends "normalized cache updates and optimistic mutations" as the mechanism that
removes the refetch. Picking a client that cannot do that cheaply would make the code and the
RFC disagree.

## Consequences

- **Good:** `fetchMore` maps exactly onto per-column keyset pagination; `cache.modify` can move
  a task between status connections without a network round trip; optimistic responses have
  built-in rollback on error.
- **Cost:** ~50 kB gzipped and a cache with real pitfalls (missing `__typename`/`id`, stale
  field policies). Mitigated by explicit `keyFields` on every entity type and a `Board`
  fragment that declares exactly what the board reads.
- **Cost:** v4 moved React hooks into `@apollo/client/react`; imports are verified against
  current docs in Phase 5 rather than assumed.
- **Cost:** vendor-shaped API surface. Accepted: the alternative, hand-written cache surgery
  over TanStack, is more code and more defects for the same behaviour.

## When I would revisit this

- Bundle budget below ~200 kB total → urql + graphcache.
- The board becomes subscription-driven with many concurrent editors → urql or Apollo with
  `graphql-ws`, and server-side subscriptions in the API.
- No need for optimistic UI (read-only board) → TanStack Query is simpler and smaller.
