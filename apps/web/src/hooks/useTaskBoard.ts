import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { GET_ME_AND_ORGS, GET_TASK_SUMMARY, MOVE_TASK_MUTATION } from '../graphql/queries';
import type {
  OrganizationItem,
  ProjectItem,
  ProjectStatusItem,
  TaskCardItem,
} from '../graphql/types';
import { getGraphQLErrorCode } from '../lib/apollo';
import {
  applyMoveTaskToCache,
  buildSummaryFilter,
  countActiveFilters,
  EMPTY_FILTER_STATE,
  type BoardFilterState,
} from '../lib/board-cache';

export function useTaskBoard() {
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [filter, setFilter] = useState<BoardFilterState>(EMPTY_FILTER_STATE);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');

  const {
    data: workspaceData,
    loading: loadingWorkspace,
    error: workspaceError,
    refetch: refetchWorkspace,
  } = useQuery(GET_ME_AND_ORGS, {
    fetchPolicy: 'cache-and-network',
  });

  const organizations: OrganizationItem[] = useMemo(
    () => workspaceData?.organizations ?? [],
    [workspaceData],
  );

  const selectedOrg = useMemo(() => {
    if (organizations.length === 0) return null;
    return organizations.find((org) => org.id === selectedOrgId) ?? organizations[0] ?? null;
  }, [organizations, selectedOrgId]);

  const projects: ProjectItem[] = useMemo(() => selectedOrg?.projects.nodes ?? [], [selectedOrg]);

  const selectedProject = useMemo(() => {
    if (projects.length === 0) return null;
    return projects.find((proj) => proj.id === selectedProjectId) ?? projects[0] ?? null;
  }, [projects, selectedProjectId]);

  useEffect(() => {
    if (selectedOrg && selectedOrg.id !== selectedOrgId) {
      setSelectedOrgId(selectedOrg.id);
    }
  }, [selectedOrg, selectedOrgId]);

  useEffect(() => {
    if (selectedProject && selectedProject.id !== selectedProjectId) {
      setSelectedProjectId(selectedProject.id);
    }
  }, [selectedProject, selectedProjectId]);

  const sortedStatuses: ProjectStatusItem[] = useMemo(
    () => [...(selectedProject?.statuses ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
    [selectedProject],
  );

  const pageSize = selectedOrg?.settings.boardPageSize ?? 25;
  const summaryFilter = useMemo(() => buildSummaryFilter(filter), [filter]);

  const {
    data: summaryData,
    loading: loadingSummary,
    error: summaryError,
    refetch: refetchSummary,
  } = useQuery(GET_TASK_SUMMARY, {
    skip: !selectedProject,
    variables: {
      projectId: selectedProject?.id ?? '',
      filter: summaryFilter,
    },
  });

  const [moveTaskMutation] = useMutation(MOVE_TASK_MUTATION);

  const selectOrg = useCallback((orgId: string) => {
    setSelectedOrgId(orgId);
    setSelectedProjectId(null);
    setFilter(EMPTY_FILTER_STATE);
    setMutationError(null);
  }, []);

  const selectProject = useCallback((projectId: string) => {
    setSelectedProjectId(projectId);
    setFilter(EMPTY_FILTER_STATE);
    setMutationError(null);
  }, []);

  const clearFilters = useCallback(() => {
    setFilter(EMPTY_FILTER_STATE);
  }, []);

  const moveTask = useCallback(
    async (task: TaskCardItem, targetStatusId: string) => {
      if (!selectedProject) return;
      const targetStatus = sortedStatuses.find((status) => status.id === targetStatusId);
      if (!targetStatus) return;

      setMutationError(null);
      const fromStatusId = task.status.id;

      try {
        await moveTaskMutation({
          variables: {
            taskId: task.id,
            input: {
              statusId: targetStatusId,
              expectedVersion: task.version,
            },
          },
          optimisticResponse: {
            moveTask: {
              __typename: 'Task',
              id: task.id,
              position: task.position,
              version: task.version + 1,
              status: targetStatus,
            },
          },
          update(cache, { data }) {
            if (!data?.moveTask) return;
            const movedTask: TaskCardItem = {
              ...task,
              position: data.moveTask.position,
              version: data.moveTask.version,
              status: data.moveTask.status,
            };
            applyMoveTaskToCache(cache, {
              projectId: selectedProject.id,
              fromStatusId,
              toStatus: targetStatus,
              movedTask,
              filterState: filter,
              pageSize,
            });
          },
        });
        setLiveAnnouncement(`Moved "${task.title}" to ${targetStatus.name}.`);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Unable to move task. Changes were rolled back.';
        setMutationError(message);
        setLiveAnnouncement(`Failed to move "${task.title}": ${message}`);
      }
    },
    [filter, moveTaskMutation, pageSize, selectedProject, sortedStatuses],
  );

  const canWrite = selectedOrg !== null && selectedOrg.viewerRole !== 'VIEWER';

  return {
    user: workspaceData?.me ?? null,
    organizations,
    selectedOrg,
    selectedProject,
    sortedStatuses,
    pageSize,
    filter,
    hasActiveFilters: countActiveFilters(filter) > 0,
    canWrite,
    summary: summaryData?.taskSummary ?? null,
    loadingWorkspace,
    workspaceError: workspaceError ? new Error(workspaceError.message) : null,
    workspaceErrorCode: getGraphQLErrorCode(workspaceError),
    loadingSummary,
    summaryError: summaryError ? new Error(summaryError.message) : null,
    mutationError,
    liveAnnouncement,
    setFilter,
    clearFilters,
    selectOrg,
    selectProject,
    moveTask,
    dismissMutationError: () => setMutationError(null),
    refetchWorkspace: () => refetchWorkspace(),
    refetchSummary: () => refetchSummary(),
  };
}
