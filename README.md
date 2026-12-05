# PM Platform — take-home

Multi-tenant project management slice: a GraphQL API and a React task board, with the schema
design, technical documentation and a performance RFC that explain the decisions behind them.

> **Status: Phases 0–8 done.** Schema + RLS, GraphQL API, React board, the benchmark harness,
> the performance RFC and the packaging audit are in place; the clean-clone quickstart was
> verified against `84ad360`.
>
> **Before submitting:** review and own the drafted 500–750 word analysis in `part1/MY_ANALYSIS.md`
> (748 words measured; the draft records which critique findings survived verification). The raw
> session exports are in `ai-transcript/raw/` and are regenerated with
> `node scripts/export-opencode-transcript.mjs`.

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
docker compose up -d --wait   # waits for Postgres; first run creates the roles/databases
npm install
npm run db:migrate     # schema + RLS
npm run db:seed        # 3 orgs, 13 users, 2,400 tasks
npm run lint && npm run typecheck && npm test
npm run dev            # API on :4000, web on :5173
```

Dev sign-in on the board uses the seeded personas (`owner@acme.test` et al.); no password.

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

## Benchmarks

```bash
npm run bench                                    # full run (warmup 3 / 20 iterations)
npm run bench -- --quick --concurrency 1,10,25   # quick repeatability + concurrency sweep
```

Status, method, MEASURED results and interpretation:
[`docs/benchmarks/phase6-results.md`](docs/benchmarks/phase6-results.md). Raw JSON/Markdown
artifacts live in `docs/benchmarks/results/`.

## Part 3 — performance RFC

[`part3/RFC-task-board-performance.md`](part3/RFC-task-board-performance.md) proposes how the board
stays fast at 2,000+ tasks: options evaluated against a decision matrix, the recommended shape with
an implementation plan, PROPOSED budgets tied to the Phase 6 MEASURED numbers, rollout and risks.

## Tests

```bash
npm test                 # all workspaces
npm run test -w @pm/api  # API unit + integration (integration needs Postgres)
npm run schema:check     # fails if part1/schema.sql drifted from migrations
```

## Notes

- Dev credentials in `docker-compose.yml` and `.env.example` are local-only, non-secret values.
- Security posture, threat model and known gaps: `SECURITY.md`.
- Known limitations and deferred work: `docs/FUTURE_WORK.md`.
