import { useCallback, useMemo, useState } from 'react';
import { ApolloProvider } from '@apollo/client/react';
import { AuthGate } from './components/AuthGate';
import { BoardHeader } from './components/BoardHeader';
import { BoardEmptyState, BoardErrorState, BoardLoadingSkeleton } from './components/BoardStates';
import { FilterBar } from './components/FilterBar';
import { KanbanBoard } from './components/KanbanBoard';
import { SummaryPanel } from './components/SummaryPanel';
import { useTaskBoard } from './hooks/useTaskBoard';
import { createAppApolloClient } from './lib/apollo';

export interface TaskBoardWorkspaceProps {
  onOpenAuth: () => void;
}

export function TaskBoardWorkspace({ onOpenAuth }: TaskBoardWorkspaceProps) {
  const {
    user,
    organizations,
    selectedOrg,
    selectedProject,
    sortedStatuses,
    pageSize,
    filter,
    hasActiveFilters,
    canWrite,
    summary,
    loadingWorkspace,
    workspaceError,
    workspaceErrorCode,
    loadingSummary,
    summaryError,
    mutationError,
    liveAnnouncement,
    setFilter,
    clearFilters,
    selectOrg,
    selectProject,
    moveTask,
    dismissMutationError,
    refetchWorkspace,
    refetchSummary,
  } = useTaskBoard();

  const renderMainContent = () => {
    if (loadingWorkspace && organizations.length === 0) {
      return <BoardLoadingSkeleton />;
    }

    if (workspaceError && organizations.length === 0) {
      return (
        <BoardErrorState
          message={workspaceError.message}
          code={workspaceErrorCode}
          onSignIn={onOpenAuth}
          onRetry={() => void refetchWorkspace()}
        />
      );
    }

    if (!selectedOrg || !selectedProject) {
      return <BoardEmptyState hasActiveFilters={false} />;
    }

    const totalProjectTasks = summary?.total ?? null;
    const isProjectEmpty = !loadingSummary && totalProjectTasks === 0 && !hasActiveFilters;

    return (
      <>
        <SummaryPanel
          summary={summary}
          loading={loadingSummary}
          error={summaryError}
          onRetry={() => void refetchSummary()}
        />

        <FilterBar
          filter={filter}
          members={selectedOrg.members.nodes}
          labels={selectedOrg.labels}
          onChange={setFilter}
          onClear={clearFilters}
        />

        {mutationError ? (
          <div className="banner banner--error" role="alert">
            <span>{mutationError}</span>
            <button type="button" className="btn btn--ghost" onClick={dismissMutationError}>
              Dismiss
            </button>
          </div>
        ) : null}

        {isProjectEmpty ? (
          <BoardEmptyState hasActiveFilters={false} />
        ) : (
          <KanbanBoard
            projectId={selectedProject.id}
            statuses={sortedStatuses}
            filter={filter}
            pageSize={pageSize}
            canWrite={canWrite}
            hasActiveFilters={hasActiveFilters}
            onMoveTask={(task, targetStatusId) => void moveTask(task, targetStatusId)}
          />
        )}
      </>
    );
  };

  return (
    <div className="app-layout">
      <BoardHeader
        user={user}
        organizations={organizations}
        selectedOrg={selectedOrg}
        selectedProject={selectedProject}
        onSelectOrg={selectOrg}
        onSelectProject={selectProject}
        onOpenAuth={onOpenAuth}
      />

      <main className="board-main" id="main-content">
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>
        {renderMainContent()}
      </main>
    </div>
  );
}

export function App() {
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authReason, setAuthReason] = useState<string | null>(null);

  const client = useMemo(
    () =>
      createAppApolloClient({
        onUnauthenticated: () => {
          setAuthReason('Your session is missing or expired (401). Sign in to continue.');
          setAuthModalOpen(true);
        },
        onForbidden: (message) => {
          setAuthReason(`Permission denied (403): ${message}`);
        },
      }),
    [],
  );

  const handleAuthenticated = useCallback(() => {
    setAuthModalOpen(false);
    setAuthReason(null);
    void client.resetStore();
  }, [client]);

  return (
    <ApolloProvider client={client}>
      {authModalOpen ? (
        <div className="app-layout">
          <BoardHeader
            user={null}
            organizations={[]}
            selectedOrg={null}
            selectedProject={null}
            onSelectOrg={() => {}}
            onSelectProject={() => {}}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
          <main className="board-main">
            <AuthGate
              reason={authReason}
              onAuthenticated={handleAuthenticated}
              onCancel={() => setAuthModalOpen(false)}
            />
          </main>
        </div>
      ) : (
        <TaskBoardWorkspace
          onOpenAuth={() => {
            setAuthReason(null);
            setAuthModalOpen(true);
          }}
        />
      )}
    </ApolloProvider>
  );
}
