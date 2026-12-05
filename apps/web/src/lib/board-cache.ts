import type { ApolloCache } from '@apollo/client';
import { GET_BOARD_COLUMN_TASKS, GET_TASK_SUMMARY } from '../graphql/queries';
import type {
  Priority,
  ProjectStatusItem,
  TaskCardItem,
  TaskConnection,
  TaskFilterInput,
  TaskSummaryData,
} from '../graphql/types';

export interface BoardFilterState {
  search: string;
  priorities: Priority[];
  assigneeIds: string[];
  unassignedOnly: boolean;
  labelIds: string[];
  dueAfter: string;
  dueBefore: string;
  overdue: boolean;
}

export const EMPTY_FILTER_STATE: BoardFilterState = {
  search: '',
  priorities: [],
  assigneeIds: [],
  unassignedOnly: false,
  labelIds: [],
  dueAfter: '',
  dueBefore: '',
  overdue: false,
};

/** Counts active filter facets (excluding the per-column status constraint). */
export function countActiveFilters(state: BoardFilterState): number {
  let count = 0;
  if (state.search.trim().length >= 2) count += 1;
  if (state.priorities.length > 0) count += 1;
  if (state.unassignedOnly || state.assigneeIds.length > 0) count += 1;
  if (state.labelIds.length > 0) count += 1;
  if (state.dueAfter || state.dueBefore) count += 1;
  if (state.overdue) count += 1;
  return count;
}

/**
 * Converts UI filter state into the GraphQL `TaskFilter` input expected by `taskSummary`.
 * Returns `undefined` when no filters are active so cache keys stay clean.
 */
export function buildSummaryFilter(state: BoardFilterState): TaskFilterInput | undefined {
  const filter: TaskFilterInput = {};
  const trimmedSearch = state.search.trim();
  if (trimmedSearch.length >= 2 && trimmedSearch.length <= 100) {
    filter.search = trimmedSearch;
  }
  if (state.priorities.length > 0) {
    filter.priorities = state.priorities;
  }
  if (state.unassignedOnly) {
    // Contract forbids combining unassignedOnly with non-empty assigneeIds.
    filter.unassignedOnly = true;
  } else if (state.assigneeIds.length > 0) {
    filter.assigneeIds = state.assigneeIds;
  }
  if (state.labelIds.length > 0) {
    filter.labelIds = state.labelIds;
  }
  if (state.dueAfter) {
    filter.dueAfter = state.dueAfter;
  }
  if (state.dueBefore) {
    filter.dueBefore = state.dueBefore;
  }
  if (state.overdue) {
    filter.overdue = true;
  }
  return Object.keys(filter).length > 0 ? filter : undefined;
}

/** Builds the per-column `TaskFilter` with `statusIds: [statusId]` merged in. */
export function buildColumnFilter(state: BoardFilterState, statusId: string): TaskFilterInput {
  return {
    ...(buildSummaryFilter(state) ?? {}),
    statusIds: [statusId],
  };
}

/** Calendar-date overdue check in UTC/local ISO YYYY-MM-DD comparison for display badges. */
export function isTaskOverdue(task: Pick<TaskCardItem, 'dueDate' | 'status'>): boolean {
  if (!task.dueDate) return false;
  if (task.status.category === 'COMPLETED' || task.status.category === 'CANCELED') {
    return false;
  }
  const today = new Date().toISOString().slice(0, 10);
  return task.dueDate < today;
}

export interface MoveTaskCacheUpdateInput {
  projectId: string;
  fromStatusId: string;
  toStatus: ProjectStatusItem;
  movedTask: TaskCardItem;
  filterState: BoardFilterState;
  pageSize: number;
}

/**
 * Updates the source column, destination column, and `taskSummary` counts in Apollo's normalized
 * cache after `moveTask` (used for both optimistic updates and confirmed server responses).
 */
export function applyMoveTaskToCache(cache: ApolloCache, input: MoveTaskCacheUpdateInput): void {
  const { projectId, fromStatusId, toStatus, movedTask, filterState, pageSize } = input;
  const fromFilter = buildColumnFilter(filterState, fromStatusId);
  const toFilter = buildColumnFilter(filterState, toStatus.id);

  if (fromStatusId === toStatus.id) {
    const colData = cache.readQuery({
      query: GET_BOARD_COLUMN_TASKS,
      variables: { projectId, filter: fromFilter, first: pageSize },
    });
    if (colData) {
      const updatedEdges = colData.tasks.edges
        .map((edge) => (edge.node.id === movedTask.id ? { ...edge, node: movedTask } : edge))
        .sort((a, b) => a.node.position.localeCompare(b.node.position));
      cache.writeQuery({
        query: GET_BOARD_COLUMN_TASKS,
        variables: { projectId, filter: fromFilter, first: pageSize },
        data: { tasks: { ...colData.tasks, edges: updatedEdges } },
      });
    }
    return;
  }

  const fromData = cache.readQuery({
    query: GET_BOARD_COLUMN_TASKS,
    variables: { projectId, filter: fromFilter, first: pageSize },
  });
  let removedEdgeCursor: string | null = null;
  if (fromData) {
    const remaining = fromData.tasks.edges.filter((edge) => {
      if (edge.node.id === movedTask.id) {
        removedEdgeCursor = edge.cursor;
        return false;
      }
      return true;
    });
    const nextConnection: TaskConnection = {
      ...fromData.tasks,
      edges: remaining,
      totalCount:
        fromData.tasks.totalCount !== null ? Math.max(0, fromData.tasks.totalCount - 1) : null,
    };
    cache.writeQuery({
      query: GET_BOARD_COLUMN_TASKS,
      variables: { projectId, filter: fromFilter, first: pageSize },
      data: { tasks: nextConnection },
    });
  }

  const toData = cache.readQuery({
    query: GET_BOARD_COLUMN_TASKS,
    variables: { projectId, filter: toFilter, first: pageSize },
  });
  if (toData) {
    const withoutDup = toData.tasks.edges.filter((edge) => edge.node.id !== movedTask.id);
    const nextEdge = {
      __typename: 'TaskEdge' as const,
      cursor: removedEdgeCursor ?? `optimistic:${movedTask.id}`,
      node: movedTask,
    };
    const nextEdges = [...withoutDup, nextEdge].sort((a, b) =>
      a.node.position.localeCompare(b.node.position),
    );
    const nextConnection: TaskConnection = {
      ...toData.tasks,
      edges: nextEdges,
      totalCount: toData.tasks.totalCount !== null ? toData.tasks.totalCount + 1 : null,
    };
    cache.writeQuery({
      query: GET_BOARD_COLUMN_TASKS,
      variables: { projectId, filter: toFilter, first: pageSize },
      data: { tasks: nextConnection },
    });
  }

  const summaryFilter = buildSummaryFilter(filterState);
  const summaryData = cache.readQuery({
    query: GET_TASK_SUMMARY,
    variables: { projectId, filter: summaryFilter },
  });
  if (summaryData) {
    const nextSummary: TaskSummaryData = {
      ...summaryData.taskSummary,
      byStatus: summaryData.taskSummary.byStatus.map((bucket) => {
        if (bucket.status.id === fromStatusId) {
          return { ...bucket, count: Math.max(0, bucket.count - 1) };
        }
        if (bucket.status.id === toStatus.id) {
          return { ...bucket, count: bucket.count + 1 };
        }
        return bucket;
      }),
    };
    cache.writeQuery({
      query: GET_TASK_SUMMARY,
      variables: { projectId, filter: summaryFilter },
      data: { taskSummary: nextSummary },
    });
  }
}
