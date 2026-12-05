import type { PoolClient } from 'pg';
import { conflict, notFound } from '../lib/errors.js';
import { BaseRepository } from './base.js';

export type StatusCategory = 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled';

export interface StatusRow extends Record<string, unknown> {
  id: string;
  organization_id: string;
  project_id: string;
  name: string;
  category: StatusCategory;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface StatusCreateInput {
  projectId: string;
  name: string;
  category: StatusCategory;
}

export interface StatusUpdateInput {
  name?: string;
  category?: StatusCategory;
}

export class StatusRepository extends BaseRepository {
  async findById(client: PoolClient, id: string): Promise<StatusRow | null> {
    return this.executeOne<StatusRow>(
      client,
      `SELECT * FROM project_statuses
       WHERE id = $1 AND organization_id IN (SELECT app.current_org_ids())`,
      [id],
    );
  }

  async findByIds(client: PoolClient, ids: string[]): Promise<StatusRow[]> {
    if (ids.length === 0) return [];
    const result = await this.execute<StatusRow>(
      client,
      `SELECT * FROM project_statuses
       WHERE id = ANY($1::uuid[]) AND organization_id IN (SELECT app.current_org_ids())`,
      [ids],
    );
    return result.rows;
  }

  async findByProject(client: PoolClient, projectId: string): Promise<StatusRow[]> {
    const result = await this.execute<StatusRow>(
      client,
      `SELECT * FROM project_statuses
       WHERE project_id = $1
         AND organization_id IN (SELECT app.current_org_ids())
       ORDER BY sort_order`,
      [projectId],
    );
    return result.rows;
  }

  async findByProjectIds(client: PoolClient, projectIds: string[]): Promise<StatusRow[]> {
    if (projectIds.length === 0) return [];
    const result = await this.execute<StatusRow>(
      client,
      `SELECT * FROM project_statuses
       WHERE project_id = ANY($1::uuid[])
         AND organization_id IN (SELECT app.current_org_ids())
       ORDER BY sort_order`,
      [projectIds],
    );
    return result.rows;
  }

  async create(client: PoolClient, input: StatusCreateInput): Promise<StatusRow> {
    const maxRow = await this.executeOne<{ next_order: number }>(
      client,
      `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
       FROM project_statuses
       WHERE project_id = $1 AND organization_id IN (SELECT app.current_org_ids())`,
      [input.projectId],
    );
    const sortOrder = maxRow?.next_order ?? 0;

    const row = await this.executeOne<StatusRow>(
      client,
      `INSERT INTO project_statuses (organization_id, project_id, name, category, sort_order)
       SELECT p.organization_id, $1, $2, $3, $4
       FROM projects p
       WHERE p.id = $1
       RETURNING *`,
      [input.projectId, input.name, input.category, sortOrder],
    );
    if (!row) throw new Error('Status creation failed');
    return row;
  }

  async update(
    client: PoolClient,
    statusId: string,
    input: StatusUpdateInput,
  ): Promise<StatusRow | null> {
    const sets: string[] = [];
    const params: unknown[] = [statusId];

    if (input.name !== undefined) {
      sets.push(`name = $${params.length + 1}`);
      params.push(input.name);
    }
    if (input.category !== undefined) {
      sets.push(`category = $${params.length + 1}`);
      params.push(input.category);
    }

    if (sets.length === 0) {
      return this.findById(client, statusId);
    }

    const sql = `
      UPDATE project_statuses
      SET ${sets.join(', ')}, updated_at = now()
      WHERE id = $1 AND organization_id IN (SELECT app.current_org_ids())
      RETURNING *
    `;
    return this.executeOne<StatusRow>(client, sql, params);
  }

  async reorder(
    client: PoolClient,
    statusId: string,
    afterStatusId: string | null,
  ): Promise<StatusRow | null> {
    const current = await this.findById(client, statusId);
    if (!current) return null;

    const all = await this.findByProject(client, current.project_id);
    const others = all.filter((s) => s.id !== statusId);

    let insertIndex = others.length;
    if (afterStatusId) {
      const siblingIdx = others.findIndex((s) => s.id === afterStatusId);
      if (siblingIdx === -1) {
        throw notFound('Sibling status not found in project');
      }
      insertIndex = siblingIdx + 1;
    }

    const reordered = [...others.slice(0, insertIndex), current, ...others.slice(insertIndex)];

    // Defer sort_order uniqueness inside the transaction while re-indexing cleanly.
    await this.execute(client, 'SET CONSTRAINTS project_statuses_sort_order_uq DEFERRED');
    for (let idx = 0; idx < reordered.length; idx += 1) {
      // eslint-disable-next-line security/detect-object-injection
      const item = reordered[idx]!;
      if (item.sort_order !== idx) {
        await this.execute(
          client,
          `UPDATE project_statuses SET sort_order = $1, updated_at = now() WHERE id = $2`,
          [idx, item.id],
        );
      }
    }

    return this.findById(client, statusId);
  }

  async delete(
    client: PoolClient,
    statusId: string,
    reassignToStatusId: string | null,
  ): Promise<boolean> {
    const source = await this.findById(client, statusId);
    if (!source) return false;

    const statusCount = await this.executeOne<{ count: number }>(
      client,
      `SELECT COUNT(*)::int AS count FROM project_statuses
       WHERE project_id = $1 AND organization_id = $2`,
      [source.project_id, source.organization_id],
    );
    if ((statusCount?.count ?? 0) <= 1) {
      throw conflict('Cannot delete the last status in a project');
    }

    const taskCount = await this.executeOne<{ count: number }>(
      client,
      `SELECT COUNT(*)::int AS count FROM tasks WHERE status_id = $1 AND deleted_at IS NULL`,
      [statusId],
    );
    const hasTasks = (taskCount?.count ?? 0) > 0;

    if (hasTasks && !reassignToStatusId) {
      throw conflict('Status still owns tasks; provide reassignToStatusId');
    }

    if (hasTasks && reassignToStatusId) {
      if (reassignToStatusId === statusId) {
        throw conflict('Cannot reassign tasks to the status being deleted');
      }
      const target = await this.findById(client, reassignToStatusId);
      if (!target || target.project_id !== source.project_id) {
        throw notFound('Reassignment target status not found in same project');
      }

      const completedExpr =
        target.category === 'completed' ? 'COALESCE(completed_at, now())' : 'NULL';
      await this.execute(
        client,
        `UPDATE tasks
         SET status_id = $1, completed_at = ${completedExpr}, updated_at = now()
         WHERE status_id = $2 AND deleted_at IS NULL`,
        [reassignToStatusId, statusId],
      );
    }

    const result = await this.execute(
      client,
      `DELETE FROM project_statuses WHERE id = $1 AND organization_id = $2`,
      [statusId, source.organization_id],
    );
    return (result.rowCount ?? 0) > 0;
  }
}
