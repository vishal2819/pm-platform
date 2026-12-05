# Task 2 — Repositories (SQL-only Layer)

## Context

Implement repository layer with parameterized SQL queries matching QUERY_PATTERNS.md. All SQL lives here; no business logic, no auth. Each repo receives a `pg.PoolClient` from the request transaction.

## Requirements

### 1. Base Repository (repositories/base.ts)

- `execute(sql: string, params: any[]): Promise<QueryResult>`
- Helper for cursor encoding/decoding (import from lib/cursor.ts)

### 2. Task Repository (repositories/tasks.ts)

- `findById(client, id): Promise<TaskRow | null>` — plain fetch (QUERY_PATTERNS.md §Plain task fetch)
- `findMany(client, { projectId?, filter, first, after }): Promise<TaskRow[]>` — keyset pagination
  - Build WHERE from TaskFilter (statusIds, assigneeIds, priorities, labelIds, dueBefore, dueAfter, overdue, search, unassignedOnly)
  - Single-org: bind `:today = app.org_today($orgId)`
  - Cross-org (no projectId): CTE over organization_settings (QUERY_PATTERNS.md §My overdue tasks — cross-org)
  - Search: ILIKE with escaped pattern, trigram index
  - Order by due_date for overdue, position for board, created_at default
  - Fetch `first + 1` for hasNextPage
- `count(client, { projectId?, filter }): Promise<number>` — lazy totalCount
- `create(client, input): Promise<TaskRow>` — INSERT with rank (app.rank_midpoint/initial)
- `update(client, id, input, expectedVersion): Promise<TaskRow | null>` — UPDATE with version check (CONFLICT if 0 rows)
- `move(client, id, statusId, placement, siblingId, expectedVersion): Promise<TaskRow>` — UPDATE position + status + version + activity_log in same tx
- `delete(client, id): Promise<boolean>` — hard DELETE (admin only via RLS)
- `softDelete(client, id): Promise<boolean>` — UPDATE deleted_at = now() (member path)

### 3. Project Repository (repositories/projects.ts)

- `findById(client, id): Promise<ProjectRow | null>`
- `findByOrganization(client, orgId, first, after): Promise<ProjectRow[]>`
- `countByOrganization(client, orgId): Promise<number>`
- `create(client, orgId, input): Promise<ProjectRow>`
- `archive(client, projectId, archived): Promise<ProjectRow>`

### 4. Organization Repository (repositories/organizations.ts)

- `findById(client, id): Promise<OrgRow | null>`
- `findByUser(client, userId): Promise<OrgRow[]>` — capped at 10 (service layer)
- `create(client, ownerId, name, slug): Promise<OrgRow>` — calls app.create_organization
- `updateSettings(client, orgId, settings): Promise<OrgSettingsRow>`

### 5. Membership Repository (repositories/memberships.ts)

- `findByOrg(client, orgId, first, after): Promise<MembershipRow[]>`
- `countByOrg(client, orgId): Promise<number>`
- `findByUserAndOrg(client, userId, orgId): Promise<MembershipRow | null>` — for viewerRole
- `updateRole(client, orgId, userId, role): Promise<MembershipRow>`
- `remove(client, orgId, userId): Promise<boolean>` — enforce last-owner in service
- `findByEmail(client, email): Promise<MembershipRow[]>` — for invitation acceptance

### 6. Label Repository (repositories/labels.ts)

- `findByOrg(client, orgId): Promise<LabelRow[]>` — capped at 100 (service layer)
- `create(client, orgId, name, color): Promise<LabelRow>`
- `update(client, labelId, name, color): Promise<LabelRow>`
- `delete(client, labelId): Promise<boolean>`
- `setTaskLabels(client, taskId, labelIds): Promise<LabelRow[]>`

### 7. Comment Repository (repositories/comments.ts)

- `findByTask(client, taskId, first, after): Promise<CommentRow[]>`
- `countByTask(client, taskId): Promise<number>`
- `create(client, taskId, authorId, body): Promise<CommentRow>`
- `delete(client, commentId, authorIdOrAdmin): Promise<boolean>`

### 8. Activity Repository (repositories/activity.ts)

- `findByTask(client, taskId, first, after): Promise<ActivityRow[]>`
- `countByTask(client, taskId): Promise<number>`

### 9. Invitation Repository (repositories/invitations.ts)

- `create(client, orgId, email, role, invitedBy): Promise<InvitationRow>`
- `findByTokenHash(client, tokenHash): Promise<InvitationRow | null>`
- `revoke(client, invitationId): Promise<InvitationRow>`
- `accept(client, tokenHash): Promise<MembershipRow>` — calls app.accept_invitation

### 10. Status Repository (repositories/statuses.ts)

- `findByProject(client, projectId): Promise<StatusRow[]>`
- `create(client, projectId, name, category): Promise<StatusRow>`
- `update(client, statusId, name, category): Promise<StatusRow>`
- `reorder(client, statusId, afterStatusId): Promise<StatusRow>`
- `delete(client, statusId, reassignToStatusId): Promise<boolean>`

### 11. User Repository (repositories/users.ts)

- `findById(client, id): Promise<UserRow | null>`
- `findByIds(client, ids: string[]): Promise<UserRow[]>`
- `findByEmail(client, email): Promise<UserRow | null>`
- `update(client, id, displayName, timezone): Promise<UserRow>`

## Files to Create

- `apps/api/src/repositories/base.ts`
- `apps/api/src/repositories/tasks.ts`
- `apps/api/src/repositories/projects.ts`
- `apps/api/src/repositories/organizations.ts`
- `apps/api/src/repositories/memberships.ts`
- `apps/api/src/repositories/labels.ts`
- `apps/api/src/repositories/comments.ts`
- `apps/api/src/repositories/activity.ts`
- `apps/api/src/repositories/invitations.ts`
- `apps/api/src/repositories/statuses.ts`
- `apps/api/src/repositories/users.ts`

## Tests

- Each repo method has integration test against real pm_test DB
- Verify parameterized queries, no SQL injection
- Verify RLS enforcement (cross-tenant returns NOT_FOUND)
- Verify cursor encoding/decoding roundtrip

## Gates

All gates must pass: lint, format:check, typecheck, test, build
