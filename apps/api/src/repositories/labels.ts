import type { PoolClient } from 'pg';
import { BaseRepository } from './base.js';

export interface LabelRow extends Record<string, unknown> {
  id: string;
  organization_id: string;
  name: string;
  color: string;
  created_at: string;
}

export interface TaskLabelJoinRow extends Record<string, unknown> {
  task_id: string;
  id: string;
  organization_id: string;
  name: string;
  color: string;
  created_at: string;
}

export interface LabelCreateInput {
  name: string;
  color: string;
}

export interface LabelUpdateInput {
  name?: string;
  color?: string;
}

export class LabelRepository extends BaseRepository {
  async findById(client: PoolClient, labelId: string): Promise<LabelRow | null> {
    return this.executeOne<LabelRow>(
      client,
      `SELECT * FROM labels WHERE id = $1 AND organization_id IN (SELECT app.current_org_ids())`,
      [labelId],
    );
  }

  async findByOrg(client: PoolClient, orgId: string): Promise<LabelRow[]> {
    const sql = `
      SELECT * FROM labels
      WHERE organization_id = $1
      ORDER BY name
      LIMIT 100
    `;
    const result = await this.execute<LabelRow>(client, sql, [orgId]);
    return result.rows;
  }

  async findByOrgIds(client: PoolClient, orgIds: string[]): Promise<LabelRow[]> {
    if (orgIds.length === 0) return [];
    const result = await this.execute<LabelRow>(
      client,
      `SELECT * FROM labels WHERE organization_id = ANY($1::uuid[]) ORDER BY name`,
      [orgIds],
    );
    return result.rows;
  }

  async countByOrg(client: PoolClient, orgId: string): Promise<number> {
    const row = await this.executeOne<{ count: number }>(
      client,
      `SELECT COUNT(*)::int AS count FROM labels WHERE organization_id = $1`,
      [orgId],
    );
    return row?.count ?? 0;
  }

  async create(client: PoolClient, orgId: string, input: LabelCreateInput): Promise<LabelRow> {
    const sql = `
      INSERT INTO labels (organization_id, name, color)
      VALUES ($1, $2, $3)
      RETURNING *
    `;
    const row = await this.executeOne<LabelRow>(client, sql, [orgId, input.name, input.color]);
    if (!row) throw new Error('Failed to create label');
    return row;
  }

  async update(
    client: PoolClient,
    labelId: string,
    input: LabelUpdateInput,
  ): Promise<LabelRow | null> {
    const sets: string[] = [];
    const params: unknown[] = [labelId];

    if (input.name !== undefined) {
      sets.push(`name = $${params.length + 1}`);
      params.push(input.name);
    }
    if (input.color !== undefined) {
      sets.push(`color = $${params.length + 1}`);
      params.push(input.color);
    }

    if (sets.length === 0) {
      return this.findById(client, labelId);
    }

    const sql = `
      UPDATE labels
      SET ${sets.join(', ')}
      WHERE id = $1 AND organization_id IN (SELECT app.current_org_ids())
      RETURNING *
    `;
    return this.executeOne<LabelRow>(client, sql, params);
  }

  async delete(client: PoolClient, labelId: string): Promise<boolean> {
    const result = await this.execute(
      client,
      `DELETE FROM labels WHERE id = $1 AND organization_id IN (SELECT app.current_org_ids())`,
      [labelId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async setTaskLabels(
    client: PoolClient,
    taskId: string,
    organizationId: string,
    labelIds: string[],
  ): Promise<LabelRow[]> {
    await this.execute(
      client,
      `DELETE FROM task_labels WHERE task_id = $1 AND organization_id = $2`,
      [taskId, organizationId],
    );

    if (labelIds.length === 0) {
      return [];
    }

    await this.execute(
      client,
      `INSERT INTO task_labels (organization_id, task_id, label_id)
       SELECT $2, $1, l.id
       FROM labels l
       WHERE l.id = ANY($3::uuid[]) AND l.organization_id = $2
       ON CONFLICT DO NOTHING`,
      [taskId, organizationId, labelIds],
    );

    return this.getTaskLabels(client, taskId);
  }

  async getTaskLabels(client: PoolClient, taskId: string): Promise<LabelRow[]> {
    const sql = `
      SELECT l.* FROM labels l
      JOIN task_labels tl ON tl.label_id = l.id
      WHERE tl.task_id = $1 AND tl.organization_id = l.organization_id
      ORDER BY l.name
    `;
    const result = await this.execute<LabelRow>(client, sql, [taskId]);
    return result.rows;
  }

  /** Batch fetch labels for multiple tasks (DataLoader). */
  async findByTaskIds(client: PoolClient, taskIds: string[]): Promise<TaskLabelJoinRow[]> {
    if (taskIds.length === 0) return [];
    const sql = `
      SELECT tl.task_id, l.*
      FROM task_labels tl
      JOIN labels l ON l.id = tl.label_id AND l.organization_id = tl.organization_id
      WHERE tl.task_id = ANY($1::uuid[])
      ORDER BY l.name
    `;
    const result = await this.execute<TaskLabelJoinRow>(client, sql, [taskIds]);
    return result.rows;
  }
}
