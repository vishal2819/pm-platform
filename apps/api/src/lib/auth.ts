import { jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { GraphQLError } from 'graphql';

export interface AuthContext {
  userId: string;
  orgIds: string[];
  claims: JWTPayload;
}

export const DEV_AUTH_COOKIE = 'pm_dev_token';

const encoder = new TextEncoder();

function getSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET not configured');
  }
  return encoder.encode(secret);
}

/** Verifies an HS256/RS256-compatible JWT using configured issuer, audience, and expiry. */
export async function verifyToken(token: string): Promise<AuthContext> {
  try {
    const { payload } = await jwtVerify(token, getSecret(), {
      issuer: process.env.JWT_ISSUER,
      audience: process.env.JWT_AUDIENCE,
    });

    const userId = payload.sub;
    if (!userId || typeof userId !== 'string') {
      throw new GraphQLError('Invalid token: missing sub claim', {
        extensions: { code: 'UNAUTHENTICATED' },
      });
    }

    const orgIds = (payload.orgIds as string[] | undefined) ?? [];
    if (!Array.isArray(orgIds)) {
      throw new GraphQLError('Invalid token: orgIds must be an array', {
        extensions: { code: 'UNAUTHENTICATED' },
      });
    }

    return { userId, orgIds, claims: payload };
  } catch (error) {
    if (error instanceof GraphQLError) throw error;
    throw new GraphQLError('Invalid or expired token', {
      extensions: { code: 'UNAUTHENTICATED' },
    });
  }
}

/** Extracts a token from `Authorization: Bearer <token>`. */
export function extractBearerToken(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') return null;
  return parts[1] ?? null;
}

/** Extracts `pm_dev_token` from a raw `Cookie` request header. */
export function extractCookieToken(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [rawName, ...rest] = part.trim().split('=');
    if (rawName === DEV_AUTH_COOKIE) {
      const value = rest.join('=').trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

/**
 * Issues a short-lived local development HS256 token. Explicitly forbidden in production.
 */
export async function issueDevToken(userId: string, orgIds: string[] = []): Promise<string> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Dev token issuance is disabled in production');
  }
  const issuer = process.env.JWT_ISSUER;
  const audience = process.env.JWT_AUDIENCE;
  if (!issuer || !audience) {
    throw new Error('JWT_ISSUER and JWT_AUDIENCE must be configured');
  }

  return new SignJWT({ orgIds })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(getSecret());
}
