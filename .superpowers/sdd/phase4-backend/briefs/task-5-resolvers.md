# Task 5 — Resolvers (Thin GraphQL Layer)

## Context

Implement GraphQL resolvers that are thin: parse/validate input, call service, map result. No SQL, no business rules, no auth logic. All auth in services, all SQL in repositories.

## Requirements

### 1. Cursor Codec (lib/cursor.ts)

- `encodeCursor(data: { v: number; pos: string; id: string; [key: string]: any }): string`
  - Version 1: `{ v: 1, pos, id, ... }`
  - JSON → base64url → HMAC-SHA256 with CURSOR_SECRET (env)
  - Format: `base64url(payload).base64url(signature)`
- `decodeCursor(cursor: string): { v: number; pos: string; id: string } | null`
  - Verify HMAC, reject tampered → return null (resolver throws NOT_FOUND)
  - Version check: reject v != 1
- `CURSOR_SECRET` from env (min 32 chars, separate from JWT_SECRET)

### 2. Filter Validation (lib/filters.ts)

- `validateTaskFilter(filter): { valid: boolean; error?: string }`
  - search: 2-100 chars, trim, escape % _ \
  - unassignedOnly + assigneeIds = INVALID_INPUT
  - dueBefore/dueAfter: valid Date
  - labelIds/statusIds/assigneeIds/priorities: arrays of valid UUIDs

### 3. Cost Analysis (lib/cost.ts)

- `calculateCost(info: GraphQLResolveInfo, variables): number`
  - Base cost: 1 per field
  - Expensive fields (taskSummary, organizations, labels): +10
  - Connections: cost = first × nested multiplier
  - Cap: 5000 (configurable)
  - Throws INVALID_INPUT with extensions.code if exceeded

### 4. Depth Limit (lib/depth.ts)

- `getDepth(info: GraphQLResolveInfo): number`
- Max depth: 10 (configurable)
- Throws INVALID_INPUT if exceeded

### 5. Resolver Map (resolvers/index.ts)

- Query:
  - `me`: return auth.user (from users repo)
  - `organizations`: service.getOrganizations → map to Org + viewerRole
  - `organization(id)`: service.getOrganization → NOT_FOUND if null
  - `project(id)`: service.getProject
  - `task(id)`: service.getTask
  - `tasks(projectId, filter, first, after)`:
    - Validate filter, first (≤100), decode cursor
    - service.listTasks → build TaskConnection
    - Encode cursors for edges
    - totalCount: lazy (only if selected in info)
  - `taskSummary(projectId, filter)`:
    - Validate projectId required
    - service.getSummary → map to TaskSummary
- Mutation:
  - All mutations: extract auth, validate input, call service, map result
  - Error mapping: service throws → GraphQLError with extensions.code
- Nested resolvers (using DataLoaders):
  - `Task.project` → loader.projectById
  - `Task.status` → loader.statusById
  - `Task.assignee` → loader.taskAssignee
  - `Task.labels` → loader.taskLabels
  - `Task.comments` → service.getComments (keyset, not loader)
  - `Task.activity` → service.getActivity (keyset, not loader)
  - `Organization.members` → service.listMembers (keyset)
  - `Organization.projects` → service.listProjects (keyset)
  - `Organization.labels` → service.getLabels (capped 100)
  - `Organization.settings` → loader.orgSettings
  - `Project.statuses` → statuses repo
  - `Membership.user` → loader.userById
  - `Membership.organization` → loader.organizationById
  - `Comment.author` → loader.userById
  - `ActivityEntry.actor` → loader.userById
  - `ActivityEntry.task` → loader.taskById (nullable)

### 6. Error Handling

- All errors mapped to GraphQLError with `extensions.code` per schema.graphql
- Internal errors: log full error, return INTERNAL with safe message
- Validation errors: INVALID_INPUT with field path

## Files to Create

- `apps/api/src/lib/cursor.ts`
- `apps/api/src/lib/filters.ts`
- `apps/api/src/lib/cost.ts`
- `apps/api/src/lib/depth.ts`
- `apps/api/src/resolvers/index.ts`
- `apps/api/src/resolvers/query.ts`
- `apps/api/src/resolvers/mutation.ts`
- `apps/api/src/resolvers/nested.ts`

## Tests

- Cursor encode/decode roundtrip, tamper detection
- Filter validation: all edge cases
- Cost analysis: rejects over-budget queries
- Depth limit: rejects deep queries
- Resolver integration: full query/mutation flows
- Nested field resolution uses DataLoaders (N+1 test)

## Gates

All gates must pass: lint, format:check, typecheck, test, build
