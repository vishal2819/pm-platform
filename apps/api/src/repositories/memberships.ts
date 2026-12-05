import type { PoolClient } from 'pg';
import { BaseRepository } from './base.js';

export type MembershipRole = 'owner' | 'admin' | 'member' | 'viewer';

export interface MembershipRow extends Record<string, unknown> {
  organization_id: string;
  user_id: string;
  role: MembershipRole;
  created_at: string;
  updated_at: string;
}

export class MembershipRepository extends BaseRepository {
  async findByOrg(
    client: PoolClient,
    orgId: string,
    first = 50,
    after?: string,
  ): Promise<MembershipRow[]> {
    const safeFirst = Math.min(Math.max(first, 1), 100);
    const fetchCount = safeFirst + 1;

    const params: unknown[] = [orgId];
    let paramIndex = 2;
    let cursorSql = '';

    if (after) {
      const cursor = this.decodeCursor(after);
      if (cursor) {
        const keyset = this.buildKeysetWhere(cursor, 'created_at', 'user_id', paramIndex, 'ASC');
        cursorSql = ` AND ${keyset.sql}`;
        params.push(...keyset.params);
        paramIndex = keyset.nextParamIndex;
      }
    }

    const sql = `
      SELECT * FROM memberships
      WHERE organization_id = $1
      ${cursorSql}
      ORDER BY created_at ASC, user_id ASC
      LIMIT $${paramIndex}
    `;
    params.push(fetchCount);

    const result = await this.execute<MembershipRow>(client, sql, params);
    return result.rows;
  }

  async countByOrg(client: PoolClient, orgId: string): Promise<number> {
    const row = await this.executeOne<{ count: number }>(
      client,
      `SELECT COUNT(*)::int AS count FROM memberships WHERE organization_id = $1`,
      [orgId],
    );
    return row?.count ?? 0;
  }

  async countByUser(client: PoolClient, userId: string): Promise<number> {
    const row = await this.executeOne<{ count: number }>(
      client,
      `SELECT COUNT(*)::int AS count FROM memberships WHERE user_id = $1`,
      [userId],
    );
    return row?.count ?? 0;
  }

  async findByUserAndOrg(
    client: PoolClient,
    userId: string,
    orgId: string,
  ): Promise<MembershipRow | null> {
    return this.executeOne<MembershipRow>(
      client,
      `SELECT * FROM memberships WHERE user_id = $1 AND organization_id = $2`,
      [userId, orgId],
    );
  }

  async findUserMembershipsByOrgIds(
    client: PoolClient,
    userId: string,
    orgIds: string[],
  ): Promise<MembershipRow[]> {
    if (orgIds.length === 0) return [];
    const result = await this.execute<MembershipRow>(
      client,
      `SELECT * FROM memberships WHERE user_id = $1 AND organization_id = ANY($2::uuid[])`,
      [userId, orgIds],
    );
    return result.rows;
  }

  async updateRole(
    client: PoolClient,
    orgId: string,
    userId: string,
    role: MembershipRole,
  ): Promise<MembershipRow | null> {
    return this.executeOne<MembershipRow>(
      client,
      `UPDATE memberships
       SET role = $1, updated_at = now()
       WHERE organization_id = $2 AND user_id = $3
       RETURNING *`,
      [role, orgId, userId],
    );
  }

  async remove(client: PoolClient, orgId: string, userId: string): Promise<boolean> {
    const result = await this.execute(
      client,
      `DELETE FROM memberships WHERE organization_id = $1 AND user_id = $2`,
      [orgId, userId],
    );
    return (result.rowCount ?? 0) > 0;
  }
}
