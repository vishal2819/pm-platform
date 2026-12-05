# Task 8 — Tests (Comprehensive Coverage)

## Context

Implement all required tests: cross-tenant negatives, N+1 query-count, cursor tamper, pagination across ranks, conflict path, aliased-abuse rejection.

## Requirements

### 1. Cross-Tenant Negatives (tests/cross-tenant.test.ts)

For each query/mutation, test as user in Org A accessing Org B resource:

| Operation                                                            | Expected                |
| -------------------------------------------------------------------- | ----------------------- |
| `task(id: OrgBTaskId)`                                               | NOT_FOUND               |
| `tasks(filter: { projectId: OrgBProjectId })`                        | Empty connection        |
| `taskSummary(projectId: OrgBProjectId)`                              | NOT_FOUND               |
| `project(id: OrgBProjectId)`                                         | NOT_FOUND               |
| `organization(id: OrgBId)`                                           | NOT_FOUND               |
| `moveTask(taskId: OrgBTaskId)`                                       | NOT_FOUND               |
| `updateTask(taskId: OrgBTaskId)`                                     | NOT_FOUND               |
| `deleteTask(taskId: OrgBTaskId)`                                     | NOT_FOUND               |
| `addComment(taskId: OrgBTaskId)`                                     | NOT_FOUND               |
| Nested: `task(id: OrgBTaskId) { project { organization { name } } }` | NOT_FOUND at task level |
| Nested: `organization(id: OrgBId) { projects { nodes { id } } }`     | NOT_FOUND at org level  |

### 2. N+1 Query-Count Test (tests/n-plus-one.test.ts)

- Setup: 100 tasks in same project, each with assignee, 3 labels, status, project
- Query: `tasks(first: 100) { edges { node { assignee { id } labels { id } status { id } project { id } } } }`
- Assert: Exactly 5 queries (1 tasks + 1 assignee batch + 1 labels batch + 1 status batch + 1 project batch)
- Use `pg` query event listener to count executed statements
- Verify no query count grows with page size

### 3. Cursor Tamper Test (tests/cursor.test.ts)

- Valid cursor → decodes correctly
- Flipped byte in signature → decode returns null → resolver throws NOT_FOUND
- Wrong version (v=2) → decode returns null
- Expired cursor (if TTL added) → decode returns null
- Replay attack: cursor from Org A used in Org B → NOT_FOUND (org check in resolver)

### 4. Pagination Across Ranks (tests/pagination.test.ts)

- Create tasks with positions that sort differently under C collation vs en_US
- Digit/uppercase/lowercase boundary: 'A', 'a', '1', '0'
- Page through with keyset cursors
- Assert: no duplicates, no skips, correct order

### 5. Conflict Path Test (tests/conflict.test.ts)

- `updateTask` with stale `expectedVersion` → CONFLICT
- `moveTask` with stale `expectedVersion` → CONFLICT
- Concurrent move simulation: two requests, same version, one succeeds, one CONFLICT
- `deleteStatus` with tasks and no reassignToStatusId → CONFLICT
- `removeMember` on last owner → CONFLICT

### 6. Aliased-Abuse Rejection (tests/alias-abuse.test.ts)

- Query with 100 aliases on `taskSummary`: `t1: taskSummary(...) t2: taskSummary(...) ...`
- Cost analysis rejects with INVALID_INPUT, extensions.code: 'INVALID_INPUT'
- Verify cost calculation multiplies nested `first` values

### 7. Auth Edge Cases (tests/auth-edge.test.ts)

- Missing Authorization header → UNAUTHENTICATED
- Expired JWT → UNAUTHENTICATED
- Invalid signature → UNAUTHENTICATED
- Wrong issuer/audience → UNAUTHENTICATED
- Token for non-existent user → UNAUTHENTICATED (uniform error)

### 8. Search & Filter Validation (tests/filters.test.ts)

- search < 2 chars → INVALID_INPUT
- search > 100 chars → INVALID_INPUT
- search with unescaped % _ \ → escaped in query
- unassignedOnly + assigneeIds → INVALID_INPUT
- Invalid UUID in filter arrays → INVALID_INPUT

### 9. Rate Limiting (tests/rate-limit.test.ts)

- Per-IP limit exceeded → RATE_LIMITED with retryAfterMs
- Per-user limit exceeded → RATE_LIMITED
- createOrganization hourly limit → RATE_LIMITED

## Files to Create

- `apps/api/tests/cross-tenant.test.ts`
- `apps/api/tests/n-plus-one.test.ts`
- `apps/api/tests/cursor.test.ts`
- `apps/api/tests/pagination.test.ts`
- `apps/api/tests/conflict.test.ts`
- `apps/api/tests/alias-abuse.test.ts`
- `apps/api/tests/auth-edge.test.ts`
- `apps/api/tests/filters.test.ts`
- `apps/api/tests/rate-limit.test.ts`

## Gates

All gates must pass: lint, format:check, typecheck, test, build
