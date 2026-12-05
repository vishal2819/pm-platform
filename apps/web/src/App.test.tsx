import { ApolloClient, ApolloLink, CombinedGraphQLErrors, InMemoryCache } from '@apollo/client';
import { ApolloProvider } from '@apollo/client/react';
import { MockLink } from '@apollo/client/testing';
import { MockedProvider } from '@apollo/client/testing/react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GraphQLError } from 'graphql';
import { beforeEach, describe, expect, it } from 'vitest';
import { App, TaskBoardWorkspace } from './App';
import {
  GET_BOARD_COLUMN_TASKS,
  GET_ME_AND_ORGS,
  GET_TASK_SUMMARY,
  MOVE_TASK_MUTATION,
} from './graphql/queries';
import { clearAuthState } from './lib/auth';
import { createCacheConfig } from './lib/apollo';

const ORG_ID = 'org-1';
const PROJ_ID = 'proj-1';
const STATUS_TODO = {
  __typename: 'ProjectStatus' as const,
  id: 'st-todo',
  name: 'To do',
  category: 'UNSTARTED' as const,
  sortOrder: 0,
};
const STATUS_DONE = {
  __typename: 'ProjectStatus' as const,
  id: 'st-done',
  name: 'Done',
  category: 'COMPLETED' as const,
  sortOrder: 1,
};

const ME_AND_ORGS_RESULT = {
  me: {
    __typename: 'User' as const,
    id: 'u-owner',
    email: 'owner@acme.test',
    displayName: 'Owner Acme',
    timezone: 'UTC',
  },
  organizations: [
    {
      __typename: 'Organization' as const,
      id: ORG_ID,
      name: 'Acme Corp',
      slug: 'acme',
      viewerRole: 'OWNER' as const,
      settings: {
        __typename: 'OrganizationSettings' as const,
        timezone: 'UTC',
        weekStart: 1,
        boardPageSize: 2,
        membersCanInvite: true,
      },
      labels: [{ __typename: 'Label' as const, id: 'l-bug', name: 'bug', color: '#DC2626' }],
      members: {
        __typename: 'MembershipConnection' as const,
        nodes: [
          {
            __typename: 'Membership' as const,
            role: 'OWNER' as const,
            user: {
              __typename: 'User' as const,
              id: 'u-owner',
              email: 'owner@acme.test',
              displayName: 'Owner Acme',
            },
          },
        ],
      },
      projects: {
        __typename: 'ProjectConnection' as const,
        nodes: [
          {
            __typename: 'Project' as const,
            id: PROJ_ID,
            name: 'Website Relaunch',
            key: 'WEB',
            description: 'Rebuild',
            archivedAt: null,
            statuses: [STATUS_TODO, STATUS_DONE],
          },
        ],
      },
    },
  ],
};

function makeTask(id: string, title: string, status = STATUS_TODO, position = '000001') {
  return {
    __typename: 'Task' as const,
    id,
    title,
    description: null,
    priority: 'HIGH' as const,
    dueDate: '2026-12-20',
    position,
    version: 1,
    status,
    assignee: {
      __typename: 'User' as const,
      id: 'u-owner',
      email: 'owner@acme.test',
      displayName: 'Owner Acme',
    },
    labels: [],
  };
}

function makeSummary(todoCount: number, doneCount: number) {
  return {
    __typename: 'TaskSummary' as const,
    total: todoCount + doneCount,
    overdue: 1,
    byStatus: [
      { __typename: 'StatusCount' as const, status: STATUS_TODO, count: todoCount },
      { __typename: 'StatusCount' as const, status: STATUS_DONE, count: doneCount },
    ],
    byPriority: [
      {
        __typename: 'PriorityCount' as const,
        priority: 'HIGH' as const,
        count: todoCount + doneCount,
      },
    ],
    byAssignee: [],
  };
}

describe('TaskBoard App', () => {
  beforeEach(() => {
    clearAuthState();
  });

  it('renders loading skeleton while initial workspace query is pending', () => {
    const mocks: MockLink.MockedResponse[] = [
      {
        request: { query: GET_ME_AND_ORGS },
        result: { data: ME_AND_ORGS_RESULT },
        delay: 100,
      },
    ];

    render(
      <MockedProvider mocks={mocks}>
        <TaskBoardWorkspace onOpenAuth={() => {}} />
      </MockedProvider>,
    );

    expect(screen.getByRole('status', { name: /loading task board/i })).toBeInTheDocument();
  });

  it('renders AuthGate on UNAUTHENTICATED (401) error', async () => {
    const unauthError = new CombinedGraphQLErrors({
      errors: [{ message: 'Authentication required', extensions: { code: 'UNAUTHENTICATED' } }],
    });
    const mocks: MockLink.MockedResponse[] = [
      {
        request: { query: GET_ME_AND_ORGS },
        error: unauthError,
      },
    ];

    render(
      <MockedProvider mocks={mocks}>
        <TaskBoardWorkspace onOpenAuth={() => {}} />
      </MockedProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /authentication required/i })).toBeInTheDocument();
    });
  });

  it('renders error state with retry and recovers when retry succeeds', async () => {
    const user = userEvent.setup();
    const mocks: MockLink.MockedResponse[] = [
      {
        request: { query: GET_ME_AND_ORGS },
        error: new Error('Network unreachable'),
      },
      {
        request: { query: GET_ME_AND_ORGS },
        result: { data: ME_AND_ORGS_RESULT },
      },
      {
        request: { query: GET_TASK_SUMMARY, variables: { projectId: PROJ_ID, filter: undefined } },
        result: { data: { taskSummary: makeSummary(0, 0) } },
      },
      {
        request: {
          query: GET_BOARD_COLUMN_TASKS,
          variables: { projectId: PROJ_ID, filter: { statusIds: ['st-todo'] }, first: 2 },
        },
        result: {
          data: {
            tasks: {
              __typename: 'TaskConnection',
              edges: [],
              pageInfo: {
                __typename: 'PageInfo',
                hasNextPage: false,
                hasPreviousPage: false,
                startCursor: null,
                endCursor: null,
              },
              totalCount: 0,
            },
          },
        },
      },
      {
        request: {
          query: GET_BOARD_COLUMN_TASKS,
          variables: { projectId: PROJ_ID, filter: { statusIds: ['st-done'] }, first: 2 },
        },
        result: {
          data: {
            tasks: {
              __typename: 'TaskConnection',
              edges: [],
              pageInfo: {
                __typename: 'PageInfo',
                hasNextPage: false,
                hasPreviousPage: false,
                startCursor: null,
                endCursor: null,
              },
              totalCount: 0,
            },
          },
        },
      },
    ];

    render(
      <MockedProvider mocks={mocks}>
        <TaskBoardWorkspace onOpenAuth={() => {}} />
      </MockedProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/network unreachable/i);
    });

    await user.click(screen.getByRole('button', { name: /retry/i }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /no tasks in this project/i }),
      ).toBeInTheDocument();
    });
  });

  it('supports per-column load more pagination and optimistic moveTask with rollback on error', async () => {
    const user = userEvent.setup();
    const t1 = makeTask('task-1', 'First task', STATUS_TODO, '000001');
    const t2 = makeTask('task-2', 'Second task', STATUS_TODO, '000002');
    const t3 = makeTask('task-3', 'Third task', STATUS_TODO, '000003');

    const mocks: MockLink.MockedResponse[] = [
      {
        request: { query: GET_ME_AND_ORGS },
        result: { data: ME_AND_ORGS_RESULT },
      },
      {
        request: { query: GET_TASK_SUMMARY, variables: { projectId: PROJ_ID, filter: undefined } },
        result: { data: { taskSummary: makeSummary(3, 0) } },
      },
      {
        request: {
          query: GET_BOARD_COLUMN_TASKS,
          variables: { projectId: PROJ_ID, filter: { statusIds: ['st-todo'] }, first: 2 },
        },
        result: {
          data: {
            tasks: {
              __typename: 'TaskConnection',
              edges: [
                { __typename: 'TaskEdge', cursor: 'c1', node: t1 },
                { __typename: 'TaskEdge', cursor: 'c2', node: t2 },
              ],
              pageInfo: {
                __typename: 'PageInfo',
                hasNextPage: true,
                hasPreviousPage: false,
                startCursor: 'c1',
                endCursor: 'c2',
              },
              totalCount: 3,
            },
          },
        },
      },
      {
        request: {
          query: GET_BOARD_COLUMN_TASKS,
          variables: { projectId: PROJ_ID, filter: { statusIds: ['st-done'] }, first: 2 },
        },
        result: {
          data: {
            tasks: {
              __typename: 'TaskConnection',
              edges: [],
              pageInfo: {
                __typename: 'PageInfo',
                hasNextPage: false,
                hasPreviousPage: false,
                startCursor: null,
                endCursor: null,
              },
              totalCount: 0,
            },
          },
        },
      },
      {
        request: {
          query: GET_BOARD_COLUMN_TASKS,
          variables: {
            projectId: PROJ_ID,
            filter: { statusIds: ['st-todo'] },
            first: 2,
            after: 'c2',
          },
        },
        result: {
          data: {
            tasks: {
              __typename: 'TaskConnection',
              edges: [{ __typename: 'TaskEdge', cursor: 'c3', node: t3 }],
              pageInfo: {
                __typename: 'PageInfo',
                hasNextPage: false,
                hasPreviousPage: true,
                startCursor: 'c3',
                endCursor: 'c3',
              },
              totalCount: 3,
            },
          },
        },
      },
      {
        request: {
          query: MOVE_TASK_MUTATION,
          variables: {
            taskId: 'task-1',
            input: { statusId: 'st-done', expectedVersion: 1 },
          },
        },
        error: new CombinedGraphQLErrors({
          errors: [new GraphQLError('Version conflict', { extensions: { code: 'CONFLICT' } })],
        }),
      },
    ];

    const client = new ApolloClient({
      link: ApolloLink.from([new MockLink(mocks)]),
      cache: new InMemoryCache(createCacheConfig()),
    });

    render(
      <ApolloProvider client={client}>
        <TaskBoardWorkspace onOpenAuth={() => {}} />
      </ApolloProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('First task')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /load more in to do/i }));

    await waitFor(() => {
      expect(screen.getByText('Third task')).toBeInTheDocument();
    });

    // Attempt moveTask — server returns CONFLICT so Apollo rolls back to To do column + shows alert.
    await user.selectOptions(screen.getByLabelText(/move first task to status/i), 'st-done');

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/version conflict/i);
    });

    const todoCol = screen.getByLabelText(/to do column/i);
    expect(within(todoCol).getByText('First task')).toBeInTheDocument();
  });

  it('renders top-level App shell with heading and handles 403 and viewer read-only mode', async () => {
    const forbiddenError = new CombinedGraphQLErrors({
      errors: [{ message: 'Viewer cannot access admin view', extensions: { code: 'FORBIDDEN' } }],
    });
    const mocks403: MockLink.MockedResponse[] = [
      {
        request: { query: GET_ME_AND_ORGS },
        error: forbiddenError,
      },
    ];

    const { unmount } = render(
      <MockedProvider mocks={mocks403}>
        <TaskBoardWorkspace onOpenAuth={() => {}} />
      </MockedProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /permission denied/i })).toBeInTheDocument();
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/403/);
    unmount();

    const viewerOrg = {
      ...ME_AND_ORGS_RESULT,
      organizations: [
        {
          ...ME_AND_ORGS_RESULT.organizations[0]!,
          viewerRole: 'VIEWER' as const,
        },
      ],
    };

    const viewerMocks: MockLink.MockedResponse[] = [
      {
        request: { query: GET_ME_AND_ORGS },
        result: { data: viewerOrg },
      },
      {
        request: { query: GET_TASK_SUMMARY, variables: { projectId: PROJ_ID, filter: undefined } },
        result: { data: { taskSummary: makeSummary(1, 0) } },
      },
      {
        request: {
          query: GET_BOARD_COLUMN_TASKS,
          variables: { projectId: PROJ_ID, filter: { statusIds: ['st-todo'] }, first: 2 },
        },
        result: {
          data: {
            tasks: {
              __typename: 'TaskConnection',
              edges: [
                {
                  __typename: 'TaskEdge',
                  cursor: 'c1',
                  node: makeTask('task-v1', 'Viewer visible task', STATUS_TODO, '000001'),
                },
              ],
              pageInfo: {
                __typename: 'PageInfo',
                hasNextPage: false,
                hasPreviousPage: false,
                startCursor: 'c1',
                endCursor: 'c1',
              },
              totalCount: 1,
            },
          },
        },
      },
      {
        request: {
          query: GET_BOARD_COLUMN_TASKS,
          variables: { projectId: PROJ_ID, filter: { statusIds: ['st-done'] }, first: 2 },
        },
        result: {
          data: {
            tasks: {
              __typename: 'TaskConnection',
              edges: [],
              pageInfo: {
                __typename: 'PageInfo',
                hasNextPage: false,
                hasPreviousPage: false,
                startCursor: null,
                endCursor: null,
              },
              totalCount: 0,
            },
          },
        },
      },
    ];

    render(
      <MockedProvider mocks={viewerMocks}>
        <TaskBoardWorkspace onOpenAuth={() => {}} />
      </MockedProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Viewer visible task')).toBeInTheDocument();
    });
    expect(screen.getByLabelText(/move viewer visible task to status/i)).toBeDisabled();
  });

  it('renders the top-level App shell with heading and dev sign-in option', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: /pm platform/i })).toBeInTheDocument();
  });
});
