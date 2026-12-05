# Project plan

One page: what is being built, in what order, and where each assignment requirement lands.

## Objective

A multi-tenant project-management platform slice: schema + docs (Part 1), a runnable
GraphQL API and React task board (Part 2), and an evidence-backed RFC for making the board
fast at 2,000+ tasks (Part 3). Graded on impact, engineering excellence, communication and
long-term direction, so every artifact is written to survive an interview question.

## Phases and exit gates

| Phase | Scope                                                | Exit gate                                                                    |
| ----- | ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| 0     | Monorepo, tooling, CI, compose, ADRs 0001–0006, plan | lint, format, typecheck, test, build, schema check, commit                   |
| 1     | Part 1.1 schema (GraphQL + real SQL migration)       | `schema.sql` exported from migrations; RLS policies present; ER reviewed     |
| 2     | Part 1.2 technical documentation                     | 1,000–1,500 words, EXPLAIN-backed index reasoning                            |
| 3     | Part 1.3 critique + scaffolded human analysis        | critique unmodified; analysis scaffold only, 5–8 candidate gaps              |
| 4     | Part 2.1 API                                         | filters, keyset pagination, summary SQL, authz, cross-tenant tests, N+1 test |
| 5     | Part 2.2 Web board                                   | required states + stats + chart; DnD only if everything is green             |
| 6     | Benchmarks                                           | repeatable script, MEASURED p50/p95 + payload + query count                  |
| 7     | Part 3 RFC                                           | options, decision matrix, rollout, targets tied to Phase 6 numbers           |
| 8     | Packaging + audit                                    | clean-clone quickstart verified, traceability re-checked, word counts        |

## Traceability: assignment → deliverable

| #   | Requirement (`docs/ASSIGNMENT.md`)                  | Where                                                                                                                                  |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Multiple organizations, projects, team members      | `part1/schema.graphql`, `part1/schema.sql` (organizations, projects, memberships)                                                      |
| 2   | Tasks: assignee, priority, status, labels, due date | `part1/schema.sql` (`tasks`, `labels`, `task_labels`)                                                                                  |
| 3   | Task comments and activity history                  | `part1/schema.sql` (`comments`, `activity_log`)                                                                                        |
| 4   | RBAC owner/admin/member/viewer                      | role matrix in `docs/adr/0008-rbac.md`; enforcement in `apps/api/src/services/authorization.ts` + tests                                |
| 5   | Workspace settings, per-project custom statuses     | `part1/schema.sql` (`organization_settings`, `project_statuses`)                                                                       |
| 6   | Deliverable 1.1: GraphQL + SQL schema               | `part1/schema.graphql`, `part1/schema.sql`                                                                                             |
| 7   | 1.2 data model rationale + ER diagram               | `part1/TECHNICAL_DOCUMENTATION.md` §1                                                                                                  |
| 8   | 1.2 common query patterns                           | §2                                                                                                                                     |
| 9   | 1.2 indexing + performance reasoning                | §3 (EXPLAIN from seeded data)                                                                                                          |
| 10  | 1.2 multi-tenancy isolation                         | §4                                                                                                                                     |
| 11  | 1.2 migration strategy                              | §5                                                                                                                                     |
| 12  | 1.3 AI architecture critique                        | `part1/AI_CRITIQUE.md`                                                                                                                 |
| 13  | 1.3 own analysis, 500–750 words                     | `part1/MY_ANALYSIS.md` (scaffold; human writes prose)                                                                                  |
| 14  | 2.1 task filtering (status/assignee/priority/due)   | `part1/schema.graphql`, `apps/api/src/services/task-service.ts`                                                                        |
| 15  | 2.1 cursor pagination                               | `apps/api/src/lib/cursor.ts`, repository keyset SQL (`apps/api/src/repositories/base.ts`)                                              |
| 16  | 2.1 summary/aggregation query                       | `apps/api/src/repositories/tasks.ts` (`getSummary`), `taskSummary` field                                                               |
| 17  | 2.1 authorization by organization                   | `apps/api/src/lib/context.ts`, `apps/api/src/lib/auth.ts`, `apps/api/src/services/authorization.ts`, `docs/adr/0007-authentication.md` |
| 18  | 2.1 resolvers, ≥80 lines meaningful                 | `apps/api/src/graphql/schema.ts` (resolver map, 949 lines)                                                                             |
| 19  | 2.1 design decisions, 200–300 words                 | `apps/api/DESIGN_DECISIONS.md`                                                                                                         |
| 20  | 2.2 board, filters, stats, visualization, states    | `apps/web/src/components/`, `apps/web/src/hooks/useTaskBoard.ts`                                                                       |
| 21  | 2.2 state/architecture explanation, 200–300 words   | `apps/web/DESIGN_DECISIONS.md`                                                                                                         |
| 22  | 3.1 RFC (problem, options, plan, targets, rollout)  | `part3/RFC-task-board-performance.md`                                                                                                  |
| 23  | AI transcript + prompting commentary                | `ai-transcript/PROMPT_LOG.md`, `ai-transcript/PROMPTING_STRATEGY.md`, `ai-transcript/raw/` (human-supplied)                            |
| 24  | Runnable submission (`package.json`, README)        | `package.json`, `README.md`, `docker-compose.yml`                                                                                      |

## Risks

- The brief exceeds the recommended 4–5 hours. Mitigation: required items first, stretch
  (drag-and-drop, subscriptions) explicitly deferred.
- RLS + per-request transactions has a pool-size ceiling. Measured and documented in Phase 4.
- Benchmarks are single-machine numbers; labelled MEASURED but environment-scoped.

## Out of scope (tracked in `docs/FUTURE_WORK.md`)

Realtime sync, attachments, notifications, email delivery, a real IdP, horizontal sharding.
