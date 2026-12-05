import type { PoolClient } from 'pg';
import { BaseRepository } from './base.js';

export type InvitationState = 'pending' | 'accepted' | 'revoked' | 'expired';
export type MembershipRole = 'owner' | 'admin' | 'member' | 'viewer';

export interface InvitationRow extends Record<string, unknown> {
  id: string;
  organization_id: string;
  email: string;
  role: MembershipRole;
  invited_by: string | null;
  token_hash: string;
  state: InvitationState;
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface InvitationCreateInput {
  orgId: string;
  email: string;
  role: MembershipRole;
  invitedBy: string;
  tokenHash: string;
}

export class InvitationRepository extends BaseRepository {
  /**
   * Create a new invitation.
   */
  async create(client: PoolClient, input: InvitationCreateInput): Promise<InvitationRow> {
    const sql = `
      INSERT INTO invitations (organization_id, email, role, invited_by, token_hash)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (organization_id, email) WHERE state = 'pending'
      DO UPDATE SET role = EXCLUDED.role,
                    invited_by = EXCLUDED.invited_by,
                    token_hash = EXCLUDED.token_hash,
                    expires_at = now() + interval '7 days',
                    state = 'pending',
                    accepted_at = NULL,
                    updated_at = now()
      RETURNING *
    `;
    const result = await this.execute(client, sql, [
      input.orgId,
      input.email.toLowerCase(),
      input.role,
      input.invitedBy,
      input.tokenHash,
    ]);
    const row = result.rows[0] as InvitationRow | undefined;
    if (!row) throw new Error('Failed to create invitation');
    return row;
  }

  async findById(client: PoolClient, id: string): Promise<InvitationRow | null> {
    return this.executeOne<InvitationRow>(
      client,
      `SELECT * FROM invitations
       WHERE id = $1
         AND organization_id IN (SELECT app.current_org_ids())`,
      [id],
    );
  }

  /**
   * Find invitation by token hash.
   */
  async findByTokenHash(client: PoolClient, tokenHash: string): Promise<InvitationRow | null> {
    const sql = `
      SELECT * FROM invitations
      WHERE token_hash = $1
        AND organization_id IN (SELECT app.current_org_ids())
    `;
    return this.executeOne<InvitationRow>(client, sql, [tokenHash]);
  }

  /**
   * Revoke an invitation (admin only).
   */
  async revoke(client: PoolClient, invitationId: string): Promise<InvitationRow | null> {
    const sql = `
      UPDATE invitations
      SET state = 'revoked', updated_at = now()
      WHERE id = $1
        AND organization_id IN (SELECT app.current_org_ids())
        AND state = 'pending'
      RETURNING *
    `;
    const result = await this.execute(client, sql, [invitationId]);
    return (result.rows[0] as InvitationRow | null) ?? null;
  }

  /**
   * Accept an invitation (calls app.accept_invitation).
   * Returns the user_id of the new membership.
   */
  async accept(client: PoolClient, tokenHash: string): Promise<string> {
    const result = await this.execute(client, 'SELECT app.accept_invitation($1)', [tokenHash]);
    return (result.rows[0] as { accept_invitation: string } | undefined)?.accept_invitation ?? '';
  }

  /**
   * Find pending invitation by email and organization.
   */
  async findPendingByEmailAndOrg(
    client: PoolClient,
    email: string,
    orgId: string,
  ): Promise<InvitationRow | null> {
    const sql = `
      SELECT * FROM invitations
      WHERE email = $1
        AND organization_id = $2
        AND state = 'pending'
        AND expires_at > now()
    `;
    return this.executeOne<InvitationRow>(client, sql, [email.toLowerCase(), orgId]);
  }
}
