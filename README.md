# PM Platform — take-home

Multi-tenant project management slice: a GraphQL API and a React task board, with the schema
design, technical documentation and a performance RFC that explain the decisions behind them.

> **Status: Phase 0 of 8.** Monorepo, tooling and CI are in place; the schema, API and board
> land in Phases 1–5. Commands below are the ones verified at the current phase.

## Stack

| Layer    | Choice                                                             |
| -------- | ------------------------------------------------------------------ |
| API      | Node 24, GraphQL Yoga 6, `pg` + SQL migrations                     |
| Database | PostgreSQL 18.7 (Docker), row-level security                       |
| Web      | React 19, Vite 8, Apollo Client (Phase 5)                          |
| Quality  | TypeScript strict, ESLint 10 (+ security plugin), Prettier, Vitest |

## Quickstart

```bash
cp .env.example .env
docker compose up -d
npm install
npm run lint && npm run typecheck && npm test
npm run dev            # API on :4000, web on :5173 (web arrives in Phase 5)
```

Migrations and seed data arrive in Phase 1 (`npm run db:migrate`, `npm run db:seed`).

## Repository map

| Path                  | Contents                                                            |
| --------------------- | ------------------------------------------------------------------- |
| `docs/ASSIGNMENT.md`  | The brief (source of truth)                                         |
| `docs/PLAN.md`        | Phases, gates, requirements→deliverable traceability                |
| `docs/ASSUMPTIONS.md` | Recorded assumptions and their blast radius                         |
| `docs/PROGRESS.md`    | Phase log: done, decisions, verified tooling, risks                 |
| `docs/adr/`           | Architecture decision records                                       |
| `part1/`              | Schema, technical documentation, AI critique, analysis (Phases 1–3) |
| `apps/api/`           | GraphQL API (Phases 4+)                                             |
| `apps/web/`           | React board (Phase 5)                                               |
| `part3/`              | Performance RFC (Phase 7)                                           |
| `ai-transcript/`      | Prompt log and prompting commentary                                 |

## Tests

```bash
npm test                 # all workspaces
npm run test -w @pm/api  # API unit + integration (integration needs Postgres, Phase 4)
npm run schema:check     # fails if part1/schema.sql drifted from migrations
```

## Notes

- Dev credentials in `docker-compose.yml` and `.env.example` are local-only, non-secret values.
- Security posture, threat model and known gaps: `SECURITY.md`.
- Known limitations and deferred work: `docs/FUTURE_WORK.md`.
