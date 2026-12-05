# Progress

## Status

| Phase | Scope                         | State       |
| ----- | ----------------------------- | ----------- |
| 0     | Foundation, tooling, ADRs 1–6 | **Done**    |
| 1     | Part 1.1 schema               | Not started |
| 2–8   | See `docs/PLAN.md`            | Not started |

---

## Phase 0 — foundation and plan

### Done

- npm-workspaces monorepo (`apps/api`, `apps/web`) with root `dev/build/lint/format/typecheck/test`.
- Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`), ESLint 10 flat
  config with `eslint-plugin-security` scoped to the API, Prettier, EditorConfig.
- Pinned Docker image (`postgres:18.7-alpine`) and Node (`.nvmrc` = 24.13.0).
- `docker compose` with two roles: `pm_owner` (schema owner, migrations) and `pm_app`
  (non-owner, `NOBYPASSRLS`, runtime). Separate `pm` and `pm_test` databases.
- Validity-checked env config (Zod) with hermetic unit tests; `.env.example`.
- Booting Yoga server with a `health` query, exercised over HTTP in a smoke test.
- CI: install → lint → format → typecheck → test → build → schema drift check → prod audit,
  with a Postgres 18.7 service.
- ADRs 0001–0006, plan with traceability table, assumptions, security draft, future work,
  prompt log.

### Decisions (with receipts)

- API = GraphQL Yoga 6 (ADR 0001); data = `pg` + SQL migrations (ADR 0002); web = Apollo Client 4
  (ADR 0003); tenancy = membership-based RLS (ADR 0004); tests = Vitest + real Postgres
  (ADR 0005); migrations = **custom forward-only runner + `pg_dump` drift gate** (ADR 0006).
- RLS was amended to be membership-based, so a user in several orgs can read across them in one
  statement; `organization_id` is optional narrowing, not the security boundary. Subquery cost
  and the `memberships (user_id, organization_id)` index are written into ADR 0004 and must be
  confirmed with EXPLAIN in Phase 2.
- Type-aware ESLint deferred: two tsconfigs plus config files made the project-service setup
  cost more than the rules add at this size. `tsc --noEmit` strict remains the gate. Revisit if
  `no-floating-promises`-class bugs appear.
- ESLint 10 + `typescript-eslint` 8.74 confirmed compatible (peer `^8.57 || ^9 || ^10`).

### Verified against current docs / registry (not memory)

| Thing                                                             | How                                                           |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| Yoga `createSchema` / `createYoga` / CORS / introspection options | Context7 docs for GraphQL Yoga (`/graphql-hive/graphql-yoga`) |
| React 19 `createRoot` + `StrictMode`                              | Context7 React docs (`/reactjs/react.dev`)                    |
| Vite 8 `server.proxy`, `@vitejs/plugin-react` usage               | Context7 Vite docs + official template config                 |
| Vitest 5 `defineConfig`, `environment`, `setupFiles`              | Context7 Vitest docs                                          |
| Every pinned version + peer range                                 | npm registry (`dist-tags`, `peerDependencies`, `engines`)     |
| Postgres / Node image tags exist                                  | Docker Hub tags API                                           |
| `jsdom@31` engine incompatibility                                 | registry `engines`: needs Node `^24.15.0`; pinned 29.1.1      |
| `graphql@17` duplicate-instance failure                           | reproduced by running the smoke test                          |

### Issues found and resolved

1. **`@vitejs/plugin-react` missing** from `apps/web` — caught by `npm run typecheck`; added
   explicitly (Vitest only supplied the Vite peer).
2. **`jsdom@31.0.1` requires Node ≥24.15.0** (we pin 24.13.0). `npm install` warned; pinned
   `jsdom@29.1.1`, whose range accepts Node 24.x. Do not "upgrade" without moving Node.
3. **`graphql@17.1.0` broke the unit test** with graphql-js's duplicate-module guard: 17 ships
   separate dev/prod builds and Vitest loaded both. Pinned `graphql@16.15.0` and changed the test
   to call `yoga.fetch` (also covers the real request pipeline). Rejected aliasing as it hides
   the module-graph problem.
4. **`typescript@7.0.2` is incompatible with `typescript-eslint@8.74`** (peer `<6.1.0`); pinned
   5.9.3. Revisit when typescript-eslint supports 7.
5. **Docker engine was not running** on this machine; started Docker Desktop before verifying
   compose. Not a repo issue, but it is why the checks below were run when they were.

### Gates (run 2026-12-05, this machine)

| Gate            | Command                                                                               | Result                                                    |
| --------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Install         | `npm install --no-audit --no-fund`                                                    | 273 packages, no engine warnings                          |
| Lint            | `npm run lint`                                                                        | pass (0 errors, 0 warnings)                               |
| Format          | `npm run format:check`                                                                | pass                                                      |
| Typecheck       | `npm run typecheck`                                                                   | pass (api, web)                                           |
| Unit tests      | `npm test`                                                                            | 8 passed (api 7, web 1)                                   |
| Build           | `npm run build`                                                                       | api `tsc` ok; web 219.28 kB / 68.62 kB gzip               |
| Schema drift    | `npm run schema:check`                                                                | no-op: no migrations yet (Phase 1); gate is wired in CI   |
| Prod audit      | `npm audit --omit=dev --audit-level=high`                                             | 0 vulnerabilities                                         |
| Compose         | `docker compose config --quiet`, `up -d`, `ps`                                        | config valid; container healthy on `postgres:18.7-alpine` |
| DB roles        | `psql -c "select rolname, rolsuper, rolbypassrls …"`                                  | `pm_app` = `f/f/f`, `pm_owner` = owner of `pm`, `pm_test` |
| Role privileges | `has_schema_privilege('public','CREATE')`                                             | `pm_app` → false (RLS can be enforced); `pm_owner` → true |
| API smoke       | `node --env-file-if-exists=../../.env --import tsx src/server.ts` + POST `{ health }` | `{"data":{"health":true}}`                                |

### Open risks

- **Scope vs time.** The brief is larger than 4–5 hours of human work. Required items come first;
  DnD/subscriptions are explicitly deferred (`docs/FUTURE_WORK.md`).
- **RLS plan shape.** The membership subquery should be evaluated once per statement. This is an
  expectation, not yet a measurement; Phase 2 runs `EXPLAIN (ANALYZE, BUFFERS)` on seeded data.
- **Per-request transactions** put an upper bound on throughput equal to the pool size. Not
  measured yet; Phase 4 documents the ceiling.
- **`schema:check` currently no-ops** because there are no migrations. The guard disappears the
  moment Phase 1 adds a migration and `part1/schema.sql`, by construction of the script.
- **`graphql` is pinned to 16.x** for the reason above. Upgrade only after re-testing under Vitest.

### Next phase (1)

SQL migrations for organizations/users/memberships/projects/statuses/tasks/labels/comments/
activity/settings, RLS policies, indexes with justifications, `part1/schema.graphql`, and
`part1/schema.sql` exported by the new migration runner. Exit gate includes a non-empty
`schema:check` diff.
