export interface ErrorBannerProps {
  title?: string;
  message: string;
  code?: string | null;
  onRetry?: () => void;
  onSignIn?: () => void;
  retryLabel?: string;
}

export function BoardErrorState({
  title = 'Unable to load task board',
  message,
  code,
  onRetry,
  onSignIn,
  retryLabel = 'Retry',
}: ErrorBannerProps) {
  const isUnauth = code === 'UNAUTHENTICATED';
  const isForbidden = code === 'FORBIDDEN';

  return (
    <section className="state-card state-card--error" role="alert">
      <h2 className="state-card__title">
        {isUnauth ? 'Authentication required' : isForbidden ? 'Permission denied' : title}
      </h2>
      <p className="state-card__body">
        {isUnauth
          ? 'Your session is missing or expired (401). Sign in with a seeded account or dev token to continue.'
          : isForbidden
            ? 'Your organization role does not permit this operation (403).'
            : message}
      </p>
      <div className="state-card__actions">
        {isUnauth && onSignIn ? (
          <button type="button" className="btn btn--primary" onClick={onSignIn}>
            Sign in
          </button>
        ) : null}
        {onRetry ? (
          <button type="button" className="btn btn--secondary" onClick={onRetry}>
            {retryLabel}
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function BoardLoadingSkeleton() {
  return (
    <section className="board-skeleton" role="status" aria-label="Loading task board">
      <div className="skeleton-summary-strip">
        <div className="skeleton-tile" />
        <div className="skeleton-tile" />
        <div className="skeleton-tile" />
        <div className="skeleton-tile" />
      </div>
      <div className="skeleton-columns">
        {[0, 1, 2, 3].map((col) => (
          <div key={col} className="skeleton-column">
            <div className="skeleton-line skeleton-line--heading" />
            <div className="skeleton-card" />
            <div className="skeleton-card" />
            <div className="skeleton-card" />
          </div>
        ))}
      </div>
    </section>
  );
}

export interface BoardEmptyStateProps {
  hasActiveFilters: boolean;
  onClearFilters?: () => void;
}

export function BoardEmptyState({ hasActiveFilters, onClearFilters }: BoardEmptyStateProps) {
  return (
    <section className="state-card state-card--empty" aria-live="polite">
      <h2 className="state-card__title">
        {hasActiveFilters ? 'No tasks match your filters' : 'No tasks in this project'}
      </h2>
      <p className="state-card__body">
        {hasActiveFilters
          ? 'Adjust your search query, priority, assignee, or due-date filters to view tasks.'
          : 'Create the first task or switch to another project with seeded tasks.'}
      </p>
      {hasActiveFilters && onClearFilters ? (
        <div className="state-card__actions">
          <button type="button" className="btn btn--secondary" onClick={onClearFilters}>
            Clear filters
          </button>
        </div>
      ) : null}
    </section>
  );
}
