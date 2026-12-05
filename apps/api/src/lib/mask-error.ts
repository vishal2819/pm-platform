import { GraphQLError } from 'graphql';
import { logger } from './logger.js';

/** Error codes that the SDL contract exposes to clients with a safe, intentional message. */
const CLIENT_CODES = new Set([
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'INVALID_INPUT',
  'CONFLICT',
  'RATE_LIMITED',
]);

interface ErrorLike {
  message?: unknown;
  path?: unknown;
  locations?: unknown;
  extensions?: { code?: unknown; [key: string]: unknown };
  originalError?: unknown;
}

function asErrorLike(error: unknown): ErrorLike | null {
  return typeof error === 'object' && error !== null ? (error as ErrorLike) : null;
}

function safePath(path: unknown): ReadonlyArray<string | number> | undefined {
  return Array.isArray(path) ? (path as ReadonlyArray<string | number>) : undefined;
}

/**
 * Yoga mask hook: keep intentional, client-safe errors untouched and collapse everything else
 * to a generic INTERNAL error. The full error (with stack) is logged here, server-side only,
 * so operators keep detail while clients never receive it.
 *
 * Duck-typed instead of `instanceof GraphQLError` because the repo can load two `graphql`
 * realms (workspace root vs app), and cross-realm instanceof checks silently fail.
 */
export function maskError(error: unknown): Error {
  const candidate = asErrorLike(error);
  const message = typeof candidate?.message === 'string' ? candidate.message : 'Request failed';
  const code =
    typeof candidate?.extensions?.code === 'string' ? candidate.extensions.code : undefined;
  const extensions = candidate?.extensions ?? {};

  if (code && CLIENT_CODES.has(code)) {
    logger.warn({ err: error, code }, 'GraphQL request rejected');
    return new GraphQLError(message, {
      path: safePath(candidate?.path),
      extensions,
    });
  }

  // Syntax/validation failures produced by graphql-js are safe to echo: they describe the
  // client's own document, carry locations, and never contain server internals.
  const isClientDocumentError =
    !code &&
    candidate !== null &&
    Array.isArray(candidate.locations) &&
    candidate.path === undefined &&
    candidate.originalError === undefined;

  if (isClientDocumentError) {
    logger.warn({ err: error }, 'GraphQL document rejected');
    return new GraphQLError(message, {
      extensions: { code: 'INVALID_INPUT' },
    });
  }

  logger.error({ err: error }, 'Unhandled GraphQL error');
  return new GraphQLError('Internal server error', {
    extensions: { code: 'INTERNAL' },
  });
}
