import type { PoolClient } from 'pg';
import { z } from 'zod';
import { decodeCursorStrict, encodeCursor } from '../lib/cursor.js';
import { forbidden, invalidInput, notFound } from '../lib/errors.js';
import type {
  ActivityRepository,
  CommentRepository,
  LabelRepository,
  MembershipRepository,
  ProjectRepository,
  StatusRepository,
  TaskRepository,
} from '../repositories/index.js';
import {
  enumToPriority,
  taskSortMode,
  type ActivityCursorRow,
  type CommentRow,
  type LabelRow,
  type TaskFilter,
  type TaskRow,
  type TaskSummaryResult,
} from '../repositories/index.js';
import { authorizeOrgAction, canPerform, requireOrgMembership } from './authorization.js';

const MAX_FILTER_LIST = 50;

const filterSchema = z.object({
  statusIds: z.array(z.string().uuid()).max(MAX_FILTER_LIST).optional(),
  assigneeIds: z.array(z.string().uuid()).max(MAX_FILTER_LIST).optional(),
  unassignedOnly: z.boolean().optional(),
  priorities: z
    .array(z.enum(['NONE', 'LOW', 'MEDIUM', 'HIGH', 'URGENT']))
    .max(5)
    .optional(),
  dueBefore: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  dueAfter: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  overdue: z.boolean().optional(),
  search: z.string().optional(),
  labelIds: z.array(z.string().uuid()).max(MAX_FILTER_LIST).optional(),
});

const createTaskSchema = z.object({
  projectId: z.string().uuid(),
  statusId: z.string().uuid(),
  title: z.string().trim().min(1).max(500),
  description: z.string().max(20000).nullable().optional(),
  priority: z.enum(['NONE', 'LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('NONE'),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  afterTaskId: z.string().uuid().nullable().optional(),
});

const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  description: z.string().max(20000).nullable().optional(),
  priority: z.enum(['NONE', 'LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  expectedVersion: z.number().int().min(1),
});

const moveTaskSchema = z.object({
  statusId: z.string().uuid(),
  placement: z.enum(['BEFORE', 'AFTER']).nullable().optional(),
  siblingTaskId: z.string().uuid().nullable().optional(),
  expectedVersion: z.number().int().min(1),
});

export interface GraphqlTaskFilter {
  statusIds?: string[] | null;
  assigneeIds?: string[] | null;
  unassignedOnly?: boolean | null;
  priorities?: string[] | null;
  dueBefore?: string | null;
  dueAfter?: string | null;
  overdue?: boolean | null;
  search?: string | null;
  labelIds?: string[] | null;
}

function normalizeTaskFilter(raw: GraphqlTaskFilter | null | undefined): TaskFilter {
  if (!raw) return {};
  const parsed = filterSchema.safeParse({
    statusIds: raw.statusIds ?? undefined,
    assigneeIds: raw.assigneeIds ?? undefined,
    unassignedOnly: raw.unassignedOnly ?? undefined,
    priorities: raw.priorities ?? undefined,
    dueBefore: raw.dueBefore ?? undefined,
    dueAfter: raw.dueAfter ?? undefined,
    overdue: raw.overdue ?? undefined,
    search: raw.search ?? undefined,
    labelIds: raw.labelIds ?? undefined,
  });
  if (!parsed.success) {
    throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid task filter');
  }

  const data = parsed.data;
  if (data.unassignedOnly && data.assigneeIds && data.assigneeIds.length > 0) {
    throw invalidInput('Cannot combine unassignedOnly=true with non-empty assigneeIds');
  }

  let normalizedSearch: string | undefined;
  if (data.search !== undefined) {
    const trimmed = data.search.trim();
    if (trimmed.length > 0 && (trimmed.length < 2 || trimmed.length > 100)) {
      throw invalidInput('Search query must be between 2 and 100 characters');
    }
    if (trimmed.length >= 2) {
      normalizedSearch = trimmed;
    }
  }

  return {
    statusIds: data.statusIds?.length ? data.statusIds : undefined,
    assigneeIds: data.assigneeIds?.length ? data.assigneeIds : undefined,
    unassignedOnly: data.unassignedOnly ?? undefined,
    priorities: data.priorities?.length ? data.priorities.map(enumToPriority) : undefined,
    dueBefore: data.dueBefore,
    dueAfter: data.dueAfter,
    overdue: data.overdue ?? undefined,
    search: normalizedSearch,
    labelIds: data.labelIds?.length ? data.labelIds : undefined,
  };
}

export class TaskService {
  constructor(
    private readonly tasks: TaskRepository,
    private readonly projects: ProjectRepository,
    private readonly statuses: StatusRepository,
    private readonly memberships: MembershipRepository,
    private readonly labels: LabelRepository,
    private readonly comments: CommentRepository,
    private readonly activity: ActivityRepository,
  ) {}

  async getTask(client: PoolClient, userId: string, id: string): Promise<TaskRow | null> {
    if (!z.string().uuid().safeParse(id).success) return null;
    const task = await this.tasks.findById(client, id);
    if (!task) return null;
    await authorizeOrgAction(client, this.memberships, userId, task.organization_id, 'org:read');
    return task;
  }

  async listTasks(
    client: PoolClient,
    userId: string,
    args: {
      projectId?: string | null;
      filter?: GraphqlTaskFilter | null;
      first?: number | null;
      after?: string | null;
    },
  ) {
    const cappedFirst = Math.min(Math.max(args.first ?? 50, 1), 100);
    if (args.projectId) {
      if (!z.string().uuid().safeParse(args.projectId).success) {
        throw invalidInput('Invalid projectId');
      }
      const project = await this.projects.findById(client, args.projectId);
      if (!project) throw notFound('Project not found');
      await authorizeOrgAction(
        client,
        this.memberships,
        userId,
        project.organization_id,
        'org:read',
      );
    }

    const filter = normalizeTaskFilter(args.filter);
    const sortMode = taskSortMode(args.projectId ?? undefined, filter);
    if (args.after) {
      const cursor = decodeCursorStrict(args.after, 'task');
      if (cursor && (cursor.mode ?? '') !== sortMode) {
        throw invalidInput('Sort order changed; restart pagination');
      }
    }

    const { rows } = await this.tasks.findMany(client, {
      projectId: args.projectId ?? undefined,
      filter,
      first: cappedFirst,
      after: args.after ?? undefined,
    });

    const hasNextPage = rows.length > cappedFirst;
    const nodes = hasNextPage ? rows.slice(0, cappedFirst) : rows;
    const edges = nodes.map((node) => ({
      cursor: encodeCursor('task', node.cursor_key, node.id, sortMode),
      node,
    }));

    return {
      edges,
      nodes,
      pageInfo: {
        hasNextPage,
        hasPreviousPage: Boolean(args.after),
        startCursor: edges[0]?.cursor ?? null,
        endCursor: edges[edges.length - 1]?.cursor ?? null,
      },
      countArgs: { projectId: args.projectId ?? undefined, filter },
    };
  }

  async countTasks(
    client: PoolClient,
    countArgs: { projectId?: string; filter: TaskFilter },
  ): Promise<number> {
    return this.tasks.count(client, countArgs);
  }

  async getTaskSummary(
    client: PoolClient,
    userId: string,
    projectId: string,
    rawFilter?: GraphqlTaskFilter | null,
  ): Promise<TaskSummaryResult> {
    if (!z.string().uuid().safeParse(projectId).success) {
      throw invalidInput('Invalid projectId');
    }
    const project = await this.projects.findById(client, projectId);
    if (!project) throw notFound('Project not found');
    await authorizeOrgAction(client, this.memberships, userId, project.organization_id, 'org:read');

    const filter = normalizeTaskFilter(rawFilter);
    return this.tasks.getSummary(client, projectId, filter);
  }

  async createTask(
    client: PoolClient,
    userId: string,
    rawInput: {
      projectId: string;
      statusId: string;
      title: string;
      description?: string | null;
      priority?: string | null;
      assigneeId?: string | null;
      dueDate?: string | null;
      afterTaskId?: string | null;
    },
  ): Promise<TaskRow> {
    const parsed = createTaskSchema.safeParse({
      projectId: rawInput.projectId,
      statusId: rawInput.statusId,
      title: rawInput.title,
      description: rawInput.description,
      priority: rawInput.priority ?? 'NONE',
      assigneeId: rawInput.assigneeId,
      dueDate: rawInput.dueDate,
      afterTaskId: rawInput.afterTaskId,
    });
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid task input');
    }

    const project = await this.projects.findById(client, parsed.data.projectId);
    if (!project) throw notFound('Project not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      project.organization_id,
      'task:write',
    );

    const status = await this.statuses.findById(client, parsed.data.statusId);
    if (!status || status.project_id !== project.id) {
      throw notFound('Status not found in project');
    }

    if (parsed.data.assigneeId) {
      const assigneeMembership = await this.memberships.findByUserAndOrg(
        client,
        parsed.data.assigneeId,
        project.organization_id,
      );
      if (!assigneeMembership) {
        throw invalidInput('Assignee must belong to the task organization');
      }
    }

    return this.tasks.create(
      client,
      {
        projectId: parsed.data.projectId,
        statusId: parsed.data.statusId,
        title: parsed.data.title,
        description: parsed.data.description,
        priority: enumToPriority(parsed.data.priority),
        assigneeId: parsed.data.assigneeId,
        dueDate: parsed.data.dueDate,
        afterTaskId: parsed.data.afterTaskId,
      },
      project.organization_id,
      userId,
      status.category === 'completed',
    );
  }

  async updateTask(
    client: PoolClient,
    userId: string,
    taskId: string,
    rawInput: {
      title?: string | null;
      description?: string | null;
      priority?: string | null;
      assigneeId?: string | null;
      dueDate?: string | null;
      expectedVersion: number;
    },
  ): Promise<TaskRow> {
    const existing = await this.tasks.findById(client, taskId);
    if (!existing) throw notFound('Task not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'task:write',
    );

    const parsed = updateTaskSchema.safeParse({
      title: rawInput.title ?? undefined,
      description: rawInput.description,
      priority: rawInput.priority ?? undefined,
      assigneeId: rawInput.assigneeId,
      dueDate: rawInput.dueDate,
      expectedVersion: rawInput.expectedVersion,
    });
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid task update');
    }

    if (parsed.data.assigneeId) {
      const assigneeMembership = await this.memberships.findByUserAndOrg(
        client,
        parsed.data.assigneeId,
        existing.organization_id,
      );
      if (!assigneeMembership) {
        throw invalidInput('Assignee must belong to the task organization');
      }
    }

    const updated = await this.tasks.update(
      client,
      taskId,
      {
        title: parsed.data.title,
        description: parsed.data.description,
        priority: parsed.data.priority ? enumToPriority(parsed.data.priority) : undefined,
        assigneeId: parsed.data.assigneeId,
        dueDate: parsed.data.dueDate,
        expectedVersion: parsed.data.expectedVersion,
      },
      existing.organization_id,
      userId,
    );
    if (!updated) throw notFound('Task not found');
    return updated;
  }

  async moveTask(
    client: PoolClient,
    userId: string,
    taskId: string,
    rawInput: {
      statusId: string;
      placement?: 'BEFORE' | 'AFTER' | null;
      siblingTaskId?: string | null;
      expectedVersion: number;
    },
  ): Promise<TaskRow> {
    const existing = await this.tasks.findById(client, taskId);
    if (!existing) throw notFound('Task not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'task:write',
    );

    const parsed = moveTaskSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw invalidInput(parsed.error.issues[0]?.message ?? 'Invalid moveTask input');
    }

    if (parsed.data.placement && !parsed.data.siblingTaskId) {
      throw invalidInput('placement requires siblingTaskId');
    }

    const targetStatus = await this.statuses.findById(client, parsed.data.statusId);
    if (!targetStatus || targetStatus.project_id !== existing.project_id) {
      throw notFound('Target status not found in task project');
    }

    return this.tasks.move(
      client,
      taskId,
      parsed.data,
      existing.organization_id,
      userId,
      targetStatus.category,
    );
  }

  async deleteTask(client: PoolClient, userId: string, taskId: string): Promise<boolean> {
    const existing = await this.tasks.findById(client, taskId);
    if (!existing) throw notFound('Task not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'task:write',
    );
    return this.tasks.softDelete(client, taskId, existing.organization_id, userId);
  }

  async setTaskLabels(
    client: PoolClient,
    userId: string,
    taskId: string,
    labelIds: string[],
  ): Promise<TaskRow> {
    const existing = await this.tasks.findById(client, taskId);
    if (!existing) throw notFound('Task not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'task:write',
    );
    if (labelIds.length > MAX_FILTER_LIST) {
      throw invalidInput(`Cannot attach more than ${MAX_FILTER_LIST} labels`);
    }
    const labels: LabelRow[] = await this.labels.setTaskLabels(
      client,
      taskId,
      existing.organization_id,
      labelIds,
    );
    void labels;
    return existing;
  }

  async addComment(
    client: PoolClient,
    userId: string,
    taskId: string,
    body: string,
  ): Promise<CommentRow> {
    const trimmed = body.trim();
    if (!trimmed || trimmed.length > 10000) {
      throw invalidInput('Comment body must be 1–10000 characters');
    }
    const existing = await this.tasks.findById(client, taskId);
    if (!existing) throw notFound('Task not found');
    await authorizeOrgAction(
      client,
      this.memberships,
      userId,
      existing.organization_id,
      'comment:create',
    );
    const created = await this.comments.create(client, {
      taskId,
      organizationId: existing.organization_id,
      authorId: userId,
      body: trimmed,
    });
    await this.activity.write(client, {
      organizationId: existing.organization_id,
      taskId,
      actorId: userId,
      action: 'comment.created',
      newValue: { commentId: created.id },
    });
    return created;
  }

  async deleteComment(client: PoolClient, userId: string, commentId: string): Promise<boolean> {
    const existing = await this.comments.findById(client, commentId);
    if (!existing) throw notFound('Comment not found');
    const membership = await requireOrgMembership(
      client,
      this.memberships,
      userId,
      existing.organization_id,
    );
    const ownership = { actorId: userId, resourceOwnerId: existing.author_id };
    // Admins and owners moderate any comment; members (and anyone else) only their own.
    if (
      !canPerform(membership.role, 'comment:delete_any') &&
      !canPerform(membership.role, 'comment:delete_own', ownership)
    ) {
      throw forbidden('Your role does not permit deleting this comment');
    }
    return this.comments.delete(client, commentId);
  }

  async listComments(client: PoolClient, taskId: string, first = 50, after?: string | null) {
    const cappedFirst = Math.min(Math.max(first, 1), 100);
    if (after) decodeCursorStrict(after, 'comment');
    const rows = await this.comments.findByTask(client, taskId, cappedFirst, after ?? undefined);
    const hasNextPage = rows.length > cappedFirst;
    const nodes = hasNextPage ? rows.slice(0, cappedFirst) : rows;
    const edges = nodes.map((node) => ({
      cursor: encodeCursor('comment', node.cursor_key, node.id),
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
      totalCountLoader: () => this.comments.countByTask(client, taskId),
    };
  }

  async listActivity(client: PoolClient, taskId: string, first = 50, after?: string | null) {
    const cappedFirst = Math.min(Math.max(first, 1), 100);
    if (after) decodeCursorStrict(after, 'activity');
    const rows = await this.activity.findByTask(client, taskId, cappedFirst, after ?? undefined);
    const hasNextPage = rows.length > cappedFirst;
    const nodes = hasNextPage ? rows.slice(0, cappedFirst) : rows;
    const edges = nodes.map((node: ActivityCursorRow) => ({
      cursor: encodeCursor('activity', node.cursor_key, node.id),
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
      totalCountLoader: () => this.activity.countByTask(client, taskId),
    };
  }
}
