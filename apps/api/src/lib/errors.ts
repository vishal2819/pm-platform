import { GraphQLError } from 'graphql';

export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVALID_INPUT'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'INTERNAL';

/** Creates a GraphQL error carrying a stable `extensions.code` from the SDL contract. */
export function appError(code: ErrorCode, message: string): GraphQLError {
  return new GraphQLError(message, {
    extensions: { code },
  });
}

export const unauthenticated = (message = 'Authentication required'): GraphQLError =>
  appError('UNAUTHENTICATED', message);

export const forbidden = (
  message = 'You do not have permission to perform this action',
): GraphQLError => appError('FORBIDDEN', message);

export const notFound = (message = 'Resource not found'): GraphQLError =>
  appError('NOT_FOUND', message);

export const invalidInput = (message: string): GraphQLError => appError('INVALID_INPUT', message);

export const conflict = (message: string): GraphQLError => appError('CONFLICT', message);

export const rateLimited = (message = 'Too many requests; please retry shortly'): GraphQLError =>
  appError('RATE_LIMITED', message);

export const internalError = (message = 'Internal server error'): GraphQLError =>
  appError('INTERNAL', message);
