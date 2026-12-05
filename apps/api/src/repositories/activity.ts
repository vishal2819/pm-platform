import type { PoolClient } from 'pg';
import { BaseRepository } from './base.js';

export interface ActivityRow extends Record<string, unknown> {
  id: string;
  organization_id: string;
  task_id: string | null;
  actor_id: string | null;
  action: string;
  field: string | null;
  old_value: unknown;
  new_value: unknown;
  created_at: string;
  /** Exact DB text of the sort column, present only on keyset list rows. */
  cursor_key?: string;
}

/** List row carrying the exact sort-key text used to sign the keyset cursor. */
export type ActivityCursorRow = ActivityRow & { cursor_key: string };

export class ActivityRepository extends BaseRepository {
  async findByTask(
    client: PoolClient,
    taskId: string,
    first = 50,
    after?: string,
  ): Promise<ActivityCursorRow[]> {
    const safeFirst = Math.min(Math.max(first, 1), 100);
    const fetchCount = safeFirst + 1;

    const params: unknown[] = [taskId];
    let paramIndex = 2;
    let cursorSql = '';

    if (after) {
      const cursor = this.decodeCursor(after);
      if (cursor) {
        const keyset = this.buildKeysetWhere(
          cursor,
          'created_at',
          'id',
          paramIndex,
          'DESC',
          '::timestamptz',
        );
        cursorSql = ` AND ${keyset.sql}`;
        params.push(...keyset.params);
        paramIndex = keyset.nextParamIndex;
      }
    }

    const sql = `
      SELECT *, created_at::text AS cursor_key FROM activity_log
      WHERE task_id = $1
      ${cursorSql}
      ORDER BY created_at DESC, id DESC
      LIMIT $${paramIndex}
    `;
    params.push(fetchCount);

    const result = await this.execute<ActivityCursorRow>(client, sql, params);
    return result.rows;
  }

  async countByTask(client: PoolClient, taskId: string): Promise<number> {
    const row = await this.executeOne<{ count: number }>(
      client,
      `SELECT COUNT(*)::int AS count FROM activity_log WHERE task_id = $1`,
      [taskId],
    );
    return row?.count ?? 0;
  }

  async write(
    client: PoolClient,
    input: {
      organizationId: string;
      taskId: string | null;
      actorId: string | null;
      action: string;
      field?: string | null;
      oldValue?: unknown;
      newValue?: unknown;
    },
  ): Promise<ActivityRow> {
    const row = await this.executeOne<ActivityRow>(
      client,
      `INSERT INTO activity_log (organization_id, task_id, actor_id, action, field, old_value, new_value)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
       RETURNING *`,
      [
        input.organizationId,
        input.taskId,
        input.actorId,
        input.action,
        input.field ?? null,
        input.oldValue !== undefined ? JSON.stringify(input.oldValue) : null,
        input.newValue !== undefined ? JSON.stringify(input.newValue) : null,
      ],
    );
    if (!row) throw new Error('Failed to write activity');
    return row;
  }
}
