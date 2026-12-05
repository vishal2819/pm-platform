import type { PoolClient } from 'pg';
import { BaseRepository } from './base.js';

export interface OrgRow extends Record<string, unknown> {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  updated_at: string;
}

export interface OrgSettingsRow extends Record<string, unknown> {
  organization_id: string;
  timezone: string;
  week_start: number;
  board_page_size: number;
  members_can_invite: boolean;
  created_at: string;
  updated_at: string;
}

export class OrganizationRepository extends BaseRepository {
  async findById(client: PoolClient, id: string): Promise<OrgRow | null> {
    return this.executeOne<OrgRow>(
      client,
      `SELECT * FROM organizations WHERE id = $1 AND id IN (SELECT app.current_org_ids())`,
      [id],
    );
  }

  async findByIds(client: PoolClient, ids: string[]): Promise<OrgRow[]> {
    if (ids.length === 0) return [];
    const result = await this.execute<OrgRow>(
      client,
      `SELECT * FROM organizations WHERE id = ANY($1::uuid[]) AND id IN (SELECT app.current_org_ids())`,
      [ids],
    );
    return result.rows;
  }

  async findByUser(client: PoolClient, userId: string): Promise<OrgRow[]> {
    const result = await this.execute<OrgRow>(
      client,
      `SELECT o.* FROM organizations o
       JOIN memberships m ON m.organization_id = o.id
       WHERE m.user_id = $1
       ORDER BY o.created_at ASC
       LIMIT 10`,
      [userId],
    );
    return result.rows;
  }

  async create(client: PoolClient, name: string, slug: string): Promise<string> {
    const row = await this.executeOne<{ create_organization: string }>(
      client,
      'SELECT app.create_organization($1, $2) AS create_organization',
      [name, slug.toLowerCase()],
    );
    if (!row) throw new Error('Failed to create organization');
    return row.create_organization;
  }

  async updateSettings(
    client: PoolClient,
    orgId: string,
    settings: Partial<Omit<OrgSettingsRow, 'organization_id' | 'created_at' | 'updated_at'>>,
  ): Promise<OrgSettingsRow | null> {
    const sets: string[] = [];
    const params: unknown[] = [orgId];

    if (settings.timezone !== undefined) {
      sets.push(`timezone = $${params.length + 1}`);
      params.push(settings.timezone);
    }
    if (settings.week_start !== undefined) {
      sets.push(`week_start = $${params.length + 1}`);
      params.push(settings.week_start);
    }
    if (settings.board_page_size !== undefined) {
      sets.push(`board_page_size = $${params.length + 1}`);
      params.push(settings.board_page_size);
    }
    if (settings.members_can_invite !== undefined) {
      sets.push(`members_can_invite = $${params.length + 1}`);
      params.push(settings.members_can_invite);
    }

    if (sets.length === 0) {
      return this.getSettings(client, orgId);
    }

    const sql = `
      UPDATE organization_settings
      SET ${sets.join(', ')}, updated_at = now()
      WHERE organization_id = $1
      RETURNING *
    `;
    return this.executeOne<OrgSettingsRow>(client, sql, params);
  }

  async getSettings(client: PoolClient, orgId: string): Promise<OrgSettingsRow | null> {
    return this.executeOne<OrgSettingsRow>(
      client,
      `SELECT * FROM organization_settings WHERE organization_id = $1`,
      [orgId],
    );
  }

  async getSettingsByOrgIds(client: PoolClient, orgIds: string[]): Promise<OrgSettingsRow[]> {
    if (orgIds.length === 0) return [];
    const result = await this.execute<OrgSettingsRow>(
      client,
      `SELECT * FROM organization_settings WHERE organization_id = ANY($1::uuid[])`,
      [orgIds],
    );
    return result.rows;
  }
}
