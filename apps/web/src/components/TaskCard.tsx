import { useDraggable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import type { ProjectStatusItem, TaskCardItem } from '../graphql/types';
import { isTaskOverdue } from '../lib/board-cache';

export interface TaskCardProps {
  task: TaskCardItem;
  allStatuses: ProjectStatusItem[];
  canWrite: boolean;
  onMoveTask: (task: TaskCardItem, targetStatusId: string) => void;
}

const PRIORITY_LABELS: Record<TaskCardItem['priority'], string> = {
  URGENT: 'Urgent',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
  NONE: 'None',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Formats the UTC date part of an ISO due date as `17 Dec 2026` (locale-independent). */
export function formatDueDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function TaskCard({ task, allStatuses, canWrite, onMoveTask }: TaskCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: task.id,
    disabled: !canWrite,
    data: { task },
  });

  const overdue = isTaskOverdue(task);
  const style = transform ? { transform: CSS.Translate.toString(transform) } : undefined;

  return (
    <article
      ref={setNodeRef}
      style={style}
      className={`task-card task-card--${task.priority.toLowerCase()} ${
        isDragging ? 'task-card--dragging' : ''
      }`}
      aria-label={task.title}
    >
      <div className="task-card__top">
        <span className={`priority-pill priority-pill--${task.priority.toLowerCase()}`}>
          {PRIORITY_LABELS[task.priority]}
        </span>
        {canWrite ? (
          <button
            type="button"
            className="drag-handle"
            aria-label={`Drag ${task.title}`}
            {...listeners}
            {...attributes}
          >
            ::
          </button>
        ) : null}
      </div>

      <h3 className="task-card__title">{task.title}</h3>

      {task.labels.length > 0 ? (
        <div className="task-card__labels">
          {task.labels.map((label) => (
            <span key={label.id} className="tag-pill">
              <span
                className="label-dot"
                style={{ backgroundColor: label.color }}
                aria-hidden="true"
              />
              {label.name}
            </span>
          ))}
        </div>
      ) : null}

      <div className="task-card__meta">
        <span className="task-card__assignee">
          {task.assignee ? task.assignee.displayName : 'Unassigned'}
        </span>
        {task.dueDate ? (
          <time
            dateTime={task.dueDate}
            className={`task-card__due ${overdue ? 'task-card__due--overdue' : ''}`}
          >
            {overdue ? `Overdue · ${formatDueDate(task.dueDate)}` : formatDueDate(task.dueDate)}
          </time>
        ) : null}
      </div>

      <div className="task-card__footer">
        <label className="sr-only" htmlFor={`move-task-${task.id}`}>
          Move {task.title} to status
        </label>
        <select
          id={`move-task-${task.id}`}
          className="select-input select-input--compact"
          value={task.status.id}
          disabled={!canWrite}
          title={canWrite ? 'Move task to another column' : 'Viewers cannot move tasks'}
          onChange={(event) => {
            const targetId = event.target.value;
            if (targetId && targetId !== task.status.id) {
              onMoveTask(task, targetId);
            }
          }}
        >
          {allStatuses.map((status) => (
            <option key={status.id} value={status.id}>
              {status.name}
            </option>
          ))}
        </select>
      </div>
    </article>
  );
}
