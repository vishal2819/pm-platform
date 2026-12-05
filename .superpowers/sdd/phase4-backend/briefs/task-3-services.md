# Task 3 — Services (Business Logic Layer)

## Context

Implement service layer containing all business logic and authorization. Services call repositories, enforce ADR 0008 role matrix, handle transactions, and return domain objects. No SQL, no GraphQL types.

## Requirements

### 1. Auth Service (services/auth.ts)

- `getViewerRole(orgId, userId): Promise<Role>` — from memberships repo
- `can(actor, orgId, action): boolean` — ADR 0008 matrix:
  | Action                                                           | VIEWER           | MEMBER | ADMIN | OWNER |
  | ---------------------------------------------------------------- | ---------------- | ------ | ----- | ----- |
  | read tasks/projects/labels/settings                              | ✓                | ✓      | ✓     | ✓     |
  | write tasks/comments/activity                                    | ✗                | ✓      | ✓     | ✓     |
  | manage projects/statuses/labels/settings/memberships/invitations | ✗                | ✗      | ✓     | ✓     |
  | touch owner membership                                           | ✗                | ✗      | ✗     | ✓     |
  | create organization                                              | ✓ (rate limited) | ✗      | ✗     | ✗     |
- `requireCan(actor, orgId, action): void` — throws FORBIDDEN if not allowed

### 2. Task Service (services/tasks.ts)

- `listTasks(actor, { projectId?, filter, first, after }): Promise<TaskConnection>`
  - Validates filter (unassignedOnly + assigneeIds = INVALID_INPUT)
  - Escapes search term (2-100 chars, escape % _ \)
  - Delegates to task repo
  - Builds TaskConnection with edges, pageInfo, totalCount (lazy)
- `getTask(actor, taskId): Promise<Task>` — NOT_FOUND if cross-tenant
- `createTask(actor, input): Promise<Task>`
  - Validates project access, status belongs to project
  - Generates initial rank via `app.rank_initial_positions(1)` or midpoint
- `updateTask(actor, taskId, input): Promise<Task>`
  - Optimistic concurrency: expectedVersion match (CONFLICT if mismatch)
  - Writes activity_log for each changed field
- `moveTask(actor, taskId, input): Promise<Task>`
  - Validates status belongs to same project
  - expectedVersion check
  - Rank calculation: midpoint between neighbors or rebalance
  - Retry on 23505 (unique_violation on position) up to 3 attempts with widening gap
  - Writes task row + activity_log in same transaction
- `deleteTask(actor, taskId): Promise<boolean>` — admin+ only (RLS enforces)
- `softDeleteTask(actor, taskId): Promise<boolean>` — member path (UPDATE deleted_at)

### 3. TaskSummary Service (services/task-summary.ts)

- `getSummary(actor, projectId, filter): Promise<TaskSummary>`
  - projectId REQUIRED (schema.graphql)
  - Validates project access
  - Runs 5 aggregate queries (by status, priority, assignee, overdue, total)
  - Uses bind parameter `:today = app.org_today($orgId)` for overdue
  - Index-only scans via tasks_summary_idx

### 4. Project Service (services/projects.ts)

- CRUD + archive, all with auth checks (admin+ for writes)

### 5. Organization Service (services/organizations.ts)

- `createOrganization(actor, name, slug): Promise<Organization>`
  - Rate limit: max 10 orgs per user (ADR 0016)
  - Calls app.create_organization
- `getOrganizations(actor): Promise<Organization[]>`
  - Returns user's orgs (capped at 10, service layer)
  - Includes viewerRole for each
- `updateSettings(actor, orgId, settings): Promise<OrgSettings>` — admin+

### 5. Membership Service (services/memberships.ts)

- `listMembers(actor, orgId, first, after): Promise<MembershipConnection>` — any member
- `updateRole(actor, orgId, userId, role): Promise<Membership>` — admin+, not owner
- `removeMember(actor, orgId, userId): Promise<boolean>`
  - Enforce last-owner check (CONFLICT)
  - Unassign tasks: UPDATE tasks SET assignee_id = NULL WHERE assignee_id = userId AND org_id = orgId
  - Write activity_log for each unassigned task (task.updated, field=assignee)
  - Delete membership in same transaction

### 6. Label Service (services/labels.ts)

- CRUD with auth (admin+ for writes)
- Cap at 100 labels/org (service layer, ADR 0016)
- `setTaskLabels` — member+ (can_write)

### 7. Invitation Service (services/invitations.ts)

- `inviteMember(actor, orgId, email, role): Promise<Invitation>`
  - Admin+ only
  - Uniform response (never reveals if user exists)
  - Re-inviting rotates token
- `revokeInvitation(actor, invitationId): Promise<Invitation>` — admin+
- `acceptInvitation(token): Promise<Membership>` — calls app.accept_invitation

### 8. Status Service (services/statuses.ts)

- CRUD + reorder + delete with reassignment (admin+)

### 9. Comment Service (services/comments.ts)

- `addComment(actor, taskId, body): Promise<Comment>` — member+
- `deleteComment(actor, commentId): Promise<boolean>` — author or admin+

### 10. Activity Service (services/activity.ts)

- `getActivity(actor, taskId, first, after): Promise<ActivityConnection>`

## Files to Create

- `apps/api/src/services/auth.ts`
- `apps/api/src/services/tasks.ts`
- `apps/api/src/services/task-summary.ts`
- `apps/api/src/services/projects.ts`
- `apps/api/src/services/organizations.ts`
- `apps/api/src/services/memberships.ts`
- `apps/api/src/services/labels.ts`
- `apps/api/src/services/invitations.ts`
- `apps/api/src/services/statuses.ts`
- `apps/api/src/services/comments.ts`
- `apps/api/src/services/activity.ts`

## Tests

- Unit: auth matrix covers all role x action combinations
- Integration: each service method tested against real DB
- Verify authorization errors (FORBIDDEN, NOT_FOUND, CONFLICT)
- Verify moveTask retry on 23505
- Verify removeMember unassigns tasks + activity rows

## Gates

All gates must pass: lint, format:check, typecheck, test, build
