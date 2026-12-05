import {
  ApolloClient,
  ApolloLink,
  CombinedGraphQLErrors,
  HttpLink,
  InMemoryCache,
  type InMemoryCacheConfig,
} from '@apollo/client';
import { SetContextLink } from '@apollo/client/link/context';
import { ErrorLink } from '@apollo/client/link/error';
import type { TaskConnection } from '../graphql/types';
import { getInMemoryToken } from './auth';

export interface AuthErrorHandlers {
  onUnauthenticated?: () => void;
  onForbidden?: (message: string) => void;
}

/**
 * Shared cache configuration with explicit `keyFields` and keyset cursor merge policy on
 * `Query.tasks`, partitioned by `projectId` and `filter`.
 */
export function createCacheConfig(): InMemoryCacheConfig {
  return {
    typePolicies: {
      Organization: { keyFields: ['id'] },
      Project: { keyFields: ['id'] },
      ProjectStatus: { keyFields: ['id'] },
      Task: { keyFields: ['id'] },
      User: { keyFields: ['id'] },
      Label: { keyFields: ['id'] },
      Query: {
        fields: {
          tasks: {
            keyArgs: ['projectId', 'filter'],
            merge(
              existing: TaskConnection | undefined,
              incoming: TaskConnection,
              { args },
            ): TaskConnection {
              // Fresh page-1 load (no `after` cursor) replaces prior edges so mutations/refetches stay exact.
              if (!args?.['after'] || !existing) {
                return incoming;
              }
              const seen = new Set(existing.edges.map((edge) => edge.cursor));
              const mergedEdges = [
                ...existing.edges,
                ...incoming.edges.filter((edge) => !seen.has(edge.cursor)),
              ];
              return {
                ...incoming,
                edges: mergedEdges,
                totalCount: incoming.totalCount ?? existing.totalCount,
              };
            },
          },
        },
      },
    },
  };
}

/** Extracts GraphQL `extensions.code` if present on an Apollo error. */
export function getGraphQLErrorCode(error: unknown): string | null {
  if (CombinedGraphQLErrors.is(error)) {
    const first = error.errors[0];
    const code = first?.extensions?.['code'];
    return typeof code === 'string' ? code : null;
  }
  return null;
}

/**
 * Builds the browser Apollo Client instance using same-origin `/graphql` with httpOnly
 * cookies (`credentials: 'include'`) and optional in-memory Bearer fallback.
 */
export function createAppApolloClient(handlers: AuthErrorHandlers = {}): ApolloClient {
  const authLink = new SetContextLink((prevContext) => {
    const token = getInMemoryToken();
    const prevHeaders = (prevContext['headers'] as Record<string, string> | undefined) ?? {};
    if (!token) {
      return { headers: prevHeaders };
    }
    return {
      headers: {
        ...prevHeaders,
        Authorization: `Bearer ${token}`,
      },
    };
  });

  const errorLink = new ErrorLink(({ error }) => {
    const code = getGraphQLErrorCode(error);
    if (code === 'UNAUTHENTICATED') {
      handlers.onUnauthenticated?.();
      return;
    }
    if (code === 'FORBIDDEN') {
      handlers.onForbidden?.(error.message);
      return;
    }
    if (
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      (error as { statusCode?: number }).statusCode === 401
    ) {
      handlers.onUnauthenticated?.();
    }
  });

  const httpLink = new HttpLink({
    uri: '/graphql',
    credentials: 'include',
  });

  return new ApolloClient({
    link: ApolloLink.from([errorLink, authLink, httpLink]),
    cache: new InMemoryCache(createCacheConfig()),
  });
}
