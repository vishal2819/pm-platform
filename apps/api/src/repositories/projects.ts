import type { PoolClient } from 'pg';
import { BaseRepository } from './base.js';

export interface ProjectRow extends Record<string, unknown> {
  id: string;
  organization_id: string;
  name: string;
  key: string;
  description: string | null;
  created_by: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  /** Exact DB text of the sort column, present only on keyset list rows. */
  cursor_key?: string;
}

/** List row carrying the exact sort-key text used to sign the keyset cursor. */
export type ProjectCursorRow = ProjectRow & { cursor_key: string };

export interface ProjectCreateInput {
  name: string;
  key: string;
  description?: string | null;
}

export class ProjectRepository extends BaseRepository {
  async findById(client: PoolClient, id: string): Promise<ProjectRow | null> {
    return this.executeOne<ProjectRow>(
      client,
      `SELECT * FROM projects WHERE id = $1 AND organization_id IN (SELECT app.current_org_ids())`,
      [id],
    );
  }

  async findByIds(client: PoolClient, ids: string[]): Promise<ProjectRow[]> {
    if (ids.length === 0) return [];
    const result = await this.execute<ProjectRow>(
      client,
      `SELECT * FROM projects WHERE id = ANY($1::uuid[]) AND organization_id IN (SELECT app.current_org_ids())`,
      [ids],
    );
    return result.rows;
  }

  async findByOrganization(
    client: PoolClient,
    orgId: string,
    first = 50,
    after?: string,
  ): Promise<ProjectCursorRow[]> {
    const safeFirst = Math.min(Math.max(first, 1), 100);
    const fetchCount = safeFirst + 1;

    const params: unknown[] = [orgId];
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
          'ASC',
          '::timestamptz',
        );
        cursorSql = ` AND ${keyset.sql}`;
        params.push(...keyset.params);
        paramIndex = keyset.nextParamIndex;
      }
    }

    const sql = `
      SELECT *, created_at::text AS cursor_key FROM projects
      WHERE organization_id = $1
      ${cursorSql}
      ORDER BY created_at ASC, id ASC
      LIMIT $${paramIndex}
    `;
    params.push(fetchCount);

    const result = await this.execute<ProjectCursorRow>(client, sql, params);
    return result.rows;
  }

  async countByOrganization(client: PoolClient, orgId: string): Promise<number> {
    const row = await this.executeOne<{ count: number }>(
      client,
      `SELECT COUNT(*)::int AS count FROM projects WHERE organization_id = $1`,
      [orgId],
    );
    return row?.count ?? 0;
  }

  async create(
    client: PoolClient,
    orgId: string,
    input: ProjectCreateInput,
    createdBy: string,
  ): Promise<ProjectRow> {
    const row = await this.executeOne<ProjectRow>(
      client,
      `INSERT INTO projects (organization_id, name, key, description, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [orgId, input.name, input.key.toUpperCase(), input.description ?? null, createdBy],
    );
    if (!row) throw new Error('Project creation failed');
    return row;
  }

  async archive(
    client: PoolClient,
    projectId: string,
    archived: boolean,
  ): Promise<ProjectRow | null> {
    const archivedAt = archived ? new Date().toISOString() : null;
    return this.executeOne<ProjectRow>(
      client,
      `UPDATE projects
       SET archived_at = $1, updated_at = now()
       WHERE id = $2 AND organization_id IN (SELECT app.current_org_ids())
       RETURNING *`,
      [archivedAt, projectId],
    );
  }
}
