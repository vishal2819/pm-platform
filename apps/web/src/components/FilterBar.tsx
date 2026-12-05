import type { LabelItem, OrganizationMember, Priority } from '../graphql/types';
import { countActiveFilters, type BoardFilterState } from '../lib/board-cache';

export interface FilterBarProps {
  filter: BoardFilterState;
  members: OrganizationMember[];
  labels: LabelItem[];
  onChange: (next: BoardFilterState) => void;
  onClear: () => void;
}

const PRIORITIES: Array<{ value: Priority; label: string }> = [
  { value: 'URGENT', label: 'Urgent' },
  { value: 'HIGH', label: 'High' },
  { value: 'MEDIUM', label: 'Medium' },
  { value: 'LOW', label: 'Low' },
  { value: 'NONE', label: 'None' },
];

export function FilterBar({ filter, members, labels, onChange, onClear }: FilterBarProps) {
  const activeCount = countActiveFilters(filter);
  const trimmedSearch = filter.search.trim();
  const searchTooShort = trimmedSearch.length === 1;

  const togglePriority = (priority: Priority) => {
    const exists = filter.priorities.includes(priority);
    const priorities = exists
      ? filter.priorities.filter((item) => item !== priority)
      : [...filter.priorities, priority];
    onChange({ ...filter, priorities });
  };

  const toggleLabel = (labelId: string) => {
    const exists = filter.labelIds.includes(labelId);
    const labelIds = exists
      ? filter.labelIds.filter((item) => item !== labelId)
      : [...filter.labelIds, labelId];
    onChange({ ...filter, labelIds });
  };

  const assigneeValue = filter.unassignedOnly ? '__unassigned__' : (filter.assigneeIds[0] ?? '');

  return (
    <section className="filter-bar" aria-label="Task filters">
      <div className="filter-bar__row">
        <div className="filter-field filter-field--search">
          <label htmlFor="board-search" className="filter-label">
            Search title
          </label>
          <input
            id="board-search"
            type="search"
            className="text-input"
            placeholder="Search tasks (min 2 chars)..."
            value={filter.search}
            maxLength={100}
            aria-invalid={searchTooShort}
            onChange={(event) => onChange({ ...filter, search: event.target.value })}
          />
          {searchTooShort ? (
            <span className="filter-hint" role="status">
              Enter at least 2 characters to search
            </span>
          ) : null}
        </div>

        <div className="filter-field">
          <label htmlFor="board-assignee" className="filter-label">
            Assignee
          </label>
          <select
            id="board-assignee"
            className="select-input"
            value={assigneeValue}
            onChange={(event) => {
              const value = event.target.value;
              if (value === '__unassigned__') {
                onChange({ ...filter, unassignedOnly: true, assigneeIds: [] });
              } else if (value === '') {
                onChange({ ...filter, unassignedOnly: false, assigneeIds: [] });
              } else {
                onChange({ ...filter, unassignedOnly: false, assigneeIds: [value] });
              }
            }}
          >
            <option value="">All assignees</option>
            <option value="__unassigned__">Unassigned only</option>
            {members.map((member) => (
              <option key={member.user.id} value={member.user.id}>
                {member.user.displayName}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-field">
          <label htmlFor="board-due-after" className="filter-label">
            Due from
          </label>
          <input
            id="board-due-after"
            type="date"
            className="text-input"
            value={filter.dueAfter}
            onChange={(event) => onChange({ ...filter, dueAfter: event.target.value })}
          />
        </div>

        <div className="filter-field">
          <label htmlFor="board-due-before" className="filter-label">
            Due until
          </label>
          <input
            id="board-due-before"
            type="date"
            className="text-input"
            value={filter.dueBefore}
            onChange={(event) => onChange({ ...filter, dueBefore: event.target.value })}
          />
        </div>

        <div className="filter-field filter-field--toggle">
          <label className="checkbox-pill">
            <input
              type="checkbox"
              checked={filter.overdue}
              onChange={(event) => onChange({ ...filter, overdue: event.target.checked })}
            />
            <span>Overdue only</span>
          </label>
        </div>

        {activeCount > 0 ? (
          <button type="button" className="btn btn--ghost" onClick={onClear}>
            Clear filters ({activeCount})
          </button>
        ) : null}
      </div>

      <div className="filter-bar__chips">
        <div className="chip-group" role="group" aria-label="Filter by priority">
          <span className="chip-group__label">Priority:</span>
          {PRIORITIES.map((item) => {
            const active = filter.priorities.includes(item.value);
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={active}
                className={`chip-btn ${active ? 'chip-btn--active' : ''}`}
                onClick={() => togglePriority(item.value)}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {labels.length > 0 ? (
          <div className="chip-group" role="group" aria-label="Filter by label">
            <span className="chip-group__label">Labels:</span>
            {labels.map((label) => {
              const active = filter.labelIds.includes(label.id);
              return (
                <button
                  key={label.id}
                  type="button"
                  aria-pressed={active}
                  className={`chip-btn ${active ? 'chip-btn--active' : ''}`}
                  onClick={() => toggleLabel(label.id)}
                >
                  <span
                    className="label-dot"
                    style={{ backgroundColor: label.color }}
                    aria-hidden="true"
                  />
                  {label.name}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}
