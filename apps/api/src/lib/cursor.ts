import { createHmac, timingSafeEqual } from 'node:crypto';
import { invalidInput } from './errors.js';

const CURSOR_VERSION = '2';

export type CursorKind = 'task' | 'comment' | 'activity' | 'project' | 'membership';

/** Allowlisted casts for the keyset parameter; an arbitrary string must never reach SQL. */
export type KeysetParamCast = '' | '::timestamptz' | '::date';

export interface DecodedCursor {
  version: string;
  kind: CursorKind;
  primaryKey: string;
  id: string;
  /** Sort mode the cursor was issued for; absent on cursors minted before mode tagging. */
  mode?: string;
}

function getCursorSecret(): string {
  const configured = process.env.CURSOR_HMAC_SECRET;
  if (configured && configured.length >= 32) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('CURSOR_HMAC_SECRET must be at least 32 characters in production');
  }
  // Local/unit-test fallback when tests invoke cursor helpers without env bootstrap.
  return 'local-dev-cursor-hmac-secret-key';
}

function base64urlEncode(data: string): string {
  return Buffer.from(data, 'utf8').toString('base64url');
}

function base64urlDecode(data: string): string {
  return Buffer.from(data, 'base64url').toString('utf8');
}

function signCursor(
  version: string,
  kind: string,
  primaryKey: string,
  id: string,
  mode = '',
): string {
  const payload = `${version}|${kind}|${primaryKey}|${id}|${mode}`;
  return createHmac('sha256', getCursorSecret()).update(payload).digest('base64url').slice(0, 16);
}

function verifySignature(
  version: string,
  kind: string,
  primaryKey: string,
  id: string,
  signature: string,
  mode = '',
): boolean {
  const expected = signCursor(version, kind, primaryKey, id, mode);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(signature, 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Encodes a versioned, HMAC-signed opaque keyset cursor. `mode` tags task cursors with the
 * sort order they were issued for and is covered by the signature so it cannot be tampered.
 */
export function encodeCursor(
  kind: CursorKind,
  primaryKey: string,
  id: string,
  mode?: string,
): string {
  const signature = signCursor(CURSOR_VERSION, kind, primaryKey, id, mode ?? '');
  const payload: Record<string, string> = {
    v: CURSOR_VERSION,
    k: kind,
    p: primaryKey,
    i: id,
    s: signature,
  };
  if (mode) payload.m = mode;
  return base64urlEncode(JSON.stringify(payload));
}

/**
 * Decodes and verifies a cursor, returning `null` if invalid or omitted.
 * Used by repository layers; GraphQL boundaries should call `decodeCursorStrict`.
 */
export function decodeCursor(cursor: string | null | undefined): DecodedCursor | null {
  if (!cursor) return null;

  try {
    const parsed = JSON.parse(base64urlDecode(cursor)) as {
      v?: unknown;
      k?: unknown;
      p?: unknown;
      i?: unknown;
      m?: unknown;
      s?: unknown;
    };

    if (
      parsed.v !== CURSOR_VERSION ||
      typeof parsed.k !== 'string' ||
      typeof parsed.p !== 'string' ||
      typeof parsed.i !== 'string' ||
      (parsed.m !== undefined && typeof parsed.m !== 'string') ||
      typeof parsed.s !== 'string'
    ) {
      return null;
    }

    if (!['task', 'comment', 'activity', 'project', 'membership'].includes(parsed.k)) {
      return null;
    }

    const mode = typeof parsed.m === 'string' ? parsed.m : undefined;

    if (!verifySignature(parsed.v, parsed.k, parsed.p, parsed.i, parsed.s, mode ?? '')) {
      return null;
    }

    const decoded: DecodedCursor = {
      version: parsed.v,
      kind: parsed.k as CursorKind,
      primaryKey: parsed.p,
      id: parsed.i,
    };
    if (mode !== undefined) decoded.mode = mode;
    return decoded;
  } catch {
    return null;
  }
}

/** Strictly decodes a cursor and throws `INVALID_INPUT` if tampered, malformed, or wrong kind. */
export function decodeCursorStrict(
  cursor: string | null | undefined,
  expectedKind?: CursorKind,
): DecodedCursor | null {
  if (!cursor) return null;
  const decoded = decodeCursor(cursor);
  if (!decoded || (expectedKind && decoded.kind !== expectedKind)) {
    throw invalidInput('Invalid or tampered pagination cursor');
  }
  return decoded;
}

/**
 * Builds a parameterized tuple keyset predicate using explicit placeholder indices so callers
 * can compose it safely after arbitrary preceding filter parameters.
 *
 * `primaryParamCast` casts only the parameter (e.g. `::timestamptz`) so a text cursor key
 * compares in the column's native type. The column side is left uncast so whatever index
 * applies stays eligible; only the `position` ordering here is actually index-backed.
 */
export function buildKeysetWhere(
  cursor: DecodedCursor,
  primaryColumn: string,
  idColumn = 'id',
  startParamIndex = 1,
  direction: 'ASC' | 'DESC' = 'ASC',
  primaryParamCast: KeysetParamCast = '',
): { sql: string; params: string[]; nextParamIndex: number } {
  const op = direction === 'DESC' ? '<' : '>';
  return {
    sql: `(${primaryColumn}, ${idColumn}) ${op} ($${startParamIndex}${primaryParamCast}, $${startParamIndex + 1})`,
    params: [cursor.primaryKey, cursor.id],
    nextParamIndex: startParamIndex + 2,
  };
}
