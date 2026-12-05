import type { PoolClient } from 'pg';
import { BaseRepository } from './base.js';

export interface CommentRow extends Record<string, unknown> {
  id: string;
  organization_id: string;
  task_id: string;
  author_id: string | null;
  body: string;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  /** Exact DB text of the sort column, present only on keyset list rows. */
  cursor_key?: string;
}

/** List row carrying the exact sort-key text used to sign the keyset cursor. */
export type CommentCursorRow = CommentRow & { cursor_key: string };

export interface CommentCreateInput {
  taskId: string;
  organizationId: string;
  authorId: string;
  body: string;
}

export class CommentRepository extends BaseRepository {
  async findById(client: PoolClient, id: string): Promise<CommentRow | null> {
    return this.executeOne<CommentRow>(
      client,
      `SELECT * FROM comments
       WHERE id = $1 AND organization_id IN (SELECT app.current_org_ids()) AND deleted_at IS NULL`,
      [id],
    );
  }

  async findByTask(
    client: PoolClient,
    taskId: string,
    first = 50,
    after?: string,
  ): Promise<CommentCursorRow[]> {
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
      SELECT *, created_at::text AS cursor_key FROM comments
      WHERE task_id = $1 AND deleted_at IS NULL
      ${cursorSql}
      ORDER BY created_at DESC, id DESC
      LIMIT $${paramIndex}
    `;
    params.push(fetchCount);

    const result = await this.execute<CommentCursorRow>(client, sql, params);
    return result.rows;
  }

  async countByTask(client: PoolClient, taskId: string): Promise<number> {
    const row = await this.executeOne<{ count: number }>(
      client,
      `SELECT COUNT(*)::int AS count FROM comments WHERE task_id = $1 AND deleted_at IS NULL`,
      [taskId],
    );
    return row?.count ?? 0;
  }

  async create(client: PoolClient, input: CommentCreateInput): Promise<CommentRow> {
    const row = await this.executeOne<CommentRow>(
      client,
      `INSERT INTO comments (organization_id, task_id, author_id, body)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [input.organizationId, input.taskId, input.authorId, input.body],
    );
    if (!row) throw new Error('Failed to create comment');
    return row;
  }

  async delete(client: PoolClient, commentId: string): Promise<boolean> {
    const result = await this.execute(
      client,
      `UPDATE comments
       SET deleted_at = now(), updated_at = now()
       WHERE id = $1
         AND organization_id IN (SELECT app.current_org_ids())
         AND deleted_at IS NULL`,
      [commentId],
    );
    return (result.rowCount ?? 0) > 0;
  }
}
