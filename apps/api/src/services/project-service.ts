import type { PoolClient } from 'pg';
import { z } from 'zod';
import { conflict, invalidInput, notFound } from '../lib/errors.js';
import type {
  MembershipRepository,
  ProjectRepository,
  StatusRepository,
} from '../repositories/index.js';
import { type ProjectRow, type StatusCategory, type StatusRow } from '../repositories/index.js';
import { authorizeOrgAction, requireOrgMembership } from './authorization.js';

const createProjectSchema = z.object({
  organizationId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  key: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2,6}$/, 'Project key must be 2–6 uppercase letters'),
  description: z.string().max(5000).nullable().optional(),
});

const statusSchema = z.object({
  name: z.string().trim().min(1).max(60),
  category: z.enum(['BACKLOG', 'UNSTARTED', 'STARTED', 'COMPLETED', 'CANCELED']),
});

const DEFAULT_STATUSES: Array<{ name: string; category: StatusCategory }> = [
  { name: 'Backlog', category: 'backlog' },
  { name: 'To do', category: 'unstarted' },
  { name: 'In progress', category: 'started' },
  { name: 'Done', category: 'completed' },
];

export class ProjectService {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly statuses: StatusRepository,
    private readonly memberships: MembershipRepository,
  ) {}

  async getProject(client: PoolClient, userId: string, id: string): Promise<ProjectRow | null> {
    if (!z.string().uuid().safeParse(id).success) return null;
    const project = await this.projects.findById(client, id);
    if (!project) return null;
    await requireOrgMembership(client, this.memberships, userId, project.organization_id);
    return project;
  }

  async createProject(
    client: PoolClient,
    userId: string,
    input: { organizationId: string; name: string; key: string; description?: string | null },
  ): Promise<ProjectRow> {
    const parsed = createProjectSchema.safeParse(input);
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid project input');
    }

    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      parsed.data.organizationId,
      'project:write',
    );

    try {
      const project = await this.projects.create(
        client,
        parsed.data.organizationId,
        {
          name: parsed.data.name,
          key: parsed.data.key,
          description: parsed.data.description ?? null,
        },
        userId,
      );

      for (const def of DEFAULT_STATUSES) {
        await this.statuses.create(client, {
          projectId: project.id,
          name: def.name,
          category: def.category,
        });
      }

      return project;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw conflict('A project with this key already exists in the organization');
      }
      throw err;
    }
  }

  async archiveProject(
    client: PoolClient,
    userId: string,
    projectId: string,
    archived: boolean,
  ): Promise<ProjectRow> {
    const existing = await this.projects.findById(client, projectId);
    if (!existing) throw notFound('Project not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'project:write',
    );
    const updated = await this.projects.archive(client, projectId, archived);
    if (!updated) throw notFound('Project not found');
    return updated;
  }

  async createStatus(
    client: PoolClient,
    userId: string,
    projectId: string,
    name: string,
    category: string,
  ): Promise<StatusRow> {
    const parsed = statusSchema.safeParse({ name, category });
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid status input');
    }
    const project = await this.projects.findById(client, projectId);
    if (!project) throw notFound('Project not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      project.organization_id,
      'status:write',
    );

    return this.statuses.create(client, {
      projectId,
      name: parsed.data.name,
      category: parsed.data.category.toLowerCase() as StatusCategory,
    });
  }

  async updateStatus(
    client: PoolClient,
    userId: string,
    statusId: string,
    name?: string | null,
    category?: string | null,
  ): Promise<StatusRow> {
    const existing = await this.statuses.findById(client, statusId);
    if (!existing) throw notFound('Status not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'status:write',
    );

    const parsed = statusSchema.partial().safeParse({
      name: name ?? undefined,
      category: category ?? undefined,
    });
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid status update');
    }

    const updated = await this.statuses.update(client, statusId, {
      name: parsed.data.name,
      category: parsed.data.category
        ? (parsed.data.category.toLowerCase() as StatusCategory)
        : undefined,
    });
    if (!updated) throw notFound('Status not found');
    return updated;
  }

  async reorderStatus(
    client: PoolClient,
    userId: string,
    statusId: string,
    afterStatusId?: string | null,
  ): Promise<StatusRow> {
    const existing = await this.statuses.findById(client, statusId);
    if (!existing) throw notFound('Status not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'status:write',
    );

    const updated = await this.statuses.reorder(client, statusId, afterStatusId ?? null);
    if (!updated) throw notFound('Status not found');
    return updated;
  }

  async deleteStatus(
    client: PoolClient,
    userId: string,
    statusId: string,
    reassignToStatusId?: string | null,
  ): Promise<boolean> {
    const existing = await this.statuses.findById(client, statusId);
    if (!existing) throw notFound('Status not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'status:write',
    );

    return this.statuses.delete(client, statusId, reassignToStatusId ?? null);
  }
}
