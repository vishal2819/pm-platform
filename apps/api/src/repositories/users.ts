import type { PoolClient } from 'pg';
import { BaseRepository } from './base.js';

export interface UserRow extends Record<string, unknown> {
  id: string;
  email: string;
  display_name: string;
  timezone: string;
  created_at: string;
  updated_at: string;
}

export interface UserUpdateInput {
  displayName?: string;
  timezone?: string;
}

export class UserRepository extends BaseRepository {
  /**
   * Find user by ID.
   * RLS: user can see themselves + teammates in shared orgs.
   */
  async findById(client: PoolClient, id: string): Promise<UserRow | null> {
    const sql = `
      SELECT * FROM users
      WHERE id = $1
    `;
    return this.executeOne<UserRow>(client, sql, [id]);
  }

  /**
   * Find users by IDs (batch lookup for DataLoader).
   */
  async findByIds(client: PoolClient, ids: string[]): Promise<UserRow[]> {
    if (ids.length === 0) return [];

    const sql = `
      SELECT * FROM users
      WHERE id = ANY($1)
    `;
    const result = await this.execute(client, sql, [ids]);
    return result.rows as UserRow[];
  }

  /**
   * Find user by email.
   */
  async findByEmail(client: PoolClient, email: string): Promise<UserRow | null> {
    const sql = `
      SELECT * FROM users
      WHERE email = $1
    `;
    return this.executeOne<UserRow>(client, sql, [email.toLowerCase()]);
  }

  /**
   * Update user profile (self only, enforced by RLS).
   */
  async update(client: PoolClient, id: string, input: UserUpdateInput): Promise<UserRow | null> {
    const sets: string[] = [];
    const params: unknown[] = [id];

    if (input.displayName !== undefined) {
      sets.push(`display_name = $${params.length + 1}`);
      params.push(input.displayName);
    }
    if (input.timezone !== undefined) {
      sets.push(`timezone = $${params.length + 1}`);
      params.push(input.timezone);
    }

    if (sets.length === 0) {
      return this.findById(client, id);
    }

    const sql = `
      UPDATE users
      SET ${sets.join(', ')}, updated_at = now()
      WHERE id = $1
      RETURNING *
    `;
    const result = await this.execute(client, sql, params);
    return (result.rows[0] as UserRow | null) ?? null;
  }
}
