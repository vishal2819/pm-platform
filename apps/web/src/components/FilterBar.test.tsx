import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FilterBar } from './FilterBar';
import { EMPTY_FILTER_STATE } from '../lib/board-cache';

const MEMBERS = [
  {
    role: 'OWNER' as const,
    user: { id: 'u1', email: 'owner@acme.test', displayName: 'Owner Acme' },
  },
  {
    role: 'MEMBER' as const,
    user: { id: 'u2', email: 'member@acme.test', displayName: 'Member Acme' },
  },
];

const LABELS = [
  { id: 'l1', name: 'bug', color: '#DC2626' },
  { id: 'l2', name: 'feature', color: '#2563EB' },
];

describe('FilterBar', () => {
  it('shows validation guidance when search has 1 character and applies 2+ chars', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    const { rerender } = render(
      <FilterBar
        filter={{ ...EMPTY_FILTER_STATE, search: 'a' }}
        members={MEMBERS}
        labels={LABELS}
        onChange={onChange}
        onClear={() => {}}
      />,
    );

    expect(screen.getByText(/enter at least 2 characters/i)).toBeInTheDocument();

    rerender(
      <FilterBar
        filter={EMPTY_FILTER_STATE}
        members={MEMBERS}
        labels={LABELS}
        onChange={onChange}
        onClear={() => {}}
      />,
    );

    await user.click(screen.getByRole('button', { name: /urgent/i }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ priorities: ['URGENT'] }));
  });

  it('clears assigneeIds when unassignedOnly is selected and triggers onClear', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onClear = vi.fn();

    render(
      <FilterBar
        filter={{ ...EMPTY_FILTER_STATE, assigneeIds: ['u1'], overdue: true }}
        members={MEMBERS}
        labels={LABELS}
        onChange={onChange}
        onClear={onClear}
      />,
    );

    await user.selectOptions(screen.getByLabelText(/assignee/i), '__unassigned__');
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ unassignedOnly: true, assigneeIds: [] }),
    );

    await user.click(screen.getByRole('button', { name: /clear filters/i }));
    expect(onClear).toHaveBeenCalled();
  });
});
