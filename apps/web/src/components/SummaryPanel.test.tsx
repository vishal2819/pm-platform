import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SummaryPanel } from './SummaryPanel';
import type { TaskSummaryData } from '../graphql/types';

const SAMPLE_SUMMARY: TaskSummaryData = {
  total: 2100,
  overdue: 48,
  byStatus: [
    {
      status: { id: 's1', name: 'Backlog', category: 'BACKLOG', sortOrder: 0 },
      count: 315,
    },
    {
      status: { id: 's2', name: 'In progress', category: 'STARTED', sortOrder: 1 },
      count: 525,
    },
    {
      status: { id: 's3', name: 'Done', category: 'COMPLETED', sortOrder: 2 },
      count: 1260,
    },
  ],
  byPriority: [
    { priority: 'URGENT', count: 210 },
    { priority: 'HIGH', count: 420 },
    { priority: 'MEDIUM', count: 630 },
    { priority: 'LOW', count: 420 },
    { priority: 'NONE', count: 420 },
  ],
  byAssignee: [],
};

describe('SummaryPanel', () => {
  it('renders loading skeletons while summary is loading', () => {
    render(<SummaryPanel summary={null} loading={true} error={null} onRetry={() => {}} />);

    expect(screen.getByRole('status', { name: /loading project summary/i })).toBeInTheDocument();
  });

  it('renders error banner with retry button on failure', async () => {
    const user = userEvent.setup();
    let retried = false;
    render(
      <SummaryPanel
        summary={null}
        loading={false}
        error={new Error('Summary query failed')}
        onRetry={() => {
          retried = true;
        }}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/summary query failed/i);
    await user.click(screen.getByRole('button', { name: /retry summary/i }));
    expect(retried).toBe(true);
  });

  it('renders total, overdue, completion metrics and accessible chart toggle', async () => {
    const user = userEvent.setup();
    render(
      <SummaryPanel summary={SAMPLE_SUMMARY} loading={false} error={null} onRetry={() => {}} />,
    );

    expect(screen.getByText('2,100')).toBeInTheDocument();
    expect(screen.getByText('48')).toBeInTheDocument();
    expect(screen.getByText('1,260')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /task distribution by priority/i })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /by status/i }));
    expect(screen.getByRole('img', { name: /task distribution by status/i })).toBeInTheDocument();
  });
});
