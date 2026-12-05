# 0017 — Web state split, component architecture, and chart library

- **Status:** Accepted (Phase 5)
- **Date:** 2026-12-05
- **Weights:** correctness 25%, security 25%, DX/time-to-ship 20%, performance 15%,
  reviewer-runnability 10%, scalability 5%.

## Context

ADR 0003 selected Apollo Client 4 for normalized GraphQL caching. Phase 5 must also decide how
UI filter/selection state, board components, drag-and-drop, and the summary chart are structured
within the 4–5 hour scope while remaining testable and accessible.

## Options

### State & component architecture

1. **Container/presentational components + `useTaskBoard` hook + Apollo cache** — server data
   and per-column keyset connections live in `InMemoryCache`; ephemeral UI state (active org,
   project, filters, mutation banner) lives in React hook state.
2. **Global Redux / Zustand store mirroring GraphQL responses** — duplicates Apollo's cache and
   breaks `fetchMore` / optimistic rollback semantics.
3. **Prop-drilled monolithic `Board` component** — fast initially, untestable in isolation.

### Chart library

1. **Recharts 3 (`recharts@3.11.3`)** — declarative React SVG components, React 19 peer support,
   `initialDimension` for deterministic SSR/jsdom rendering.
2. **Chart.js (`react-chartjs-2`)** — canvas-based; lighter on 10k+ points, weak screen-reader
   DOM semantics without extra plugins.
3. **Hand-rolled SVG bars** — zero dependency, slower to build tooltips/axes cleanly.

### Drag-and-drop (priority stretch)

- **`@dnd-kit/core@6.3.1` + `@dnd-kit/utilities@3.2.2`** — ships `PointerSensor` and
  `KeyboardSensor` out of the box, paired with an explicit `<select>` status control on every card
  so keyboard users never depend on drag gestures.

## Comparison (chart library)

| Option      | Correctness | Security | DX/ship | Perf | Runnable | Scale | Weighted |
| ----------- | ----------- | -------- | ------- | ---- | -------- | ----- | -------- |
| Recharts 3  | 4           | 5        | 5       | 4    | 5        | 3     | **4.50** |
| Hand-rolled | 4           | 5        | 3       | 5    | 5        | 4     | 4.20     |
| Chart.js    | 3           | 5        | 4       | 4    | 4        | 4     | 3.90     |

## Decision

Adopt **container/presentational split with `useTaskBoard`**, **Recharts 3** with an `sr-only`
companion data table for screen readers, and **`@dnd-kit/core`** paired with a native `<select>`
fallback. Token state stays strictly in JS memory or `HttpOnly` cookies (ADR 0007), never
`localStorage`.

## Consequences

- **Good:** Presentational components (`SummaryPanel`, `FilterBar`, `BoardColumn`, `TaskCard`)
  unit-test without network mocks; `TaskBoardWorkspace` integration-tests with `MockedProvider`.
- **Good:** Per-column queries partition cache keys by `(projectId, filter)`, so loading more in
  one column or moving a task touches only affected columns via `applyMoveTaskToCache`.
- **Cost:** `recharts` + `react-is` + `@dnd-kit/core` increase the client bundle size. Accepted:
  only one chart and draggable cards are rendered, and `taskSummary` stays lightweight.

## When I would revisit this

- Board grows to >1,000 rendered cards per column → add row virtualization inside `BoardColumn`.
- Multi-view workspace (list, calendar, analytics) → move filter state into URL search params.
