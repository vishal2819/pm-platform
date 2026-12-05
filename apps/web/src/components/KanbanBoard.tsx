import { useCallback, useMemo, useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { useQuery } from '@apollo/client/react';
import { GET_BOARD_COLUMN_TASKS } from '../graphql/queries';
import type { ProjectStatusItem, TaskCardItem } from '../graphql/types';
import { buildColumnFilter, type BoardFilterState } from '../lib/board-cache';
import { BoardColumn } from './BoardColumn';

interface ConnectedBoardColumnProps {
  projectId: string;
  status: ProjectStatusItem;
  allStatuses: ProjectStatusItem[];
  filter: BoardFilterState;
  pageSize: number;
  canWrite: boolean;
  hasActiveFilters: boolean;
  onMoveTask: (task: TaskCardItem, targetStatusId: string) => void;
}

function ConnectedBoardColumn({
  projectId,
  status,
  allStatuses,
  filter,
  pageSize,
  canWrite,
  hasActiveFilters,
  onMoveTask,
}: ConnectedBoardColumnProps) {
  const [loadingMore, setLoadingMore] = useState(false);
  const columnFilter = useMemo(() => buildColumnFilter(filter, status.id), [filter, status.id]);

  const { data, loading, error, fetchMore, refetch } = useQuery(GET_BOARD_COLUMN_TASKS, {
    variables: {
      projectId,
      filter: columnFilter,
      first: pageSize,
    },
  });

  const edges = data?.tasks.edges ?? [];
  const pageInfo = data?.tasks.pageInfo;
  const totalCount = data?.tasks.totalCount ?? null;

  const handleLoadMore = useCallback(() => {
    if (!pageInfo?.hasNextPage || !pageInfo.endCursor || loadingMore) return;
    setLoadingMore(true);
    void fetchMore({
      variables: {
        projectId,
        filter: columnFilter,
        first: pageSize,
        after: pageInfo.endCursor,
      },
    }).finally(() => {
      setLoadingMore(false);
    });
  }, [columnFilter, fetchMore, loadingMore, pageInfo, pageSize, projectId]);

  return (
    <BoardColumn
      status={status}
      allStatuses={allStatuses}
      edges={edges}
      totalCount={totalCount}
      hasNextPage={Boolean(pageInfo?.hasNextPage)}
      loading={loading}
      loadingMore={loadingMore}
      error={error ? new Error(error.message) : null}
      canWrite={canWrite}
      hasActiveFilters={hasActiveFilters}
      onLoadMore={handleLoadMore}
      onRetry={() => void refetch()}
      onMoveTask={onMoveTask}
    />
  );
}

export interface KanbanBoardProps {
  projectId: string;
  statuses: ProjectStatusItem[];
  filter: BoardFilterState;
  pageSize: number;
  canWrite: boolean;
  hasActiveFilters: boolean;
  onMoveTask: (task: TaskCardItem, targetStatusId: string) => void;
}

export function KanbanBoard({
  projectId,
  statuses,
  filter,
  pageSize,
  canWrite,
  hasActiveFilters,
  onMoveTask,
}: KanbanBoardProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over) return;
      const draggedTask = active.data.current?.['task'] as TaskCardItem | undefined;
      const targetStatusId = String(over.id);
      if (draggedTask && targetStatusId && draggedTask.status.id !== targetStatusId) {
        onMoveTask(draggedTask, targetStatusId);
      }
    },
    [onMoveTask],
  );

  return (
    <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
      <section className="kanban-board" aria-label="Kanban task board">
        {statuses.map((status) => (
          <ConnectedBoardColumn
            key={status.id}
            projectId={projectId}
            status={status}
            allStatuses={statuses}
            filter={filter}
            pageSize={pageSize}
            canWrite={canWrite}
            hasActiveFilters={hasActiveFilters}
            onMoveTask={onMoveTask}
          />
        ))}
      </section>
    </DndContext>
  );
}
