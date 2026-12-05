# Prompt log

Running record of prompt intent, what was validated, and what was rejected. Raw session
exports are supplied by the candidate in `ai-transcript/raw/` and are not edited here.

---

## Phase 0 — foundation and plan

**Prompt intent.** Scaffold a two-package monorepo for a graded take-home: strict TypeScript,
ESLint + security plugin, Prettier, Vitest, CI with a Postgres service, pinned Docker/Postgres
tags, six ADRs, and a requirements→deliverable traceability table. Constraints given: phase
gating, honesty labels for metrics, RLS with a non-owner runtime role, no secrets in the repo.

**What the AI produced and how it was validated.** The draft plan, file manifest and ADRs were
reviewed against the brief before anything was written. Three concrete corrections came out of
validation rather than accepting the first answer:

1. **`jsdom@31` rejected.** The proposed latest version requires Node `^24.15.0`; the pinned
   toolchain is 24.13.0 (verified locally with `node -v` and the registry's `engines` field).
   Pinned `jsdom@29.1.1`, whose engine range accepts 24.x. Recorded here because an
   EBADENGINE warning is easy to ignore and then fail in CI.
2. **`graphql@17` rejected.** A first smoke test importing `graphql()` directly failed with
   graphql-js's duplicate-module guard: 17.x publishes parallel dev/prod builds that Vitest
   loads as two instances. Two candidate fixes were considered — resolver aliasing, or pinning
   the previous major. Pinned `graphql@16.15.0` (Yoga and Apollo both accept `^16 || ^17`) and
   changed the test to execute through `yoga.fetch`, which also exercises the real request
   path. Rejected the alias workaround: it hides a real module-graph problem.
3. **`@vitejs/plugin-react` was missing** from the web workspace (only the peer was implied by
   Vitest's Vite peer). Caught by `npm run typecheck`, added explicitly.

**Rejected on judgement, not on error.**

- Turborepo/Nx — two packages, no build cache need; more surface for a reviewer to learn.
- Prisma — weakest story for request-scoped `SET LOCAL` + RLS (ADR 0002).
- Testcontainers — slower and flakier on Windows; compose Postgres is already a requirement.
- Type-aware ESLint — two tsconfigs plus config files made the project-service setup costlier
  than the rules it adds for a four-hour build; `tsc --noEmit` strict stays the gate.
- TypeScript 7 — `typescript-eslint@8.74` declares `typescript >=4.8.4 <6.1.0`; using 7 would
  silently drop the lint plugin's type information. Pinned 5.9.3 and noted it.

**What was checked against docs rather than memory.** GraphQL Yoga's `createSchema` /
`createYoga` / CORS / introspection options, Vite's `server.proxy` and React 19 `createRoot`
usage, Vitest 5 `defineConfig` / `environment` / `setupFiles`, plus registry versions and peer
ranges for every pinned dependency. Results are in `docs/PROGRESS.md` under "verified".
