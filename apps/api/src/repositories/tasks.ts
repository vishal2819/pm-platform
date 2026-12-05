import type { PoolClient } from 'pg';
import type { KeysetParamCast } from '../lib/cursor.js';
import { conflict, notFound } from '../lib/errors.js';
import { BaseRepository, type TaskFilter } from './base.js';

export interface TaskRow extends Record<string, unknown> {
  id: string;
  organization_id: string;
  project_id: string;
  status_id: string;
  title: string;
  description: string | null;
  priority: number;
  assignee_id: string | null;
  due_date: string | null;
  position: string;
  version: number;
  created_by: string | null;
  completed_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  /** Exact DB text of the active sort column, present only on keyset list rows. */
  cursor_key?: string;
}

/** List row carrying the exact sort-key text used to sign the keyset cursor. */
export type TaskCursorRow = TaskRow & { cursor_key: string };

export type TaskSortMode = 'created_at' | 'due_date' | 'position';

/** Single source of truth for which column orders a task list. */
export function taskSortMode(projectId: string | undefined, filter: TaskFilter): TaskSortMode {
  if (filter.overdue) return 'due_date';
  if (projectId && filter.statusIds?.length === 1) return 'position';
  return 'created_at';
}

interface TaskSortSpec {
  primaryColumn: string;
  orderBy: string;
  cursorKeyExpr: string;
  primaryParamCast: KeysetParamCast;
}

const TASK_SORT_SPECS: Record<TaskSortMode, TaskSortSpec> = {
  created_at: {
    primaryColumn: 't.created_at',
    orderBy: 't.created_at ASC, t.id ASC',
    // Exact text form of the sort key: pg would hand back a JS Date for timestamptz/date and
    // truncate microseconds, so the cursor must be signed from the DB's own text.
    cursorKeyExpr: 't.created_at::text',
    primaryParamCast: '::timestamptz',
  },
  due_date: {
    primaryColumn: 't.due_date',
    orderBy: 't.due_date ASC, t.id ASC',
    cursorKeyExpr: 't.due_date::text',
    primaryParamCast: '::date',
  },
  position: {
    primaryColumn: 't.position',
    orderBy: 't.position ASC, t.id ASC',
    cursorKeyExpr: 't.position',
    primaryParamCast: '',
  },
};

export interface TaskCreateInput {
  projectId: string;
  statusId: string;
  title: string;
  description?: string | null;
  priority?: number;
  assigneeId?: string | null;
  dueDate?: string | null;
  afterTaskId?: string | null;
}

export interface TaskUpdateInput {
  title?: string;
  description?: string | null;
  priority?: number;
  assigneeId?: string | null;
  dueDate?: string | null;
  expectedVersion: number;
}

export interface TaskMoveInput {
  statusId: string;
  placement?: 'BEFORE' | 'AFTER' | null;
  siblingTaskId?: string | null;
  expectedVersion: number;
}

export interface TaskSummaryResult {
  total: number;
  overdue: number;
  byStatus: Array<{ status_id: string; count: number }>;
  byPriority: Array<{ priority: number; count: number }>;
  byAssignee: Array<{ assignee_id: string | null; count: number }>;
}

const PRIORITY_NAMES = ['NONE', 'LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;

export function priorityToEnum(priority: number): (typeof PRIORITY_NAMES)[number] {
  // eslint-disable-next-line security/detect-object-injection
  return PRIORITY_NAMES[priority] ?? 'NONE';
}

export function enumToPriority(value: string): number {
  const idx = PRIORITY_NAMES.indexOf(value as (typeof PRIORITY_NAMES)[number]);
  return idx >= 0 ? idx : 0;
}

interface FilterClauseResult {
  cteSql: string;
  whereSql: string;
  params: unknown[];
  nextParamIndex: number;
}

export class TaskRepository extends BaseRepository {
  /** Shared parameterized filter builder used by `findMany`, `count`, and `getSummary`. */
  private async buildTaskFilterClause(
    client: PoolClient,
    options: { projectId?: string; filter?: TaskFilter },
  ): Promise<FilterClauseResult> {
    const { projectId, filter = {} } = options;
    const conditions: string[] = [
      't.deleted_at IS NULL',
      't.organization_id IN (SELECT app.current_org_ids())',
    ];
    const params: unknown[] = [];
    let paramIndex = 1;
    let cteSql = '';

    if (projectId) {
      conditions.push(`t.project_id = $${paramIndex++}`);
      params.push(projectId);
    }

    if (filter.statusIds?.length) {
      conditions.push(`t.status_id = ANY($${paramIndex++}::uuid[])`);
      params.push(filter.statusIds);
    }

    if (filter.assigneeIds?.length) {
      conditions.push(`t.assignee_id = ANY($${paramIndex++}::uuid[])`);
      params.push(filter.assigneeIds);
    }

    if (filter.unassignedOnly) {
      conditions.push('t.assignee_id IS NULL');
    }

    if (filter.priorities?.length) {
      conditions.push(`t.priority = ANY($${paramIndex++}::smallint[])`);
      params.push(filter.priorities);
    }

    if (filter.labelIds?.length) {
      conditions.push(`
        EXISTS (
          SELECT 1 FROM task_labels tl
          WHERE tl.task_id = t.id
            AND tl.organization_id = t.organization_id
            AND tl.label_id = ANY($${paramIndex++}::uuid[])
        )
      `);
      params.push(filter.labelIds);
    }

    if (filter.dueBefore) {
      conditions.push(`t.due_date <= $${paramIndex++}::date`);
      params.push(filter.dueBefore);
    }

    if (filter.dueAfter) {
      conditions.push(`t.due_date >= $${paramIndex++}::date`);
      params.push(filter.dueAfter);
    }

    if (filter.overdue) {
      conditions.push('t.completed_at IS NULL');
      conditions.push('t.due_date IS NOT NULL');
      if (projectId) {
        const todayRow = await this.executeOne<{ today: string }>(
          client,
          `SELECT app.org_today(p.organization_id)::text AS today
           FROM projects p WHERE p.id = $1`,
          [projectId],
        );
        const today = todayRow?.today ?? new Date().toISOString().slice(0, 10);
        conditions.push(`t.due_date < $${paramIndex++}::date`);
        params.push(today);
      } else {
        // Cross-org CTE computes org_today once per org (avoids 508ms correlated subquery).
        cteSql = `
          WITH org_today AS (
            SELECT os.organization_id,
                   (now() AT TIME ZONE COALESCE(os.timezone, 'UTC'))::date AS today
            FROM organization_settings os
            WHERE os.organization_id IN (SELECT app.current_org_ids())
          )
        `;
        conditions.push(
          'EXISTS (SELECT 1 FROM org_today ot WHERE ot.organization_id = t.organization_id AND t.due_date < ot.today)',
        );
      }
    }

    if (filter.search) {
      const term = filter.search.trim();
      if (term.length >= 2 && term.length <= 100) {
        const escaped = term.replace(/[%_\\]/g, '\\$&');
        conditions.push(`t.title ILIKE $${paramIndex++} ESCAPE '\\'`);
        params.push(`%${escaped}%`);
      }
    }

    return {
      cteSql,
      whereSql: conditions.join(' AND '),
      params,
      nextParamIndex: paramIndex,
    };
  }

  /** Plain task fetch by ID under RLS. */
  async findById(client: PoolClient, id: string): Promise<TaskRow | null> {
    const sql = `
      SELECT * FROM tasks
      WHERE id = $1
        AND organization_id IN (SELECT app.current_org_ids())
        AND deleted_at IS NULL
    `;
    return this.executeOne<TaskRow>(client, sql, [id]);
  }

  /** Batch fetch tasks by IDs for DataLoader. */
  async findByIds(client: PoolClient, ids: string[]): Promise<TaskRow[]> {
    if (ids.length === 0) return [];
    const sql = `
      SELECT * FROM tasks
      WHERE id = ANY($1::uuid[])
        AND organization_id IN (SELECT app.current_org_ids())
        AND deleted_at IS NULL
    `;
    const result = await this.execute<TaskRow>(client, sql, [ids]);
    return result.rows;
  }

  /** Keyset-paginated task list with filters (board column order or due_date/created_at). */
  async findMany(
    client: PoolClient,
    options: {
      projectId?: string;
      filter?: TaskFilter;
      first?: number;
      after?: string;
    },
  ): Promise<{ rows: TaskCursorRow[] }> {
    const { projectId, filter = {}, first = 50, after } = options;
    const safeFirst = Math.min(Math.max(first, 1), 100);
    const fetchCount = safeFirst + 1;

    const { cteSql, whereSql, params, nextParamIndex } = await this.buildTaskFilterClause(client, {
      projectId,
      filter,
    });

    const sortSpec = TASK_SORT_SPECS[taskSortMode(projectId, filter)];
    const { primaryColumn, orderBy, cursorKeyExpr, primaryParamCast } = sortSpec;

    let paramIndex = nextParamIndex;
    let cursorSql = '';
    if (after) {
      const cursor = this.decodeCursor(after);
      if (cursor) {
        const keyset = this.buildKeysetWhere(
          cursor,
          primaryColumn,
          't.id',
          paramIndex,
          'ASC',
          primaryParamCast,
        );
        cursorSql = ` AND ${keyset.sql}`;
        params.push(...keyset.params);
        paramIndex = keyset.nextParamIndex;
      }
    }

    const sql = `
      ${cteSql}
      SELECT t.*, ${cursorKeyExpr} AS cursor_key FROM tasks t
      WHERE ${whereSql}
      ${cursorSql}
      ORDER BY ${orderBy}
      LIMIT $${paramIndex}
    `;
    params.push(fetchCount);

    const result = await this.execute<TaskCursorRow>(client, sql, params);
    return { rows: result.rows };
  }

  /** Count tasks matching filter for lazy `totalCount`. */
  async count(
    client: PoolClient,
    options: { projectId?: string; filter?: TaskFilter },
  ): Promise<number> {
    const { cteSql, whereSql, params } = await this.buildTaskFilterClause(client, options);
    const sql = `${cteSql} SELECT COUNT(*)::int AS count FROM tasks t WHERE ${whereSql}`;
    const result = await this.executeOne<{ count: number }>(client, sql, params);
    return result?.count ?? 0;
  }

  /**
   * Computes project task summary in a single SQL round trip using a filtered CTE over
   * `tasks_summary_idx` and `grouping sets` / aggregate subqueries.
   */
  async getSummary(
    client: PoolClient,
    projectId: string,
    filter: TaskFilter = {},
  ): Promise<TaskSummaryResult> {
    const todayRow = await this.executeOne<{ today: string }>(
      client,
      `SELECT app.org_today(p.organization_id)::text AS today
       FROM projects p WHERE p.id = $1`,
      [projectId],
    );
    const orgToday = todayRow?.today ?? new Date().toISOString().slice(0, 10);

    const { whereSql, params, nextParamIndex } = await this.buildTaskFilterClause(client, {
      projectId,
      filter,
    });
    const todayParamIdx = nextParamIndex;
    params.push(orgToday);

    const sql = `
      WITH filtered AS (
        SELECT t.status_id, t.priority, t.assignee_id, t.due_date, t.completed_at
        FROM tasks t
        WHERE ${whereSql}
      ),
      totals AS (
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (
            WHERE completed_at IS NULL AND due_date IS NOT NULL AND due_date < $${todayParamIdx}::date
          )::int AS overdue
        FROM filtered
      ),
      by_status AS (
        SELECT status_id, COUNT(*)::int AS count FROM filtered GROUP BY status_id
      ),
      by_priority AS (
        SELECT priority, COUNT(*)::int AS count FROM filtered GROUP BY priority
      ),
      by_assignee AS (
        SELECT assignee_id, COUNT(*)::int AS count FROM filtered GROUP BY assignee_id
      )
      SELECT
        (SELECT total FROM totals) AS total,
        (SELECT overdue FROM totals) AS overdue,
        COALESCE((SELECT json_agg(json_build_object('status_id', status_id, 'count', count)) FROM by_status), '[]'::json) AS by_status,
        COALESCE((SELECT json_agg(json_build_object('priority', priority, 'count', count)) FROM by_priority), '[]'::json) AS by_priority,
        COALESCE((SELECT json_agg(json_build_object('assignee_id', assignee_id, 'count', count)) FROM by_assignee), '[]'::json) AS by_assignee
    `;

    const row = await this.executeOne<{
      total: number;
      overdue: number;
      by_status: Array<{ status_id: string; count: number }>;
      by_priority: Array<{ priority: number; count: number }>;
      by_assignee: Array<{ assignee_id: string | null; count: number }>;
    }>(client, sql, params);

    return {
      total: row?.total ?? 0,
      overdue: row?.overdue ?? 0,
      byStatus: row?.by_status ?? [],
      byPriority: row?.by_priority ?? [],
      byAssignee: row?.by_assignee ?? [],
    };
  }

  /** Computes fractional position for insertion at end or relative to sibling. */
  private async computePosition(
    client: PoolClient,
    projectId: string,
    statusId: string,
    placement: 'BEFORE' | 'AFTER' | null | undefined,
    siblingTaskId: string | null | undefined,
  ): Promise<string> {
    if (siblingTaskId) {
      const sibling = await this.findById(client, siblingTaskId);
      if (!sibling || sibling.project_id !== projectId || sibling.status_id !== statusId) {
        throw notFound('Sibling task not found in destination column');
      }

      const mode = placement ?? 'AFTER';
      if (mode === 'BEFORE') {
        const prev = await this.executeOne<{ position: string }>(
          client,
          `SELECT position FROM tasks
           WHERE project_id = $1 AND status_id = $2 AND deleted_at IS NULL AND position < $3
           ORDER BY position DESC LIMIT 1`,
          [projectId, statusId, sibling.position],
        );
        const mid = prev
          ? await this.executeOne<{ midpoint: string }>(
              client,
              'SELECT app.rank_midpoint($1, $2) AS midpoint',
              [prev.position, sibling.position],
            )
          : await this.executeOne<{ midpoint: string }>(
              client,
              "SELECT app.rank_midpoint('0', $1) AS midpoint",
              [sibling.position],
            );
        if (!mid) throw new Error('Failed to compute midpoint position');
        return mid.midpoint;
      }

      const next = await this.executeOne<{ position: string }>(
        client,
        `SELECT position FROM tasks
         WHERE project_id = $1 AND status_id = $2 AND deleted_at IS NULL AND position > $3
         ORDER BY position ASC LIMIT 1`,
        [projectId, statusId, sibling.position],
      );
      const mid = next
        ? await this.executeOne<{ midpoint: string }>(
            client,
            'SELECT app.rank_midpoint($1, $2) AS midpoint',
            [sibling.position, next.position],
          )
        : await this.executeOne<{ midpoint: string }>(
            client,
            "SELECT app.rank_midpoint($1, 'z') AS midpoint",
            [sibling.position],
          );
      if (!mid) throw new Error('Failed to compute midpoint position');
      return mid.midpoint;
    }

    const last = await this.executeOne<{ position: string }>(
      client,
      `SELECT position FROM tasks
       WHERE project_id = $1 AND status_id = $2 AND deleted_at IS NULL
       ORDER BY position DESC LIMIT 1`,
      [projectId, statusId],
    );
    if (last) {
      const mid = await this.executeOne<{ midpoint: string }>(
        client,
        "SELECT app.rank_midpoint($1, 'z') AS midpoint",
        [last.position],
      );
      if (!mid) throw new Error('Failed to compute append position');
      return mid.midpoint;
    }

    const initial = await this.executeOne<{ initial: string }>(
      client,
      'SELECT (app.rank_initial_positions(1))[1] AS initial',
      [],
    );
    if (!initial) throw new Error('Failed to generate initial position');
    return initial.initial;
  }

  /** Creates a new task and records its `task.created` activity row in one transaction. */
  async create(
    client: PoolClient,
    input: TaskCreateInput,
    organizationId: string,
    createdBy: string,
    isCompletedStatus: boolean,
  ): Promise<TaskRow> {
    const position = await this.computePosition(
      client,
      input.projectId,
      input.statusId,
      input.afterTaskId ? 'AFTER' : null,
      input.afterTaskId,
    );

    const sql = `
      INSERT INTO tasks (
        organization_id, project_id, status_id, title, description,
        priority, assignee_id, due_date, position, created_by, completed_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `;
    const row = await this.executeOne<TaskRow>(client, sql, [
      organizationId,
      input.projectId,
      input.statusId,
      input.title,
      input.description ?? null,
      input.priority ?? 0,
      input.assigneeId ?? null,
      input.dueDate ?? null,
      position,
      createdBy,
      isCompletedStatus ? new Date().toISOString() : null,
    ]);
    if (!row) throw new Error('Task creation failed');

    await this.execute(
      client,
      `INSERT INTO activity_log (organization_id, task_id, actor_id, action, new_value)
       VALUES ($1, $2, $3, 'task.created', $4::jsonb)`,
      [
        organizationId,
        row.id,
        createdBy,
        JSON.stringify({ title: row.title, statusId: row.status_id }),
      ],
    );

    return row;
  }

  /** Updates task fields with optimistic concurrency (`expectedVersion`) + activity log rows. */
  async update(
    client: PoolClient,
    id: string,
    input: TaskUpdateInput,
    organizationId: string,
    actorId: string,
  ): Promise<TaskRow | null> {
    const existing = await this.findById(client, id);
    if (!existing || existing.organization_id !== organizationId) {
      return null;
    }

    const sets: string[] = [];
    const params: unknown[] = [id, organizationId, input.expectedVersion];
    let paramIndex = 4;
    const changes: Array<{ field: string; oldVal: unknown; newVal: unknown }> = [];

    if (input.title !== undefined && input.title !== existing.title) {
      sets.push(`title = $${paramIndex++}`);
      params.push(input.title);
      changes.push({ field: 'title', oldVal: existing.title, newVal: input.title });
    }
    if (input.description !== undefined && input.description !== existing.description) {
      sets.push(`description = $${paramIndex++}`);
      params.push(input.description);
      changes.push({
        field: 'description',
        oldVal: existing.description,
        newVal: input.description,
      });
    }
    if (input.priority !== undefined && input.priority !== existing.priority) {
      sets.push(`priority = $${paramIndex++}`);
      params.push(input.priority);
      changes.push({ field: 'priority', oldVal: existing.priority, newVal: input.priority });
    }
    if (input.assigneeId !== undefined && input.assigneeId !== existing.assignee_id) {
      sets.push(`assignee_id = $${paramIndex++}`);
      params.push(input.assigneeId);
      changes.push({
        field: 'assignee_id',
        oldVal: existing.assignee_id,
        newVal: input.assigneeId,
      });
    }
    if (input.dueDate !== undefined && input.dueDate !== existing.due_date) {
      // eslint-disable-next-line no-useless-assignment
      sets.push(`due_date = $${paramIndex++}`);
      params.push(input.dueDate);
      changes.push({ field: 'due_date', oldVal: existing.due_date, newVal: input.dueDate });
    }

    if (sets.length === 0) {
      if (existing.version !== input.expectedVersion) {
        throw conflict('Task was modified concurrently; refresh and retry');
      }
      return existing;
    }

    const sql = `
      UPDATE tasks
      SET ${sets.join(', ')}, updated_at = now()
      WHERE id = $1 AND organization_id = $2 AND version = $3 AND deleted_at IS NULL
      RETURNING *
    `;
    const updated = await this.executeOne<TaskRow>(client, sql, params);
    if (!updated) {
      throw conflict('Task version mismatch; refresh and retry');
    }

    for (const change of changes) {
      await this.execute(
        client,
        `INSERT INTO activity_log (organization_id, task_id, actor_id, action, field, old_value, new_value)
         VALUES ($1, $2, $3, 'task.updated', $4, $5::jsonb, $6::jsonb)`,
        [
          organizationId,
          id,
          actorId,
          change.field,
          JSON.stringify(change.oldVal),
          JSON.stringify(change.newVal),
        ],
      );
    }

    return updated;
  }

  /**
   * Moves a task to a status and rank, keeping `completed_at` consistent with destination
   * status category, rebalancing on rank exhaustion/collision, and logging `task.moved`
   * atomically in the same transaction.
   */
  async move(
    client: PoolClient,
    id: string,
    input: TaskMoveInput,
    organizationId: string,
    actorId: string,
    destinationCategory: string,
  ): Promise<TaskRow> {
    const currentTask = await this.findById(client, id);
    if (!currentTask || currentTask.organization_id !== organizationId) {
      throw notFound('Task not found');
    }

    if (currentTask.version !== input.expectedVersion) {
      throw conflict('Task version mismatch; refresh and retry');
    }

    let updatedTask: TaskRow | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let position: string;
      try {
        position = await this.computePosition(
          client,
          currentTask.project_id,
          input.statusId,
          input.placement,
          input.siblingTaskId,
        );
      } catch (err) {
        if (attempt === 0 && !(err instanceof Error && err.message.includes('not found'))) {
          await this.execute(client, 'SELECT app.rank_rebalance_column($1, $2)', [
            currentTask.project_id,
            input.statusId,
          ]);
          continue;
        }
        throw err;
      }

      const completedSql =
        destinationCategory === 'completed' ? 'COALESCE(completed_at, now())' : 'NULL';

      try {
        const expectedVer =
          attempt === 0
            ? input.expectedVersion
            : ((await this.findById(client, id))?.version ?? input.expectedVersion);
        updatedTask = await this.executeOne<TaskRow>(
          client,
          `UPDATE tasks
           SET status_id = $1,
               position = $2,
               completed_at = ${completedSql},
               updated_at = now()
           WHERE id = $3 AND organization_id = $4 AND version = $5 AND deleted_at IS NULL
           RETURNING *`,
          [input.statusId, position, id, organizationId, expectedVer],
        );
        break;
      } catch (err) {
        const pgCode = (err as { code?: string }).code;
        if (pgCode === '23505' && attempt === 0) {
          await this.execute(client, 'SELECT app.rank_rebalance_column($1, $2)', [
            currentTask.project_id,
            input.statusId,
          ]);
          continue;
        }
        throw err;
      }
    }

    if (!updatedTask) {
      throw conflict('Task version mismatch; refresh and retry');
    }

    await this.execute(
      client,
      `INSERT INTO activity_log (organization_id, task_id, actor_id, action, field, old_value, new_value)
       VALUES ($1, $2, $3, 'task.moved', 'status_id', $4::jsonb, $5::jsonb)`,
      [
        organizationId,
        id,
        actorId,
        JSON.stringify(currentTask.status_id),
        JSON.stringify(input.statusId),
      ],
    );

    return updatedTask;
  }

  /** Soft-deletes a task and records `task.deleted` activity in the same transaction. */
  async softDelete(
    client: PoolClient,
    id: string,
    organizationId: string,
    actorId: string,
  ): Promise<boolean> {
    const result = await this.execute(
      client,
      `UPDATE tasks
       SET deleted_at = now(), updated_at = now()
       WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [id, organizationId],
    );
    const deleted = (result.rowCount ?? 0) > 0;
    if (deleted) {
      await this.execute(
        client,
        `INSERT INTO activity_log (organization_id, task_id, actor_id, action)
         VALUES ($1, $2, $3, 'task.deleted')`,
        [organizationId, id, actorId],
      );
    }
    return deleted;
  }

  /** Unassigns all tasks belonging to a removed member and writes activity rows atomically. */
  async unassignMemberTasks(
    client: PoolClient,
    organizationId: string,
    userId: string,
    actorId: string,
  ): Promise<number> {
    const updated = await this.execute<{ id: string }>(
      client,
      `UPDATE tasks
       SET assignee_id = NULL, updated_at = now()
       WHERE organization_id = $1 AND assignee_id = $2 AND deleted_at IS NULL
       RETURNING id`,
      [organizationId, userId],
    );
    if (updated.rows.length > 0) {
      await this.execute(
        client,
        `INSERT INTO activity_log (organization_id, task_id, actor_id, action, field, old_value, new_value)
         SELECT $1, id, $2, 'task.updated', 'assignee_id', $3::jsonb, 'null'::jsonb
         FROM unnest($4::uuid[]) AS id`,
        [organizationId, actorId, JSON.stringify(userId), updated.rows.map((r) => r.id)],
      );
    }
    return updated.rows.length;
  }
}
