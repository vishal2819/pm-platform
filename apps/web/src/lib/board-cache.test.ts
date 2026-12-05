import { InMemoryCache } from '@apollo/client';
import { describe, expect, it } from 'vitest';
import { GET_BOARD_COLUMN_TASKS, GET_TASK_SUMMARY } from '../graphql/queries';
import {
  applyMoveTaskToCache,
  buildColumnFilter,
  countActiveFilters,
  type BoardFilterState,
  EMPTY_FILTER_STATE,
} from './board-cache';
import { createCacheConfig } from './apollo';

describe('board-cache helpers', () => {
  it('builds a clean GraphQL TaskFilter omitting empty fields and enforcing unassignedOnly exclusion', () => {
    const state: BoardFilterState = {
      ...EMPTY_FILTER_STATE,
      search: '  auth bug  ',
      priorities: ['HIGH', 'URGENT'],
      assigneeIds: ['u-1'],
      unassignedOnly: true,
      overdue: true,
    };

    const filter = buildColumnFilter(state, 'status-1');
    expect(filter).toEqual({
      statusIds: ['status-1'],
      search: 'auth bug',
      priorities: ['HIGH', 'URGENT'],
      unassignedOnly: true,
      overdue: true,
    });
    expect(filter.assigneeIds).toBeUndefined();
    expect(countActiveFilters(state)).toBe(4);
  });

  it('ignores single-character search terms so the API 2-char minimum is respected', () => {
    const state: BoardFilterState = {
      ...EMPTY_FILTER_STATE,
      search: 'a',
    };
    const filter = buildColumnFilter(state, 'status-1');
    expect(filter.search).toBeUndefined();
  });

  it('moves a task between cached column connections and updates taskSummary counts without refetch', () => {
    const cache = new InMemoryCache(createCacheConfig());
    const projectId = 'proj-1';
    const filterA = { statusIds: ['col-todo'] };
    const filterB = { statusIds: ['col-done'] };

    const task1 = {
      __typename: 'Task' as const,
      id: 'task-1',
      title: 'Fix pagination cursor',
      description: null,
      priority: 'HIGH' as const,
      dueDate: '2026-12-01',
      position: '000001',
      version: 1,
      status: {
        __typename: 'ProjectStatus' as const,
        id: 'col-todo',
        name: 'To do',
        category: 'UNSTARTED' as const,
        sortOrder: 1,
      },
      assignee: null,
      labels: [],
    };

    cache.writeQuery({
      query: GET_BOARD_COLUMN_TASKS,
      variables: { projectId, filter: filterA, first: 25 },
      data: {
        tasks: {
          __typename: 'TaskConnection',
          edges: [{ __typename: 'TaskEdge', cursor: 'cur-1', node: task1 }],
          pageInfo: {
            __typename: 'PageInfo',
            hasNextPage: false,
            hasPreviousPage: false,
            startCursor: 'cur-1',
            endCursor: 'cur-1',
          },
          totalCount: 1,
        },
      },
    });

    cache.writeQuery({
      query: GET_BOARD_COLUMN_TASKS,
      variables: { projectId, filter: filterB, first: 25 },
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
    });

    cache.writeQuery({
      query: GET_TASK_SUMMARY,
      variables: { projectId, filter: undefined },
      data: {
        taskSummary: {
          __typename: 'TaskSummary',
          total: 1,
          overdue: 0,
          byStatus: [
            {
              __typename: 'StatusCount',
              status: {
                __typename: 'ProjectStatus',
                id: 'col-todo',
                name: 'To do',
                category: 'UNSTARTED',
                sortOrder: 1,
              },
              count: 1,
            },
            {
              __typename: 'StatusCount',
              status: {
                __typename: 'ProjectStatus',
                id: 'col-done',
                name: 'Done',
                category: 'COMPLETED',
                sortOrder: 2,
              },
              count: 0,
            },
          ],
          byPriority: [{ __typename: 'PriorityCount', priority: 'HIGH', count: 1 }],
          byAssignee: [{ __typename: 'AssigneeCount', assignee: null, count: 1 }],
        },
      },
    });

    applyMoveTaskToCache(cache, {
      projectId,
      fromStatusId: 'col-todo',
      toStatus: { id: 'col-done', name: 'Done', category: 'COMPLETED', sortOrder: 2 },
      movedTask: {
        ...task1,
        position: '000000',
        version: 2,
        status: {
          __typename: 'ProjectStatus',
          id: 'col-done',
          name: 'Done',
          category: 'COMPLETED',
          sortOrder: 2,
        },
      },
      filterState: EMPTY_FILTER_STATE,
      pageSize: 25,
    });

    const todoAfter = cache.readQuery({
      query: GET_BOARD_COLUMN_TASKS,
      variables: { projectId, filter: filterA, first: 25 },
    });
    const doneAfter = cache.readQuery({
      query: GET_BOARD_COLUMN_TASKS,
      variables: { projectId, filter: filterB, first: 25 },
    });
    const summaryAfter = cache.readQuery({
      query: GET_TASK_SUMMARY,
      variables: { projectId, filter: undefined },
    });

    expect(todoAfter?.tasks.edges).toHaveLength(0);
    expect(todoAfter?.tasks.totalCount).toBe(0);
    expect(doneAfter?.tasks.edges).toHaveLength(1);
    expect(doneAfter?.tasks.edges[0]?.node.id).toBe('task-1');
    expect(doneAfter?.tasks.totalCount).toBe(1);
    expect(summaryAfter?.taskSummary.byStatus.find((s) => s.status.id === 'col-todo')?.count).toBe(
      0,
    );
    expect(summaryAfter?.taskSummary.byStatus.find((s) => s.status.id === 'col-done')?.count).toBe(
      1,
    );
  });
});
