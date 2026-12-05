import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Priority, TaskSummaryData } from '../graphql/types';

export interface SummaryPanelProps {
  summary: TaskSummaryData | null;
  loading: boolean;
  error: Error | null;
  onRetry: () => void;
}

const PRIORITY_META: Record<Priority, { label: string; color: string; order: number }> = {
  URGENT: { label: 'Urgent', color: '#B91C1C', order: 0 },
  HIGH: { label: 'High', color: '#C2410C', order: 1 },
  MEDIUM: { label: 'Medium', color: '#B45309', order: 2 },
  LOW: { label: 'Low', color: '#1D4ED8', order: 3 },
  NONE: { label: 'None', color: '#64748B', order: 4 },
};

const STATUS_COLORS: Record<string, string> = {
  BACKLOG: '#64748B',
  UNSTARTED: '#475569',
  STARTED: '#0284C7',
  COMPLETED: '#15803D',
  CANCELED: '#94A3B8',
};

export function SummaryPanel({ summary, loading, error, onRetry }: SummaryPanelProps) {
  const [chartView, setChartView] = useState<'priority' | 'status'>('priority');

  if (loading && !summary) {
    return (
      <section
        className="summary-panel summary-panel--loading"
        role="status"
        aria-label="Loading project summary"
      >
        <div className="kpi-grid">
          <div className="skeleton-tile" />
          <div className="skeleton-tile" />
          <div className="skeleton-tile" />
          <div className="skeleton-tile" />
        </div>
        <div className="skeleton-chart" />
      </section>
    );
  }

  if (error) {
    return (
      <section className="summary-panel summary-panel--error" role="alert">
        <p className="summary-error__text">Could not load summary statistics: {error.message}</p>
        <button type="button" className="btn btn--secondary" onClick={onRetry}>
          Retry summary
        </button>
      </section>
    );
  }

  if (!summary) {
    return null;
  }

  const completedCount = summary.byStatus
    .filter((entry) => entry.status.category === 'COMPLETED')
    .reduce((acc, entry) => acc + entry.count, 0);

  const urgentHighCount = summary.byPriority
    .filter((entry) => entry.priority === 'URGENT' || entry.priority === 'HIGH')
    .reduce((acc, entry) => acc + entry.count, 0);

  const priorityChartData = (Object.keys(PRIORITY_META) as Priority[])
    .sort((a, b) => PRIORITY_META[a].order - PRIORITY_META[b].order)
    .map((priority) => {
      const match = summary.byPriority.find((item) => item.priority === priority);
      return {
        key: priority,
        name: PRIORITY_META[priority].label,
        count: match?.count ?? 0,
        color: PRIORITY_META[priority].color,
      };
    });

  const statusChartData = [...summary.byStatus]
    .sort((a, b) => a.status.sortOrder - b.status.sortOrder)
    .map((entry) => ({
      key: entry.status.id,
      name: entry.status.name,
      count: entry.count,
      color: STATUS_COLORS[entry.status.category] ?? '#1D4ED8',
    }));

  const activeData = chartView === 'priority' ? priorityChartData : statusChartData;
  const chartLabel =
    chartView === 'priority' ? 'Task distribution by priority' : 'Task distribution by status';

  return (
    <section className="summary-panel" aria-label="Project task summary">
      <div className="kpi-grid">
        <div className="kpi-card">
          <span className="kpi-card__label">Total tasks</span>
          <strong className="kpi-card__value">{summary.total.toLocaleString()}</strong>
        </div>
        <div className="kpi-card kpi-card--danger">
          <span className="kpi-card__label">Overdue</span>
          <strong className="kpi-card__value">{summary.overdue.toLocaleString()}</strong>
        </div>
        <div className="kpi-card kpi-card--success">
          <span className="kpi-card__label">Completed</span>
          <strong className="kpi-card__value">{completedCount.toLocaleString()}</strong>
        </div>
        <div className="kpi-card kpi-card--warning">
          <span className="kpi-card__label">Urgent &amp; high</span>
          <strong className="kpi-card__value">{urgentHighCount.toLocaleString()}</strong>
        </div>
      </div>

      <div className="chart-card">
        <div className="chart-card__header">
          <h2 className="chart-card__title">Workload breakdown</h2>
          <div className="chart-tabs" role="tablist" aria-label="Chart breakdown view">
            <button
              type="button"
              role="tab"
              aria-selected={chartView === 'priority'}
              className={`tab-btn ${chartView === 'priority' ? 'tab-btn--active' : ''}`}
              onClick={() => setChartView('priority')}
            >
              By priority
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={chartView === 'status'}
              className={`tab-btn ${chartView === 'status' ? 'tab-btn--active' : ''}`}
              onClick={() => setChartView('status')}
            >
              By status
            </button>
          </div>
        </div>

        <div className="chart-card__canvas" role="img" aria-label={chartLabel}>
          <ResponsiveContainer
            width="100%"
            height={180}
            initialDimension={{ width: 480, height: 180 }}
          >
            <BarChart data={activeData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
              <XAxis
                dataKey="name"
                tick={{ fill: '#334155', fontSize: 12 }}
                axisLine={{ stroke: '#CBD5E1' }}
                tickLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: '#475569', fontSize: 12 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ fill: 'rgba(29, 78, 216, 0.06)' }}
                contentStyle={{
                  backgroundColor: '#FFFFFF',
                  border: '1px solid #CBD5E1',
                  borderRadius: '6px',
                  fontSize: '12px',
                }}
              />
              <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={44}>
                {activeData.map((entry) => (
                  <Cell key={entry.key} fill={entry.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>

        <table className="sr-only">
          <caption>{chartLabel}</caption>
          <thead>
            <tr>
              <th scope="col">{chartView === 'priority' ? 'Priority' : 'Status'}</th>
              <th scope="col">Tasks</th>
            </tr>
          </thead>
          <tbody>
            {activeData.map((entry) => (
              <tr key={entry.key}>
                <td>{entry.name}</td>
                <td>{entry.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
