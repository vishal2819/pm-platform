# Task 7 — Role Matrix Policy Module

## Context

Implement a single policy module (`services/policy.ts`) that encodes the ADR 0008 authorization matrix. Every service uses this module; no duplicate auth logic. Test every role × operation cell.

## Requirements

### 1. Policy Module (services/policy.ts)

```typescript
type Role = 'VIEWER' | 'MEMBER' | 'ADMIN' | 'OWNER';

type Action =
  | 'read:tasks'
  | 'read:projects'
  | 'read:labels'
  | 'read:settings'
  | 'read:memberships'
  | 'read:invitations'
  | 'read:activity'
  | 'read:comments'
  | 'write:tasks'
  | 'write:comments'
  | 'write:activity'
  | 'manage:projects'
  | 'manage:statuses'
  | 'manage:labels'
  | 'manage:settings'
  | 'manage:memberships'
  | 'manage:invitations'
  | 'touch:owner-membership'
  | 'create:organization';

const POLICY: Record<Role, Set<Action>> = {
  VIEWER: new Set([
    'read:tasks',
    'read:projects',
    'read:labels',
    'read:settings',
    'read:memberships',
    'read:invitations',
    'read:activity',
    'read:comments',
  ]),
  MEMBER: new Set([
    'read:tasks',
    'read:projects',
    'read:labels',
    'read:settings',
    'read:memberships',
    'read:invitations',
    'read:activity',
    'read:comments',
    'write:tasks',
    'write:comments',
    'write:activity',
  ]),
  ADMIN: new Set([
    'read:tasks',
    'read:projects',
    'read:labels',
    'read:settings',
    'read:memberships',
    'read:invitations',
    'read:activity',
    'read:comments',
    'write:tasks',
    'write:comments',
    'write:activity',
    'manage:projects',
    'manage:statuses',
    'manage:labels',
    'manage:settings',
    'manage:memberships',
    'manage:invitations',
  ]),
  OWNER: new Set([
    'read:tasks',
    'read:projects',
    'read:labels',
    'read:settings',
    'read:memberships',
    'read:invitations',
    'read:activity',
    'read:comments',
    'write:tasks',
    'write:comments',
    'write:activity',
    'manage:projects',
    'manage:statuses',
    'manage:labels',
    'manage:settings',
    'manage:memberships',
    'manage:invitations',
    'touch:owner-membership',
    'create:organization',
  ]),
};

export function can(role: Role, action: Action): boolean {
  return POLICY[role].has(action);
}

export function requireCan(role: Role, action: Action, orgId: string): void {
  if (!can(role, action)) {
    throw new ForbiddenError(`Role ${role} cannot ${action} in org ${orgId}`);
  }
}
```

### 2. Service Integration

- All services import `can`/`requireCan` from `policy.ts`
- `getViewerRole(orgId, userId)` returns Role from membership
- Service methods call `requireCan(viewerRole, action, orgId)` before operations

### 3. Test Matrix (tests/policy.test.ts)

- 4 roles × 18 actions = 72 test cases
- Each cell: `expect(can(role, action)).toBe(expected)`
- Data-driven: define matrix as array of `{ role, action, expected }`
- Single test file, fast execution

### 4. RLS Alignment

- Policy mirrors DB RLS policies (ADR 0008)
- Service layer repeats checks for useful errors
- DB is the backstop (RLS denies)

## Files to Create

- `apps/api/src/services/policy.ts`
- `apps/api/tests/policy.test.ts`

## Tests

- All 72 role×action cells tested
- Integration: each service method enforces policy correctly
- Edge: last-owner protection (OWNER only for touch:owner-membership)

## Gates

All gates must pass: lint, format:check, typecheck, test, build
