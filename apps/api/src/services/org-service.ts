import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { decodeCursorStrict, encodeCursor } from '../lib/cursor.js';
import { conflict, forbidden, invalidInput, notFound } from '../lib/errors.js';
import { consumeOrgCreateRateLimit } from '../lib/rate-limit.js';
import type {
  ActivityRepository,
  InvitationRepository,
  LabelRepository,
  MembershipRepository,
  OrganizationRepository,
  ProjectRepository,
  TaskRepository,
  UserRepository,
} from '../repositories/index.js';
import {
  type InvitationRow,
  type LabelRow,
  type MembershipRole,
  type MembershipRow,
  type OrgRow,
  type OrgSettingsRow,
  type ProjectRow,
  type UserRow,
} from '../repositories/index.js';
import { authorizeOrgAction, requireOrgMembership } from './authorization.js';

const MAX_ORGS_PER_USER = 10;
const MAX_LABELS_PER_ORG = 100;

const createOrgSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'Invalid organization slug'),
});

const inviteSchema = z.object({
  organizationId: z.string().uuid(),
  email: z.string().trim().email().max(320),
  role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']),
});

const updateSettingsSchema = z.object({
  organizationId: z.string().uuid(),
  timezone: z.string().trim().min(1).max(64).optional(),
  weekStart: z.number().int().min(0).max(6).optional(),
  boardPageSize: z.number().int().min(10).max(100).optional(),
  membersCanInvite: z.boolean().optional(),
});

const labelSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a 6-digit hex code'),
});

function toDbRole(role: string): MembershipRole {
  return role.toLowerCase() as MembershipRole;
}

function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export class OrgService {
  constructor(
    private readonly users: UserRepository,
    private readonly orgs: OrganizationRepository,
    private readonly memberships: MembershipRepository,
    private readonly projects: ProjectRepository,
    private readonly labels: LabelRepository,
    private readonly invitations: InvitationRepository,
    private readonly tasks: TaskRepository,
    private readonly activity: ActivityRepository,
  ) {}

  async getMe(client: PoolClient, userId: string): Promise<UserRow> {
    const user = await this.users.findById(client, userId);
    if (!user) throw notFound('Authenticated user not found');
    return user;
  }

  async listOrganizations(client: PoolClient, userId: string): Promise<OrgRow[]> {
    return this.orgs.findByUser(client, userId);
  }

  async getOrganization(client: PoolClient, userId: string, id: string): Promise<OrgRow | null> {
    const parsed = z.string().uuid().safeParse(id);
    if (!parsed.success) return null;
    const membership = await this.memberships.findByUserAndOrg(client, userId, parsed.data);
    if (!membership) return null;
    return this.orgs.findById(client, parsed.data);
  }

  async createOrganization(
    client: PoolClient,
    userId: string,
    input: { name: string; slug: string },
  ): Promise<OrgRow> {
    const parsed = createOrgSchema.safeParse(input);
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid organization input');
    }

    await consumeOrgCreateRateLimit(userId);

    const existingCount = await this.memberships.countByUser(client, userId);
    if (existingCount >= MAX_ORGS_PER_USER) {
      throw conflict(`Users may belong to at most ${MAX_ORGS_PER_USER} organizations`);
    }

    try {
      const orgId = await this.orgs.create(client, parsed.data.name, parsed.data.slug);
      const org = await this.orgs.findById(client, orgId);
      if (!org) throw new Error('Created organization could not be loaded');
      return org;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw conflict('An organization with this slug already exists');
      }
      throw err;
    }
  }

  async listMembers(
    client: PoolClient,
    userId: string,
    organizationId: string,
    first = 50,
    after?: string | null,
  ) {
    await requireOrgMembership(client, this.memberships, userId, organizationId);
    const cappedFirst = Math.min(Math.max(first, 1), 100);
    if (after) decodeCursorStrict(after, 'membership');

    const rows = await this.memberships.findByOrg(
      client,
      organizationId,
      cappedFirst,
      after ?? undefined,
    );
    const hasNextPage = rows.length > cappedFirst;
    const nodes = hasNextPage ? rows.slice(0, cappedFirst) : rows;
    const edges = nodes.map((node) => ({
      cursor: encodeCursor('membership', node.created_at, node.user_id),
      node,
    }));

    return {
      edges,
      nodes,
      pageInfo: {
        hasNextPage,
        hasPreviousPage: Boolean(after),
        startCursor: edges[0]?.cursor ?? null,
        endCursor: edges[edges.length - 1]?.cursor ?? null,
      },
    };
  }

  async countMembers(client: PoolClient, organizationId: string): Promise<number> {
    return this.memberships.countByOrg(client, organizationId);
  }

  async listProjects(
    client: PoolClient,
    userId: string,
    organizationId: string,
    first = 50,
    after?: string | null,
  ): Promise<{
    edges: Array<{ cursor: string; node: ProjectRow }>;
    nodes: ProjectRow[];
    pageInfo: {
      hasNextPage: boolean;
      hasPreviousPage: boolean;
      startCursor: string | null;
      endCursor: string | null;
    };
  }> {
    await requireOrgMembership(client, this.memberships, userId, organizationId);
    const cappedFirst = Math.min(Math.max(first, 1), 100);
    if (after) decodeCursorStrict(after, 'project');

    const rows = await this.projects.findByOrganization(
      client,
      organizationId,
      cappedFirst,
      after ?? undefined,
    );
    const hasNextPage = rows.length > cappedFirst;
    const nodes = hasNextPage ? rows.slice(0, cappedFirst) : rows;
    const edges = nodes.map((node) => ({
      cursor: encodeCursor('project', node.created_at, node.id),
      node,
    }));

    return {
      edges,
      nodes,
      pageInfo: {
        hasNextPage,
        hasPreviousPage: Boolean(after),
        startCursor: edges[0]?.cursor ?? null,
        endCursor: edges[edges.length - 1]?.cursor ?? null,
      },
    };
  }

  async countProjects(client: PoolClient, organizationId: string): Promise<number> {
    return this.projects.countByOrganization(client, organizationId);
  }

  async inviteMember(
    client: PoolClient,
    userId: string,
    input: { organizationId: string; email: string; role: string },
  ): Promise<InvitationRow> {
    const parsed = inviteSchema.safeParse(input);
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid invitation input');
    }

    const membership = await requireOrgMembership(
      client,
      this.memberships,
      userId,
      parsed.data.organizationId,
    );
    const settings = await this.orgs.getSettings(client, parsed.data.organizationId);
    const allowMemberInvite = Boolean(settings?.members_can_invite) && membership.role === 'member';
    if (!allowMemberInvite && membership.role !== 'owner' && membership.role !== 'admin') {
      throw forbidden('Your role does not permit inviting members');
    }

    const rawToken = randomBytes(32).toString('base64url');
    return this.invitations.create(client, {
      orgId: parsed.data.organizationId,
      email: parsed.data.email,
      role: toDbRole(parsed.data.role),
      invitedBy: userId,
      tokenHash: hashToken(rawToken),
    });
  }

  async revokeInvitation(
    client: PoolClient,
    userId: string,
    invitationId: string,
  ): Promise<InvitationRow> {
    const inv = await this.invitations.findById(client, invitationId);
    if (!inv) throw notFound('Invitation not found');

    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      inv.organization_id,
      'member:manage',
    );
    const revoked = await this.invitations.revoke(client, invitationId);
    if (!revoked) throw conflict('Invitation is not pending');
    return revoked;
  }

  async acceptInvitation(
    client: PoolClient,
    userId: string,
    rawToken: string,
  ): Promise<MembershipRow> {
    if (!rawToken.trim()) throw invalidInput('Invitation token is required');
    const existingCount = await this.memberships.countByUser(client, userId);
    if (existingCount >= MAX_ORGS_PER_USER) {
      throw conflict(`Users may belong to at most ${MAX_ORGS_PER_USER} organizations`);
    }

    let acceptedUserId: string;
    try {
      acceptedUserId = await this.invitations.accept(client, hashToken(rawToken));
    } catch {
      throw invalidInput('Invalid or expired invitation token');
    }

    const inv = await this.invitations.findByTokenHash(client, hashToken(rawToken));
    if (!inv) throw notFound('Membership not found');
    const membership = await this.memberships.findByUserAndOrg(
      client,
      acceptedUserId,
      inv.organization_id,
    );
    if (!membership) throw notFound('Membership not found');
    return membership;
  }

  async updateMemberRole(
    client: PoolClient,
    actorId: string,
    organizationId: string,
    targetUserId: string,
    role: string,
  ): Promise<MembershipRow> {
    const actorMembership = await authorizeOrgAction(
      client,
      this.memberships,
      actorId,
      organizationId,
      'member:manage',
    );
    const targetMembership = await this.memberships.findByUserAndOrg(
      client,
      targetUserId,
      organizationId,
    );
    if (!targetMembership) throw notFound('Membership not found');

    const nextRole = toDbRole(role);
    if (
      (targetMembership.role === 'owner' || nextRole === 'owner') &&
      actorMembership.role !== 'owner'
    ) {
      throw forbidden('Only an organization owner may modify ownership');
    }

    try {
      const updated = await this.memberships.updateRole(
        client,
        organizationId,
        targetUserId,
        nextRole,
      );
      if (!updated) throw notFound('Membership not found');
      await this.activity.write(client, {
        organizationId,
        taskId: null,
        actorId,
        action: 'membership.updated',
        field: 'role',
        oldValue: targetMembership.role,
        newValue: nextRole,
      });
      return updated;
    } catch (err) {
      if ((err as { code?: string }).code === 'P0001') {
        throw conflict('Cannot demote the last owner of an organization');
      }
      throw err;
    }
  }

  async removeMember(
    client: PoolClient,
    actorId: string,
    organizationId: string,
    targetUserId: string,
  ): Promise<boolean> {
    const actorMembership = await authorizeOrgAction(
      client,
      this.memberships,
      actorId,
      organizationId,
      'member:manage',
    );
    const targetMembership = await this.memberships.findByUserAndOrg(
      client,
      targetUserId,
      organizationId,
    );
    if (!targetMembership) throw notFound('Membership not found');

    if (targetMembership.role === 'owner' && actorMembership.role !== 'owner') {
      throw forbidden('Only an organization owner may remove an owner');
    }

    // Explicitly unassign member's tasks and write audit rows before removing membership.
    await this.tasks.unassignMemberTasks(client, organizationId, targetUserId, actorId);

    try {
      const removed = await this.memberships.remove(client, organizationId, targetUserId);
      if (removed) {
        await this.activity.write(client, {
          organizationId,
          taskId: null,
          actorId,
          action: 'membership.removed',
          oldValue: { userId: targetUserId, role: targetMembership.role },
        });
      }
      return removed;
    } catch (err) {
      if ((err as { code?: string }).code === 'P0001') {
        throw conflict('Cannot remove the last owner of an organization');
      }
      throw err;
    }
  }

  async updateSettings(
    client: PoolClient,
    userId: string,
    input: {
      organizationId: string;
      timezone?: string | null;
      weekStart?: number | null;
      boardPageSize?: number | null;
      membersCanInvite?: boolean | null;
    },
  ): Promise<OrgSettingsRow> {
    const parsed = updateSettingsSchema.safeParse({
      organizationId: input.organizationId,
      timezone: input.timezone ?? undefined,
      weekStart: input.weekStart ?? undefined,
      boardPageSize: input.boardPageSize ?? undefined,
      membersCanInvite: input.membersCanInvite ?? undefined,
    });
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid settings input');
    }

    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      parsed.data.organizationId,
      'org:update_settings',
    );
    const updated = await this.orgs.updateSettings(client, parsed.data.organizationId, {
      timezone: parsed.data.timezone,
      week_start: parsed.data.weekStart,
      board_page_size: parsed.data.boardPageSize,
      members_can_invite: parsed.data.membersCanInvite,
    });
    if (!updated) throw notFound('Organization settings not found');
    return updated;
  }

  async createLabel(
    client: PoolClient,
    userId: string,
    organizationId: string,
    name: string,
    color: string,
  ): Promise<LabelRow> {
    const parsed = labelSchema.safeParse({ name, color });
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid label input');
    }
    await authorizeOrgAction(client, this.memberships, userId, organizationId, 'label:write');

    const count = await this.labels.countByOrg(client, organizationId);
    if (count >= MAX_LABELS_PER_ORG) {
      throw conflict(`Organizations may have at most ${MAX_LABELS_PER_ORG} labels`);
    }

    try {
      return await this.labels.create(client, organizationId, parsed.data);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw conflict('A label with this name already exists in the organization');
      }
      throw err;
    }
  }

  async updateLabel(
    client: PoolClient,
    userId: string,
    labelId: string,
    name?: string | null,
    color?: string | null,
  ): Promise<LabelRow> {
    const existing = await this.labels.findById(client, labelId);
    if (!existing) throw notFound('Label not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'label:write',
    );

    const parsed = labelSchema.partial().safeParse({
      name: name ?? undefined,
      color: color ?? undefined,
    });
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid label update');
    }

    const updated = await this.labels.update(client, labelId, parsed.data);
    if (!updated) throw notFound('Label not found');
    return updated;
  }

  async deleteLabel(client: PoolClient, userId: string, labelId: string): Promise<boolean> {
    const existing = await this.labels.findById(client, labelId);
    if (!existing) throw notFound('Label not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'label:write',
    );
    return this.labels.delete(client, labelId);
  }
}
