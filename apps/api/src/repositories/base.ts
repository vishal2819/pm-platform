import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import {
  buildKeysetWhere,
  decodeCursor,
  encodeCursor,
  type CursorKind,
  type DecodedCursor,
} from '../lib/cursor.js';

/**
 * Base repository providing parameterized query helpers and HMAC cursor composition.
 * Every repository executes against a request-scoped `pg.PoolClient` inside a transaction.
 */
export abstract class BaseRepository {
  /** Execute a parameterized SQL statement on the transaction client. */
  protected async execute<T extends QueryResultRow = QueryResultRow>(
    client: PoolClient,
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResult<T>> {
    return client.query<T>(sql, params);
  }

  /** Execute a parameterized SQL query and return the first row or null. */
  protected async executeOne<T extends QueryResultRow = QueryResultRow>(
    client: PoolClient,
    sql: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    const result = await this.execute<T>(client, sql, params);
    return result.rows[0] ?? null;
  }

  protected encodeCursor(kind: CursorKind, primaryKey: string, id: string): string {
    return encodeCursor(kind, primaryKey, id);
  }

  protected decodeCursor(cursor: string | null | undefined): DecodedCursor | null {
    return decodeCursor(cursor);
  }

  protected buildKeysetWhere(
    cursor: DecodedCursor,
    primaryColumn: string,
    idColumn = 'id',
    startParamIndex = 1,
    direction: 'ASC' | 'DESC' = 'ASC',
  ): { sql: string; params: string[]; nextParamIndex: number } {
    return buildKeysetWhere(cursor, primaryColumn, idColumn, startParamIndex, direction);
  }
}

export interface TaskFilter {
  statusIds?: string[];
  assigneeIds?: string[];
  priorities?: number[];
  labelIds?: string[];
  dueBefore?: string;
  dueAfter?: string;
  overdue?: boolean;
  search?: string;
  unassignedOnly?: boolean;
}

export interface PageResult<T> {
  nodes: T[];
  hasNextPage: boolean;
  endCursor: string | null;
}
