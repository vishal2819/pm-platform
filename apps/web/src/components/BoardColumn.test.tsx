import { DndContext } from '@dnd-kit/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BoardColumn } from './BoardColumn';
import type { ProjectStatusItem, TaskEdge } from '../graphql/types';

const STATUSES: ProjectStatusItem[] = [
  { id: 's1', name: 'To do', category: 'UNSTARTED', sortOrder: 0 },
  { id: 's2', name: 'In progress', category: 'STARTED', sortOrder: 1 },
];

const EDGES: TaskEdge[] = [
  {
    cursor: 'cur-1',
    node: {
      id: 't1',
      title: 'Instrument the board query',
      description: 'Measure p95 latency',
      priority: 'URGENT',
      dueDate: '2020-01-01',
      position: '000001',
      version: 3,
      status: STATUSES[0]!,
      assignee: { id: 'u1', email: 'owner@acme.test', displayName: 'Owner Acme' },
      labels: [{ id: 'l1', name: 'infra', color: '#059669' }],
    },
  },
];

describe('BoardColumn', () => {
  it('renders skeleton cards while loading with no existing edges', () => {
    render(
      <DndContext>
        <BoardColumn
          status={STATUSES[0]!}
          allStatuses={STATUSES}
          edges={[]}
          totalCount={null}
          hasNextPage={false}
          loading={true}
          loadingMore={false}
          error={null}
          canWrite={true}
          hasActiveFilters={false}
          onLoadMore={() => {}}
          onRetry={() => {}}
          onMoveTask={() => {}}
        />
      </DndContext>,
    );

    expect(screen.getByLabelText(/to do column/i)).toHaveAttribute('aria-busy', 'true');
  });

  it('renders task cards, load more button, and keyboard status move control', async () => {
    const user = userEvent.setup();
    const onLoadMore = vi.fn();
    const onMoveTask = vi.fn();

    render(
      <DndContext>
        <BoardColumn
          status={STATUSES[0]!}
          allStatuses={STATUSES}
          edges={EDGES}
          totalCount={42}
          hasNextPage={true}
          loading={false}
          loadingMore={false}
          error={null}
          canWrite={true}
          hasActiveFilters={false}
          onLoadMore={onLoadMore}
          onRetry={() => {}}
          onMoveTask={onMoveTask}
        />
      </DndContext>,
    );

    expect(screen.getByText('Instrument the board query')).toBeInTheDocument();
    expect(screen.getByText('Overdue · 1 Jan 2020')).toBeInTheDocument();
    expect(screen.getByText('1 / 42')).toBeInTheDocument();

    await user.selectOptions(
      screen.getByLabelText(/move instrument the board query to status/i),
      's2',
    );
    expect(onMoveTask).toHaveBeenCalledWith(EDGES[0]!.node, 's2');

    await user.click(screen.getByRole('button', { name: /load more in to do/i }));
    expect(onLoadMore).toHaveBeenCalled();
  });

  it('disables move controls for viewers and shows empty state when column has 0 tasks', () => {
    const { rerender } = render(
      <DndContext>
        <BoardColumn
          status={STATUSES[0]!}
          allStatuses={STATUSES}
          edges={EDGES}
          totalCount={1}
          hasNextPage={false}
          loading={false}
          loadingMore={false}
          error={null}
          canWrite={false}
          hasActiveFilters={false}
          onLoadMore={() => {}}
          onRetry={() => {}}
          onMoveTask={() => {}}
        />
      </DndContext>,
    );

    expect(screen.getByLabelText(/move instrument the board query to status/i)).toBeDisabled();

    rerender(
      <DndContext>
        <BoardColumn
          status={STATUSES[0]!}
          allStatuses={STATUSES}
          edges={[]}
          totalCount={0}
          hasNextPage={false}
          loading={false}
          loadingMore={false}
          error={null}
          canWrite={false}
          hasActiveFilters={true}
          onLoadMore={() => {}}
          onRetry={() => {}}
          onMoveTask={() => {}}
        />
      </DndContext>,
    );

    expect(screen.getByText(/no matching tasks/i)).toBeInTheDocument();
  });
});
