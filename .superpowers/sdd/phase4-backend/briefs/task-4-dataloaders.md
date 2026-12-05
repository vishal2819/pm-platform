# Task 4 — DataLoaders (N+1 Prevention)

## Context

Implement DataLoaders for all nested fields that would cause N+1 queries. Each loader batches by key and caches per request.

## Requirements

### 1. Loader Factory (lib/dataloaders.ts)

- `createLoaders(client: pg.PoolClient): LoadersMap`
- Returns object with all loaders, each wrapping a repo batch method
- Loaders are request-scoped (created fresh per request in context)

### 2. Required Loaders

| Loader                | Batch Key            | Returns          | Repo Method                                     |
| --------------------- | -------------------- | ---------------- | ----------------------------------------------- |
| `userById`            | `userId: string`     | `UserRow`        | `users.findByIds`                               |
| `projectById`         | `projectId: string`  | `ProjectRow`     | `projects.findByIds`                            |
| `statusById`          | `statusId: string`   | `StatusRow`      | `statuses.findByIds`                            |
| `labelById`           | `labelId: string`    | `LabelRow`       | `labels.findByIds`                              |
| `taskLabels`          | `taskId: string`     | `LabelRow[]`     | `labels.findByTaskIds`                          |
| `taskAssignee`        | `taskId: string`     | `UserRow         | null`                                           | `users.findByTaskAssigneeIds` |
| `taskProject`         | `taskId: string`     | `ProjectRow`     | `projects.findByTaskIds`                        |
| `taskStatus`          | `taskId: string`     | `StatusRow`      | `statuses.findByTaskIds`                        |
| `taskComments`        | `taskId: string`     | `CommentRow[]`   | `comments.findByTaskIds` (paginated separately) |
| `taskActivity`        | `taskId: string`     | `ActivityRow[]`  | `activity.findByTaskIds` (paginated separately) |
| `organizationById`    | `orgId: string`      | `OrgRow`         | `organizations.findByIds`                       |
| `orgSettings`         | `orgId: string`      | `OrgSettingsRow` | `organizations.findSettingsByIds`               |
| `membershipByOrgUser` | `${orgId}:${userId}` | `MembershipRow`  | `memberships.findByOrgUserPairs`                |

### 3. Comment & Activity Pagination

- Comments and activity use keyset pagination (not DataLoader)
- Resolvers call service with `first`/`after` directly
- DataLoader only for single-object lookups

### 4. TypeScript Types

- Export `LoadersMap` type for context typing
- Each loader: `DataLoader<Key, Value | Error, Key>`

## Files to Create

- `apps/api/src/lib/dataloaders.ts`

## Tests

- N+1 query-count test: fetch 100 tasks with assignee, labels, status, project → exactly 1 query per loader (not 100)
- Verify loader cache works within request
- Verify loaders don't leak across requests (new per request)

## Gates

All gates must pass: lint, format:check, typecheck, test, build
