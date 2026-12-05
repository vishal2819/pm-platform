import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSchema } from 'graphql-yoga';
import {
  ActivityRepository,
  CommentRepository,
  InvitationRepository,
  LabelRepository,
  MembershipRepository,
  OrganizationRepository,
  ProjectRepository,
  StatusRepository,
  TaskRepository,
  UserRepository,
  priorityToEnum,
} from '../repositories/index.js';
import { createRequestLoaders, type RequestLoaders } from '../services/loaders.js';
import { OrgService } from '../services/org-service.js';
import { ProjectService } from '../services/project-service.js';
import { TaskService } from '../services/task-service.js';
import { notFound } from '../lib/errors.js';
import { validateQueryLimits } from '../lib/graphql-security.js';
import type { YogaContext } from '../lib/context.js';

// ---------------------------------------------------------------------------
// Repository singleton instances (stateless; connection is provided per call)
// ---------------------------------------------------------------------------
const users = new UserRepository();
const orgs = new OrganizationRepository();
const memberships = new MembershipRepository();
const projects = new ProjectRepository();
const statuses = new StatusRepository();
const labels = new LabelRepository();
const tasks = new TaskRepository();
const comments = new CommentRepository();
const activity = new ActivityRepository();
const invitations = new InvitationRepository();

// ---------------------------------------------------------------------------
// Service factories (created per-request with the per-request client)
// ---------------------------------------------------------------------------
function makeOrgService() {
  return new OrgService(users, orgs, memberships, projects, labels, invitations, tasks, activity);
}

function makeProjectService() {
  return new ProjectService(projects, statuses, memberships);
}

function makeTaskService() {
  return new TaskService(tasks, projects, statuses, memberships, labels, comments, activity);
}

// ---------------------------------------------------------------------------
// SDL — read from disk so the design document and the running API stay in sync
// ---------------------------------------------------------------------------
const __dirname = fileURLToPath(new URL('.', import.meta.url));
// why: path is constructed from compile-time constants, not user input.
// eslint-disable-next-line security/detect-non-literal-fs-filename
const typeDefs = readFileSync(join(__dirname, '../../../../part1/schema.graphql'), 'utf8');

// ---------------------------------------------------------------------------
// Per-request DataLoaders
// ---------------------------------------------------------------------------
// Yoga creates one context object per request, so a WeakMap keyed by it gives every
// nested resolver the same loader instances (batched) while letting them be collected
// with the request. Creating loaders per field would defeat batching entirely.
const loadersByContext = new WeakMap<YogaContext, RequestLoaders>();

function loadersFor(ctx: YogaContext): RequestLoaders {
  let loaders = loadersByContext.get(ctx);
  if (!loaders) {
    loaders = createRequestLoaders(ctx.db.client, ctx.auth.userId, {
      users,
      organizations: orgs,
      memberships,
      projects,
      statuses,
      labels,
      tasks,
    });
    loadersByContext.set(ctx, loaders);
  }
  return loaders;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Converts a DB priority integer to the GraphQL enum string. */
function toPriorityEnum(n: number): string {
  return priorityToEnum(n);
}

/** Maps a DB role string (lowercase) to the GraphQL Role enum (uppercase). */
function toRoleEnum(role: string): string {
  return role.toUpperCase();
}

/** Maps a DB status category (lowercase) to the GraphQL StatusCategory enum. */
function toCategoryEnum(cat: string): string {
  return cat.toUpperCase();
}

/** Maps a DB invitation state to the GraphQL InvitationState enum. */
function toInvitationState(state: string): string {
  return state.toUpperCase();
}

// ---------------------------------------------------------------------------
// Resolvers
// ---------------------------------------------------------------------------

const resolvers = {
  // -------------------------------------------------------------------------
  // Scalars (pass through; Yoga handles unknown scalars as strings)
  // -------------------------------------------------------------------------
  DateTime: { serialize: (v: unknown) => v, parseValue: (v: unknown) => v },
  Date: { serialize: (v: unknown) => v, parseValue: (v: unknown) => v },
  JSON: { serialize: (v: unknown) => v, parseValue: (v: unknown) => v },

  // -------------------------------------------------------------------------
  // Query
  // -------------------------------------------------------------------------
  Query: {
    me: async (_parent: unknown, _args: unknown, ctx: YogaContext) => {
      const orgSvc = makeOrgService();
      const user = await orgSvc.getMe(ctx.db.client, ctx.auth.userId);
      return {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        timezone: user.timezone,
        createdAt: user.created_at,
      };
    },

    organizations: async (_parent: unknown, _args: unknown, ctx: YogaContext) => {
      const orgSvc = makeOrgService();
      return orgSvc.listOrganizations(ctx.db.client, ctx.auth.userId);
    },

    organization: async (_parent: unknown, args: { id: string }, ctx: YogaContext) => {
      const orgSvc = makeOrgService();
      return orgSvc.getOrganization(ctx.db.client, ctx.auth.userId, args.id);
    },

    project: async (_parent: unknown, args: { id: string }, ctx: YogaContext) => {
      const projectSvc = makeProjectService();
      return projectSvc.getProject(ctx.db.client, ctx.auth.userId, args.id);
    },

    task: async (_parent: unknown, args: { id: string }, ctx: YogaContext) => {
      const taskSvc = makeTaskService();
      return taskSvc.getTask(ctx.db.client, ctx.auth.userId, args.id);
    },

    tasks: async (
      _parent: unknown,
      args: {
        projectId?: string | null;
        filter?: unknown;
        first?: number | null;
        after?: string | null;
      },
      ctx: YogaContext,
    ) => {
      const taskSvc = makeTaskService();
      return taskSvc.listTasks(ctx.db.client, ctx.auth.userId, {
        projectId: args.projectId,
        // why: GraphQL scalar coercion ensures this is an object matching GraphqlTaskFilter
        filter: args.filter as Parameters<typeof taskSvc.listTasks>[2]['filter'],
        first: args.first,
        after: args.after,
      });
    },

    taskSummary: async (
      _parent: unknown,
      args: { projectId: string; filter?: unknown },
      ctx: YogaContext,
    ) => {
      const taskSvc = makeTaskService();
      // why: GraphQL scalar coercion ensures filter matches GraphqlTaskFilter
      return taskSvc.getTaskSummary(
        ctx.db.client,
        ctx.auth.userId,
        args.projectId,
        args.filter as Parameters<typeof taskSvc.getTaskSummary>[3],
      );
    },
  },

  // -------------------------------------------------------------------------
  // Mutation
  // -------------------------------------------------------------------------
  Mutation: {
    createOrganization: async (
      _parent: unknown,
      args: { name: string; slug: string },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      return orgSvc.createOrganization(ctx.db.client, ctx.auth.userId, args);
    },

    inviteMember: async (
      _parent: unknown,
      args: { organizationId: string; email: string; role: string },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      return orgSvc.inviteMember(ctx.db.client, ctx.auth.userId, args);
    },

    revokeInvitation: async (
      _parent: unknown,
      args: { invitationId: string },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      return orgSvc.revokeInvitation(ctx.db.client, ctx.auth.userId, args.invitationId);
    },

    acceptInvitation: async (_parent: unknown, args: { token: string }, ctx: YogaContext) => {
      const orgSvc = makeOrgService();
      const membership = await orgSvc.acceptInvitation(ctx.db.client, ctx.auth.userId, args.token);
      return {
        role: toRoleEnum(membership.role),
        createdAt: membership.created_at,
        // nested org/user resolved by Membership resolvers
        _orgId: membership.organization_id,
        _userId: membership.user_id,
      };
    },

    updateMemberRole: async (
      _parent: unknown,
      args: { organizationId: string; userId: string; role: string },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      const membership = await orgSvc.updateMemberRole(
        ctx.db.client,
        ctx.auth.userId,
        args.organizationId,
        args.userId,
        args.role,
      );
      return {
        role: toRoleEnum(membership.role),
        createdAt: membership.created_at,
        _orgId: membership.organization_id,
        _userId: membership.user_id,
      };
    },

    removeMember: async (
      _parent: unknown,
      args: { organizationId: string; userId: string },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      return orgSvc.removeMember(ctx.db.client, ctx.auth.userId, args.organizationId, args.userId);
    },

    updateOrganizationSettings: async (
      _parent: unknown,
      args: {
        organizationId: string;
        timezone?: string | null;
        weekStart?: number | null;
        boardPageSize?: number | null;
        membersCanInvite?: boolean | null;
      },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      const settings = await orgSvc.updateSettings(ctx.db.client, ctx.auth.userId, args);
      return {
        timezone: settings.timezone,
        weekStart: settings.week_start,
        boardPageSize: settings.board_page_size,
        membersCanInvite: settings.members_can_invite,
      };
    },

    createProject: async (
      _parent: unknown,
      args: { organizationId: string; name: string; key: string; description?: string | null },
      ctx: YogaContext,
    ) => {
      const projectSvc = makeProjectService();
      return projectSvc.createProject(ctx.db.client, ctx.auth.userId, args);
    },

    archiveProject: async (
      _parent: unknown,
      args: { projectId: string; archived: boolean },
      ctx: YogaContext,
    ) => {
      const projectSvc = makeProjectService();
      return projectSvc.archiveProject(
        ctx.db.client,
        ctx.auth.userId,
        args.projectId,
        args.archived,
      );
    },

    createStatus: async (
      _parent: unknown,
      args: { projectId: string; name: string; category: string },
      ctx: YogaContext,
    ) => {
      const projectSvc = makeProjectService();
      return projectSvc.createStatus(
        ctx.db.client,
        ctx.auth.userId,
        args.projectId,
        args.name,
        args.category,
      );
    },

    updateStatus: async (
      _parent: unknown,
      args: { statusId: string; name?: string | null; category?: string | null },
      ctx: YogaContext,
    ) => {
      const projectSvc = makeProjectService();
      return projectSvc.updateStatus(
        ctx.db.client,
        ctx.auth.userId,
        args.statusId,
        args.name,
        args.category,
      );
    },

    reorderStatus: async (
      _parent: unknown,
      args: { statusId: string; afterStatusId?: string | null },
      ctx: YogaContext,
    ) => {
      const projectSvc = makeProjectService();
      return projectSvc.reorderStatus(
        ctx.db.client,
        ctx.auth.userId,
        args.statusId,
        args.afterStatusId,
      );
    },

    deleteStatus: async (
      _parent: unknown,
      args: { statusId: string; reassignToStatusId?: string | null },
      ctx: YogaContext,
    ) => {
      const projectSvc = makeProjectService();
      return projectSvc.deleteStatus(
        ctx.db.client,
        ctx.auth.userId,
        args.statusId,
        args.reassignToStatusId,
      );
    },

    createLabel: async (
      _parent: unknown,
      args: { organizationId: string; name: string; color: string },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      return orgSvc.createLabel(
        ctx.db.client,
        ctx.auth.userId,
        args.organizationId,
        args.name,
        args.color,
      );
    },

    updateLabel: async (
      _parent: unknown,
      args: { labelId: string; name?: string | null; color?: string | null },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      return orgSvc.updateLabel(
        ctx.db.client,
        ctx.auth.userId,
        args.labelId,
        args.name,
        args.color,
      );
    },

    deleteLabel: async (_parent: unknown, args: { labelId: string }, ctx: YogaContext) => {
      const orgSvc = makeOrgService();
      return orgSvc.deleteLabel(ctx.db.client, ctx.auth.userId, args.labelId);
    },

    setTaskLabels: async (
      _parent: unknown,
      args: { taskId: string; labelIds: string[] },
      ctx: YogaContext,
    ) => {
      const taskSvc = makeTaskService();
      return taskSvc.setTaskLabels(ctx.db.client, ctx.auth.userId, args.taskId, args.labelIds);
    },

    createTask: async (
      _parent: unknown,
      args: { input: Parameters<TaskService['createTask']>[2] },
      ctx: YogaContext,
    ) => {
      const taskSvc = makeTaskService();
      return taskSvc.createTask(ctx.db.client, ctx.auth.userId, args.input);
    },

    updateTask: async (
      _parent: unknown,
      args: { taskId: string; input: Parameters<TaskService['updateTask']>[3] },
      ctx: YogaContext,
    ) => {
      const taskSvc = makeTaskService();
      return taskSvc.updateTask(ctx.db.client, ctx.auth.userId, args.taskId, args.input);
    },

    moveTask: async (
      _parent: unknown,
      args: {
        taskId: string;
        input: {
          statusId: string;
          placement?: string | null;
          siblingTaskId?: string | null;
          expectedVersion: number;
        };
      },
      ctx: YogaContext,
    ) => {
      const taskSvc = makeTaskService();
      return taskSvc.moveTask(ctx.db.client, ctx.auth.userId, args.taskId, {
        statusId: args.input.statusId,
        placement: args.input.placement as 'BEFORE' | 'AFTER' | null | undefined,
        siblingTaskId: args.input.siblingTaskId,
        expectedVersion: args.input.expectedVersion,
      });
    },

    deleteTask: async (_parent: unknown, args: { taskId: string }, ctx: YogaContext) => {
      const taskSvc = makeTaskService();
      return taskSvc.deleteTask(ctx.db.client, ctx.auth.userId, args.taskId);
    },

    addComment: async (
      _parent: unknown,
      args: { input: { taskId: string; body: string } },
      ctx: YogaContext,
    ) => {
      const taskSvc = makeTaskService();
      return taskSvc.addComment(ctx.db.client, ctx.auth.userId, args.input.taskId, args.input.body);
    },

    deleteComment: async (_parent: unknown, args: { commentId: string }, ctx: YogaContext) => {
      const taskSvc = makeTaskService();
      return taskSvc.deleteComment(ctx.db.client, ctx.auth.userId, args.commentId);
    },
  },

  // -------------------------------------------------------------------------
  // Task — scalar mapping + loader-driven nested fields
  // -------------------------------------------------------------------------
  Task: {
    priority: (parent: { priority: number | string }) =>
      typeof parent.priority === 'number' ? toPriorityEnum(parent.priority) : parent.priority,

    dueDate: (parent: { due_date?: string | null; dueDate?: string | null }) =>
      parent.dueDate ?? parent.due_date ?? null,

    createdAt: (parent: { created_at?: string; createdAt?: string }) =>
      parent.createdAt ?? parent.created_at,

    updatedAt: (parent: { updated_at?: string; updatedAt?: string }) =>
      parent.updatedAt ?? parent.updated_at,

    project: async (parent: { project_id?: string }, _args: unknown, ctx: YogaContext) => {
      if (!parent.project_id) return null;
      const loaders = loadersFor(ctx);
      return loaders.projectById.load(parent.project_id);
    },

    status: async (parent: { status_id?: string }, _args: unknown, ctx: YogaContext) => {
      if (!parent.status_id) return null;
      const loaders = loadersFor(ctx);
      return loaders.statusById.load(parent.status_id);
    },

    assignee: async (parent: { assignee_id?: string | null }, _args: unknown, ctx: YogaContext) => {
      if (!parent.assignee_id) return null;
      const loaders = loadersFor(ctx);
      const user = await loaders.userById.load(parent.assignee_id);
      if (!user) return null;
      return {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        timezone: user.timezone,
        createdAt: user.created_at,
      };
    },

    labels: async (parent: { id: string }, _args: unknown, ctx: YogaContext) => {
      const loaders = loadersFor(ctx);
      return loaders.labelsByTaskId.load(parent.id);
    },

    comments: async (
      parent: { id: string },
      args: { first?: number | null; after?: string | null },
      ctx: YogaContext,
    ) => {
      const taskSvc = makeTaskService();
      const result = await taskSvc.listComments(
        ctx.db.client,
        parent.id,
        args.first ?? 50,
        args.after,
      );
      return {
        edges: result.edges.map((e) => ({
          cursor: e.cursor,
          node: e.node,
        })),
        nodes: result.nodes,
        pageInfo: result.pageInfo,
        totalCount: null as number | null,
        _totalCountLoader: result.totalCountLoader,
      };
    },

    activity: async (
      parent: { id: string },
      args: { first?: number | null; after?: string | null },
      ctx: YogaContext,
    ) => {
      const taskSvc = makeTaskService();
      const result = await taskSvc.listActivity(
        ctx.db.client,
        parent.id,
        args.first ?? 50,
        args.after,
      );
      return {
        edges: result.edges.map((e) => ({
          cursor: e.cursor,
          node: e.node,
        })),
        nodes: result.nodes,
        pageInfo: result.pageInfo,
        totalCount: null as number | null,
        _totalCountLoader: result.totalCountLoader,
      };
    },
  },

  // -------------------------------------------------------------------------
  // ProjectStatus
  // -------------------------------------------------------------------------
  ProjectStatus: {
    category: (parent: { category: string }) => toCategoryEnum(parent.category),
    sortOrder: (parent: { sort_order?: number; sortOrder?: number }) =>
      parent.sortOrder ?? parent.sort_order ?? 0,
  },

  // -------------------------------------------------------------------------
  // Project
  // -------------------------------------------------------------------------
  Project: {
    createdAt: (parent: { created_at?: string; createdAt?: string }) =>
      parent.createdAt ?? parent.created_at,
    updatedAt: (parent: { updated_at?: string; updatedAt?: string }) =>
      parent.updatedAt ?? parent.updated_at,
    archivedAt: (parent: { archived_at?: string | null; archivedAt?: string | null }) =>
      parent.archivedAt ?? parent.archived_at ?? null,

    organization: async (
      parent: { organization_id?: string },
      _args: unknown,
      ctx: YogaContext,
    ) => {
      if (!parent.organization_id) return null;
      const loaders = loadersFor(ctx);
      const org = await loaders.organizationById.load(parent.organization_id);
      if (!org) throw notFound('Organization not found');
      return org;
    },

    statuses: async (parent: { id: string }, _args: unknown, ctx: YogaContext) => {
      const loaders = loadersFor(ctx);
      const rows = await loaders.statusesByProjectId.load(parent.id);
      return rows.sort((a, b) => a.sort_order - b.sort_order);
    },
  },

  // -------------------------------------------------------------------------
  // Organization — nested connections and viewer role resolve via per-request loaders
  // -------------------------------------------------------------------------
  Organization: {
    createdAt: (parent: { created_at?: string; createdAt?: string }) =>
      parent.createdAt ?? parent.created_at,
    updatedAt: (parent: { updated_at?: string; updatedAt?: string }) =>
      parent.updatedAt ?? parent.updated_at,

    viewerRole: async (parent: { id: string }, _args: unknown, ctx: YogaContext) => {
      const loaders = loadersFor(ctx);
      const role = await loaders.viewerRoleByOrgId.load(parent.id);
      return role ? toRoleEnum(role) : 'VIEWER';
    },

    settings: async (parent: { id: string }, _args: unknown, ctx: YogaContext) => {
      const loaders = loadersFor(ctx);
      const s = await loaders.orgSettingsByOrgId.load(parent.id);
      if (!s) throw notFound('Organization settings not found');
      return {
        timezone: s.timezone,
        weekStart: s.week_start,
        boardPageSize: s.board_page_size,
        membersCanInvite: s.members_can_invite,
      };
    },

    members: async (
      parent: { id: string },
      args: { first?: number | null; after?: string | null },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      const result = await orgSvc.listMembers(
        ctx.db.client,
        ctx.auth.userId,
        parent.id,
        args.first ?? 50,
        args.after,
      );
      return {
        edges: result.edges.map((e) => ({
          cursor: e.cursor,
          node: {
            role: toRoleEnum(e.node.role),
            createdAt: e.node.created_at,
            _orgId: e.node.organization_id,
            _userId: e.node.user_id,
          },
        })),
        nodes: result.nodes.map((n) => ({
          role: toRoleEnum(n.role),
          createdAt: n.created_at,
          _orgId: n.organization_id,
          _userId: n.user_id,
        })),
        pageInfo: result.pageInfo,
        totalCount: null as number | null,
        _orgId: parent.id,
      };
    },

    projects: async (
      parent: { id: string },
      args: { first?: number | null; after?: string | null },
      ctx: YogaContext,
    ) => {
      const orgSvc = makeOrgService();
      const result = await orgSvc.listProjects(
        ctx.db.client,
        ctx.auth.userId,
        parent.id,
        args.first ?? 50,
        args.after,
      );
      return {
        edges: result.edges.map((e) => ({ cursor: e.cursor, node: e.node })),
        nodes: result.nodes,
        pageInfo: result.pageInfo,
        totalCount: null as number | null,
        _orgId: parent.id,
      };
    },

    labels: async (parent: { id: string }, _args: unknown, ctx: YogaContext) => {
      const loaders = loadersFor(ctx);
      // SDL contract: at most 100 organization labels (creation is capped too; this is a
      // read-side guard so a direct-SQL outlier can never exceed the documented bound).
      const rows = await loaders.labelsByOrgId.load(parent.id);
      return rows.slice(0, 100);
    },
  },

  // -------------------------------------------------------------------------
  // Membership — nested user and organization via loaders
  // -------------------------------------------------------------------------
  Membership: {
    user: async (parent: { _userId?: string }, _args: unknown, ctx: YogaContext) => {
      if (!parent._userId) return null;
      const loaders = loadersFor(ctx);
      const user = await loaders.userById.load(parent._userId);
      if (!user) return null;
      return {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        timezone: user.timezone,
        createdAt: user.created_at,
      };
    },

    organization: async (parent: { _orgId?: string }, _args: unknown, ctx: YogaContext) => {
      if (!parent._orgId) return null;
      const loaders = loadersFor(ctx);
      const org = await loaders.organizationById.load(parent._orgId);
      if (!org) throw notFound('Organization not found');
      return org;
    },
  },

  // -------------------------------------------------------------------------
  // User — camelCase mapping
  // -------------------------------------------------------------------------
  User: {
    displayName: (parent: { display_name?: string; displayName?: string }) =>
      parent.displayName ?? parent.display_name ?? '',
    createdAt: (parent: { created_at?: string; createdAt?: string }) =>
      parent.createdAt ?? parent.created_at,
  },

  // -------------------------------------------------------------------------
  // Comment
  // -------------------------------------------------------------------------
  Comment: {
    createdAt: (parent: { created_at?: string; createdAt?: string }) =>
      parent.createdAt ?? parent.created_at,
    updatedAt: (parent: { updated_at?: string; updatedAt?: string }) =>
      parent.updatedAt ?? parent.updated_at,
    body: (parent: { body: string }) => parent.body,

    task: async (parent: { task_id?: string | null }, _args: unknown, ctx: YogaContext) => {
      if (!parent.task_id) return null;
      const loaders = loadersFor(ctx);
      return loaders.taskById.load(parent.task_id);
    },

    author: async (parent: { author_id?: string | null }, _args: unknown, ctx: YogaContext) => {
      if (!parent.author_id) return null;
      const loaders = loadersFor(ctx);
      const user = await loaders.userById.load(parent.author_id);
      if (!user) return null;
      return {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        timezone: user.timezone,
        createdAt: user.created_at,
      };
    },
  },

  // -------------------------------------------------------------------------
  // ActivityEntry
  // -------------------------------------------------------------------------
  ActivityEntry: {
    createdAt: (parent: { created_at?: string; createdAt?: string }) =>
      parent.createdAt ?? parent.created_at,
    action: (parent: { action: string }) => parent.action,
    field: (parent: { field?: string | null }) => parent.field ?? null,
    oldValue: (parent: { old_value?: unknown; oldValue?: unknown }) =>
      parent.oldValue ?? parent.old_value ?? null,
    newValue: (parent: { new_value?: unknown; newValue?: unknown }) =>
      parent.newValue ?? parent.new_value ?? null,

    task: async (parent: { task_id?: string | null }, _args: unknown, ctx: YogaContext) => {
      if (!parent.task_id) return null;
      const loaders = loadersFor(ctx);
      return loaders.taskById.load(parent.task_id);
    },

    actor: async (parent: { actor_id?: string | null }, _args: unknown, ctx: YogaContext) => {
      if (!parent.actor_id) return null;
      const loaders = loadersFor(ctx);
      const user = await loaders.userById.load(parent.actor_id);
      if (!user) return null;
      return {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        timezone: user.timezone,
        createdAt: user.created_at,
      };
    },
  },

  // -------------------------------------------------------------------------
  // Invitation
  // -------------------------------------------------------------------------
  Invitation: {
    createdAt: (parent: { created_at?: string; createdAt?: string }) =>
      parent.createdAt ?? parent.created_at,
    expiresAt: (parent: { expires_at?: string; expiresAt?: string }) =>
      parent.expiresAt ?? parent.expires_at ?? '',
    acceptedAt: (parent: { accepted_at?: string | null; acceptedAt?: string | null }) =>
      parent.acceptedAt ?? parent.accepted_at ?? null,
    state: (parent: { state: string }) => toInvitationState(parent.state),
    role: (parent: { role: string }) => toRoleEnum(parent.role),
    email: (parent: { email: string }) => parent.email,

    invitedBy: async (parent: { invited_by?: string | null }, _args: unknown, ctx: YogaContext) => {
      if (!parent.invited_by) return null;
      const loaders = loadersFor(ctx);
      const user = await loaders.userById.load(parent.invited_by);
      if (!user) return null;
      return {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        timezone: user.timezone,
        createdAt: user.created_at,
      };
    },
  },

  // -------------------------------------------------------------------------
  // Connection totalCount fields (resolved lazily via _totalCountLoader)
  // -------------------------------------------------------------------------
  CommentConnection: {
    totalCount: async (parent: { _totalCountLoader?: () => Promise<number> }) => {
      if (!parent._totalCountLoader) return null;
      return parent._totalCountLoader();
    },
  },

  ActivityConnection: {
    totalCount: async (parent: { _totalCountLoader?: () => Promise<number> }) => {
      if (!parent._totalCountLoader) return null;
      return parent._totalCountLoader();
    },
  },

  MembershipConnection: {
    totalCount: async (parent: { _orgId?: string }, _args: unknown, ctx: YogaContext) => {
      if (!parent._orgId) return null;
      const orgSvc = makeOrgService();
      return orgSvc.countMembers(ctx.db.client, parent._orgId);
    },
  },

  ProjectConnection: {
    totalCount: async (parent: { _orgId?: string }, _args: unknown, ctx: YogaContext) => {
      if (!parent._orgId) return null;
      const orgSvc = makeOrgService();
      return orgSvc.countProjects(ctx.db.client, parent._orgId);
    },
  },

  TaskConnection: {
    totalCount: async (
      parent: { countArgs?: { projectId?: string; filter: unknown } },
      _args: unknown,
      ctx: YogaContext,
    ) => {
      if (!parent.countArgs) return null;
      const taskSvc = makeTaskService();
      return taskSvc.countTasks(
        ctx.db.client,
        // why: countArgs is built by listTasks and always has the right TaskFilter shape
        parent.countArgs as Parameters<typeof taskSvc.countTasks>[1],
      );
    },
  },

  // -------------------------------------------------------------------------
  // TaskSummary — map snake_case repo results to camelCase SDL
  // -------------------------------------------------------------------------
  TaskSummary: {
    byStatus: async (
      parent: { byStatus: Array<{ status_id: string; count: number }> },
      _args: unknown,
      ctx: YogaContext,
    ) => {
      const loaders = loadersFor(ctx);
      return Promise.all(
        parent.byStatus.map(async (bucket) => {
          const status = await loaders.statusById.load(bucket.status_id);
          return { status, count: bucket.count };
        }),
      );
    },

    byPriority: (parent: { byPriority: Array<{ priority: number; count: number }> }) =>
      parent.byPriority.map((b) => ({ priority: toPriorityEnum(b.priority), count: b.count })),

    byAssignee: async (
      parent: { byAssignee: Array<{ assignee_id: string | null; count: number }> },
      _args: unknown,
      ctx: YogaContext,
    ) => {
      const loaders = loadersFor(ctx);
      return Promise.all(
        parent.byAssignee.map(async (bucket) => {
          if (!bucket.assignee_id) return { assignee: null, count: bucket.count };
          const user = await loaders.userById.load(bucket.assignee_id);
          return {
            assignee: user
              ? {
                  id: user.id,
                  email: user.email,
                  displayName: user.display_name,
                  timezone: user.timezone,
                  createdAt: user.created_at,
                }
              : null,
            count: bucket.count,
          };
        }),
      );
    },
  },
};

// ---------------------------------------------------------------------------
// Schema export
// ---------------------------------------------------------------------------

/**
 * Production schema: SDL read from part1/schema.graphql, resolvers wired to services
 * and per-request loaders. The bootstrap `health` query is replaced.
 *
 * Context type is YogaContext (auth + db.client).
 * Query limits (depth, cost) are enforced via validateQueryLimits in server.ts.
 */
export const schema = createSchema({
  typeDefs,
  resolvers,
});

/** Exported for use in server.ts validationRules hook. */
export { validateQueryLimits };
