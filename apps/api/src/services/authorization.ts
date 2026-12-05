import type { PoolClient } from 'pg';
import { forbidden, notFound } from '../lib/errors.js';
import type { MembershipRepository } from '../repositories/memberships.js';
import { type MembershipRole, type MembershipRow } from '../repositories/memberships.js';

export type PolicyAction =
  | 'org:read'
  | 'org:update_settings'
  | 'org:delete'
  | 'member:invite'
  | 'member:manage'
  | 'member:manage_owner'
  | 'project:write'
  | 'status:write'
  | 'label:write'
  | 'task:write'
  | 'comment:create'
  | 'comment:edit_own'
  | 'comment:delete_any'
  | 'comment:delete_own';

const ROLE_ALLOW_MAP: Record<MembershipRole, ReadonlySet<PolicyAction>> = {
  owner: new Set<PolicyAction>([
    'org:read',
    'org:update_settings',
    'org:delete',
    'member:invite',
    'member:manage',
    'member:manage_owner',
    'project:write',
    'status:write',
    'label:write',
    'task:write',
    'comment:create',
    'comment:edit_own',
    'comment:delete_any',
    'comment:delete_own',
  ]),
  admin: new Set<PolicyAction>([
    'org:read',
    'org:update_settings',
    'member:invite',
    'member:manage',
    'project:write',
    'status:write',
    'label:write',
    'task:write',
    'comment:create',
    'comment:edit_own',
    'comment:delete_any',
    'comment:delete_own',
  ]),
  member: new Set<PolicyAction>([
    'org:read',
    'task:write',
    'comment:create',
    'comment:edit_own',
    'comment:delete_own',
  ]),
  viewer: new Set<PolicyAction>(['org:read']),
};

export interface OwnershipCheck {
  actorId?: string;
  resourceOwnerId?: string | null;
}

/**
 * Pure RBAC policy check implementing the ADR 0008 role matrix.
 * Exported directly so unit tests can exhaustively verify every role x action cell.
 */
export function canPerform(
  role: MembershipRole,
  action: PolicyAction,
  ownership: OwnershipCheck = {},
): boolean {
  // eslint-disable-next-line security/detect-object-injection
  const allowed = ROLE_ALLOW_MAP[role]?.has(action) ?? false;
  if (!allowed) return false;

  if (action === 'comment:edit_own' || action === 'comment:delete_own') {
    return (
      Boolean(ownership.actorId) &&
      Boolean(ownership.resourceOwnerId) &&
      ownership.actorId === ownership.resourceOwnerId
    );
  }
  return true;
}

/**
 * Verifies the caller belongs to `organizationId`. Returns `NOT_FOUND` (never `FORBIDDEN`)
 * for non-members so cross-tenant resource IDs cannot be enumerated.
 */
export async function requireOrgMembership(
  client: PoolClient,
  membershipRepo: MembershipRepository,
  userId: string,
  organizationId: string,
): Promise<MembershipRow> {
  const membership = await membershipRepo.findByUserAndOrg(client, userId, organizationId);
  if (!membership) {
    throw notFound('Resource not found');
  }
  return membership;
}

/**
 * Verifies org membership (yielding `NOT_FOUND` if outside the tenant) and then checks
 * the ADR 0008 role matrix (yielding `FORBIDDEN` if the role lacks the capability).
 */
export async function authorizeOrgAction(
  client: PoolClient,
  membershipRepo: MembershipRepository,
  userId: string,
  organizationId: string,
  action: PolicyAction,
  ownership: OwnershipCheck = {},
): Promise<MembershipRow> {
  const membership = await requireOrgMembership(client, membershipRepo, userId, organizationId);
  if (!canPerform(membership.role, action, { ...ownership, actorId: userId })) {
    throw forbidden('Your role does not permit this action');
  }
  return membership;
}
