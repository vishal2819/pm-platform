import { gql, type TypedDocumentNode } from '@apollo/client';
import type {
  MoveTaskInput,
  OrganizationItem,
  Priority,
  ProjectStatusItem,
  TaskCardItem,
  TaskConnection,
  TaskFilterInput,
  TaskSummaryData,
  UserSummary,
} from './types';

export interface MeAndOrgsData {
  me: UserSummary;
  organizations: OrganizationItem[];
}

export const GET_ME_AND_ORGS: TypedDocumentNode<MeAndOrgsData, Record<string, never>> = gql`
  query GetMeAndOrganizations {
    me {
      id
      email
      displayName
      timezone
    }
    organizations {
      id
      name
      slug
      viewerRole
      settings {
        timezone
        weekStart
        boardPageSize
        membersCanInvite
      }
      labels {
        id
        name
        color
      }
      members(first: 100) {
        nodes {
          role
          user {
            id
            email
            displayName
          }
        }
      }
      projects(first: 50) {
        nodes {
          id
          name
          key
          description
          archivedAt
          statuses {
            id
            name
            category
            sortOrder
          }
        }
      }
    }
  }
`;

export interface BoardColumnTasksData {
  tasks: TaskConnection;
}

export interface BoardColumnTasksVars {
  projectId: string;
  filter: TaskFilterInput;
  first: number;
  after?: string;
}

export const GET_BOARD_COLUMN_TASKS: TypedDocumentNode<BoardColumnTasksData, BoardColumnTasksVars> =
  gql`
    query GetBoardColumnTasks(
      $projectId: ID
      $filter: TaskFilter
      $first: Int = 25
      $after: String
    ) {
      tasks(projectId: $projectId, filter: $filter, first: $first, after: $after) {
        edges {
          cursor
          node {
            id
            title
            description
            priority
            dueDate
            position
            version
            status {
              id
              name
              category
              sortOrder
            }
            assignee {
              id
              email
              displayName
            }
            labels {
              id
              name
              color
            }
          }
        }
        pageInfo {
          hasNextPage
          hasPreviousPage
          startCursor
          endCursor
        }
        totalCount
      }
    }
  `;

export interface TaskSummaryQueryData {
  taskSummary: TaskSummaryData;
}

export interface TaskSummaryQueryVars {
  projectId: string;
  filter?: TaskFilterInput;
}

export const GET_TASK_SUMMARY: TypedDocumentNode<TaskSummaryQueryData, TaskSummaryQueryVars> = gql`
  query GetTaskSummary($projectId: ID!, $filter: TaskFilter) {
    taskSummary(projectId: $projectId, filter: $filter) {
      total
      overdue
      byStatus {
        status {
          id
          name
          category
          sortOrder
        }
        count
      }
      byPriority {
        priority
        count
      }
      byAssignee {
        assignee {
          id
          email
          displayName
        }
        count
      }
    }
  }
`;

export interface MoveTaskMutationData {
  moveTask: {
    __typename?: 'Task';
    id: string;
    position: string;
    version: number;
    status: ProjectStatusItem;
  };
}

export interface MoveTaskMutationVars {
  taskId: string;
  input: MoveTaskInput;
}

export const MOVE_TASK_MUTATION: TypedDocumentNode<MoveTaskMutationData, MoveTaskMutationVars> =
  gql`
    mutation MoveTask($taskId: ID!, $input: MoveTaskInput!) {
      moveTask(taskId: $taskId, input: $input) {
        id
        position
        version
        status {
          id
          name
          category
          sortOrder
        }
      }
    }
  `;

export interface CreateTaskMutationData {
  createTask: TaskCardItem;
}

export interface CreateTaskMutationVars {
  input: {
    projectId: string;
    statusId: string;
    title: string;
    description?: string;
    priority?: Priority;
    assigneeId?: string;
    dueDate?: string;
  };
}

export const CREATE_TASK_MUTATION: TypedDocumentNode<
  CreateTaskMutationData,
  CreateTaskMutationVars
> = gql`
  mutation CreateTask($input: CreateTaskInput!) {
    createTask(input: $input) {
      id
      title
      description
      priority
      dueDate
      position
      version
      status {
        id
        name
        category
        sortOrder
      }
      assignee {
        id
        email
        displayName
      }
      labels {
        id
        name
        color
      }
    }
  }
`;
