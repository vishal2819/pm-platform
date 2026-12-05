import type { Pool } from 'pg';

export const STATUS_DEFS = [
  { name: 'backlog', category: 'backlog' },
  { name: 'unstarted', category: 'unstarted' },
  { name: 'started', category: 'started' },
  { name: 'completed', category: 'completed' },
  { name: 'canceled', category: 'canceled' },
] as const;

export interface ProjectSeed {
  projectId: string;
  statuses: Record<(typeof STATUS_DEFS)[number]['name'], string>;
}

/**
 * Inserts a project and its five default statuses using the owner connection (fixtures are
 * allowed to bypass RLS; the app role could not create a project without an org membership).
 */
export async function createProject(
  pool: Pool,
  orgId: string,
  createdBy: string,
  key: string,
): Promise<ProjectSeed> {
  const project = await pool.query<{ id: string }>(
    `INSERT INTO projects (organization_id, name, key, created_by)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [orgId, `Project ${key}`, key, createdBy],
  );
  const projectId = project.rows[0]!.id;

  const statuses = {} as ProjectSeed['statuses'];
  for (const [index, def] of STATUS_DEFS.entries()) {
    const status = await pool.query<{ id: string }>(
      `INSERT INTO project_statuses (organization_id, project_id, name, category, sort_order)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [orgId, projectId, def.name, def.category, index],
    );
    statuses[def.name] = status.rows[0]!.id;
  }
  return { projectId, statuses };
}

export interface TaskSeed {
  orgId: string;
  projectId: string;
  statusId: string;
  title: string;
  createdBy: string;
  assigneeId?: string | null;
  position?: string;
  dueDate?: string | null;
  /** Explicit `timestamptz` text, for pagination tests that need microsecond order. */
  createdAt?: string;
}

export async function createTask(pool: Pool, task: TaskSeed): Promise<string> {
  const row = await pool.query<{ id: string }>(
    `INSERT INTO tasks
       (organization_id, project_id, status_id, title, created_by, assignee_id, position, due_date, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, now()))
     RETURNING id`,
    [
      task.orgId,
      task.projectId,
      task.statusId,
      task.title,
      task.createdBy,
      task.assigneeId ?? null,
      task.position ?? '000001',
      task.dueDate ?? null,
      task.createdAt ?? null,
    ],
  );
  return row.rows[0]!.id;
}

export async function createLabel(
  pool: Pool,
  orgId: string,
  name: string,
  color = '#3366ff',
): Promise<string> {
  const row = await pool.query<{ id: string }>(
    `INSERT INTO labels (organization_id, name, color) VALUES ($1, $2, $3) RETURNING id`,
    [orgId, name, color],
  );
  return row.rows[0]!.id;
}

export async function attachLabels(
  pool: Pool,
  orgId: string,
  taskIds: string[],
  labelIds: string[],
): Promise<void> {
  if (taskIds.length === 0 || labelIds.length === 0) return;
  await pool.query(
    `INSERT INTO task_labels (organization_id, task_id, label_id)
     SELECT $1, t, l FROM unnest($2::uuid[]) AS t CROSS JOIN unnest($3::uuid[]) AS l
     ON CONFLICT DO NOTHING`,
    [orgId, taskIds, labelIds],
  );
}
