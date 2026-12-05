import { useDroppable } from '@dnd-kit/core';
import type { ProjectStatusItem, TaskCardItem, TaskEdge } from '../graphql/types';
import { TaskCard } from './TaskCard';

export interface BoardColumnProps {
  status: ProjectStatusItem;
  allStatuses: ProjectStatusItem[];
  edges: TaskEdge[];
  totalCount: number | null;
  hasNextPage: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: Error | null;
  canWrite: boolean;
  hasActiveFilters: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onMoveTask: (task: TaskCardItem, targetStatusId: string) => void;
}

export function BoardColumn({
  status,
  allStatuses,
  edges,
  totalCount,
  hasNextPage,
  loading,
  loadingMore,
  error,
  canWrite,
  hasActiveFilters,
  onLoadMore,
  onRetry,
  onMoveTask,
}: BoardColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: status.id,
    data: { status },
  });

  const countLabel = totalCount !== null ? `${edges.length} / ${totalCount}` : `${edges.length}`;

  return (
    <section
      ref={setNodeRef}
      className={`board-column ${isOver ? 'board-column--over' : ''}`}
      aria-label={`${status.name} column`}
      aria-busy={loading}
    >
      <header className="board-column__header">
        <div className="board-column__title-group">
          <span
            className={`status-indicator status-indicator--${status.category.toLowerCase()}`}
            aria-hidden="true"
          />
          <h2 className="board-column__title">{status.name}</h2>
        </div>
        <span className="board-column__count">{countLabel}</span>
      </header>

      <div className="board-column__body">
        {loading && edges.length === 0 ? (
          <div
            className="column-skeletons"
            role="status"
            aria-label={`Loading ${status.name} tasks`}
          >
            <div className="skeleton-card" />
            <div className="skeleton-card" />
            <div className="skeleton-card" />
          </div>
        ) : error ? (
          <div className="column-error" role="alert">
            <p>{error.message}</p>
            <button type="button" className="btn btn--secondary" onClick={onRetry}>
              Retry
            </button>
          </div>
        ) : edges.length === 0 ? (
          <p className="column-empty">
            {hasActiveFilters ? 'No matching tasks' : 'No tasks in this status'}
          </p>
        ) : (
          edges.map((edge) => (
            <TaskCard
              key={edge.node.id}
              task={edge.node}
              allStatuses={allStatuses}
              canWrite={canWrite}
              onMoveTask={onMoveTask}
            />
          ))
        )}
      </div>

      {hasNextPage ? (
        <footer className="board-column__footer">
          <button
            type="button"
            className="btn btn--secondary btn--full"
            disabled={loadingMore}
            aria-label={`Load more in ${status.name}`}
            onClick={onLoadMore}
          >
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </footer>
      ) : null}
    </section>
  );
}
