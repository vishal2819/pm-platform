import type { PoolClient } from 'pg';
import { BatchLoader } from '../lib/dataloader.js';
import type {
  LabelRepository,
  MembershipRepository,
  OrganizationRepository,
  ProjectRepository,
  StatusRepository,
  TaskRepository,
  UserRepository,
} from '../repositories/index.js';
import {
  type LabelRow,
  type MembershipRole,
  type OrgRow,
  type OrgSettingsRow,
  type ProjectRow,
  type StatusRow,
  type TaskRow,
  type UserRow,
} from '../repositories/index.js';

export interface RequestLoaders {
  userById: BatchLoader<string, UserRow | null>;
  projectById: BatchLoader<string, ProjectRow | null>;
  organizationById: BatchLoader<string, OrgRow | null>;
  orgSettingsByOrgId: BatchLoader<string, OrgSettingsRow | null>;
  statusById: BatchLoader<string, StatusRow | null>;
  statusesByProjectId: BatchLoader<string, StatusRow[]>;
  labelsByTaskId: BatchLoader<string, LabelRow[]>;
  labelsByOrgId: BatchLoader<string, LabelRow[]>;
  viewerRoleByOrgId: BatchLoader<string, MembershipRole | null>;
  taskById: BatchLoader<string, TaskRow | null>;
}

export interface RepositoryRegistry {
  users: UserRepository;
  organizations: OrganizationRepository;
  memberships: MembershipRepository;
  projects: ProjectRepository;
  statuses: StatusRepository;
  labels: LabelRepository;
  tasks: TaskRepository;
}

/** Creates per-request microtask batch loaders scoped to the authenticated transaction client. */
export function createRequestLoaders(
  client: PoolClient,
  userId: string,
  repos: RepositoryRegistry,
): RequestLoaders {
  return {
    userById: new BatchLoader<string, UserRow | null>(async (ids) => {
      const rows = await repos.users.findByIds(client, [...new Set(ids)]);
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ids.map((id) => byId.get(id) ?? null);
    }),

    projectById: new BatchLoader<string, ProjectRow | null>(async (ids) => {
      const rows = await repos.projects.findByIds(client, [...new Set(ids)]);
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ids.map((id) => byId.get(id) ?? null);
    }),

    organizationById: new BatchLoader<string, OrgRow | null>(async (ids) => {
      const rows = await repos.organizations.findByIds(client, [...new Set(ids)]);
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ids.map((id) => byId.get(id) ?? null);
    }),

    orgSettingsByOrgId: new BatchLoader<string, OrgSettingsRow | null>(async (orgIds) => {
      const rows = await repos.organizations.getSettingsByOrgIds(client, [...new Set(orgIds)]);
      const byId = new Map(rows.map((r) => [r.organization_id, r]));
      return orgIds.map((id) => byId.get(id) ?? null);
    }),

    statusById: new BatchLoader<string, StatusRow | null>(async (ids) => {
      const rows = await repos.statuses.findByIds(client, [...new Set(ids)]);
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ids.map((id) => byId.get(id) ?? null);
    }),

    statusesByProjectId: new BatchLoader<string, StatusRow[]>(async (projectIds) => {
      const rows = await repos.statuses.findByProjectIds(client, [...new Set(projectIds)]);
      const grouped = new Map<string, StatusRow[]>();
      for (const row of rows) {
        const list = grouped.get(row.project_id) ?? [];
        list.push(row);
        grouped.set(row.project_id, list);
      }
      return projectIds.map((id) => grouped.get(id) ?? []);
    }),

    labelsByTaskId: new BatchLoader<string, LabelRow[]>(async (taskIds) => {
      const rows = await repos.labels.findByTaskIds(client, [...new Set(taskIds)]);
      const grouped = new Map<string, LabelRow[]>();
      for (const row of rows) {
        const list = grouped.get(row.task_id) ?? [];
        list.push({
          id: row.id,
          organization_id: row.organization_id,
          name: row.name,
          color: row.color,
          created_at: row.created_at,
        });
        grouped.set(row.task_id, list);
      }
      return taskIds.map((id) => grouped.get(id) ?? []);
    }),

    labelsByOrgId: new BatchLoader<string, LabelRow[]>(async (orgIds) => {
      const rows = await repos.labels.findByOrgIds(client, [...new Set(orgIds)]);
      const grouped = new Map<string, LabelRow[]>();
      for (const row of rows) {
        const list = grouped.get(row.organization_id) ?? [];
        list.push(row);
        grouped.set(row.organization_id, list);
      }
      return orgIds.map((id) => grouped.get(id) ?? []);
    }),

    viewerRoleByOrgId: new BatchLoader<string, MembershipRole | null>(async (orgIds) => {
      const rows = await repos.memberships.findUserMembershipsByOrgIds(client, userId, [
        ...new Set(orgIds),
      ]);
      const byOrg = new Map(rows.map((r) => [r.organization_id, r.role]));
      return orgIds.map((id) => byOrg.get(id) ?? null);
    }),

    taskById: new BatchLoader<string, TaskRow | null>(async (ids) => {
      const rows = await repos.tasks.findByIds(client, [...new Set(ids)]);
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ids.map((id) => byId.get(id) ?? null);
    }),
  };
}
