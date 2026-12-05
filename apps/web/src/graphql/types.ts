export type Role = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

export type StatusCategory = 'BACKLOG' | 'UNSTARTED' | 'STARTED' | 'COMPLETED' | 'CANCELED';

export type Priority = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export type TaskPlacement = 'BEFORE' | 'AFTER';

export interface UserSummary {
  __typename?: 'User';
  id: string;
  email: string;
  displayName: string;
  timezone?: string;
}

export interface ProjectStatusItem {
  __typename?: 'ProjectStatus';
  id: string;
  name: string;
  category: StatusCategory;
  sortOrder: number;
}

export interface LabelItem {
  __typename?: 'Label';
  id: string;
  name: string;
  color: string;
}

export interface OrganizationSettings {
  __typename?: 'OrganizationSettings';
  timezone: string;
  weekStart: number;
  boardPageSize: number;
  membersCanInvite: boolean;
}

export interface OrganizationMember {
  __typename?: 'Membership';
  role: Role;
  user: UserSummary;
}

export interface ProjectItem {
  __typename?: 'Project';
  id: string;
  name: string;
  key: string;
  description: string | null;
  archivedAt: string | null;
  statuses: ProjectStatusItem[];
}

export interface OrganizationItem {
  __typename?: 'Organization';
  id: string;
  name: string;
  slug: string;
  viewerRole: Role;
  settings: OrganizationSettings;
  labels: LabelItem[];
  members: {
    __typename?: 'MembershipConnection';
    nodes: OrganizationMember[];
  };
  projects: {
    __typename?: 'ProjectConnection';
    nodes: ProjectItem[];
  };
}

export interface TaskCardItem {
  __typename?: 'Task';
  id: string;
  title: string;
  description: string | null;
  priority: Priority;
  dueDate: string | null;
  position: string;
  version: number;
  status: ProjectStatusItem;
  assignee: UserSummary | null;
  labels: LabelItem[];
}

export interface TaskEdge {
  __typename?: 'TaskEdge';
  cursor: string;
  node: TaskCardItem;
}

export interface PageInfo {
  __typename?: 'PageInfo';
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  startCursor: string | null;
  endCursor: string | null;
}

export interface TaskConnection {
  __typename?: 'TaskConnection';
  edges: TaskEdge[];
  pageInfo: PageInfo;
  totalCount: number | null;
}

export interface TaskSummaryData {
  __typename?: 'TaskSummary';
  total: number;
  overdue: number;
  byStatus: Array<{
    __typename?: 'StatusCount';
    status: ProjectStatusItem;
    count: number;
  }>;
  byPriority: Array<{
    __typename?: 'PriorityCount';
    priority: Priority;
    count: number;
  }>;
  byAssignee: Array<{
    __typename?: 'AssigneeCount';
    assignee: UserSummary | null;
    count: number;
  }>;
}

export interface TaskFilterInput {
  statusIds?: string[];
  assigneeIds?: string[];
  unassignedOnly?: boolean;
  priorities?: Priority[];
  dueBefore?: string;
  dueAfter?: string;
  overdue?: boolean;
  search?: string;
  labelIds?: string[];
}

export interface MoveTaskInput {
  statusId: string;
  placement?: TaskPlacement;
  siblingTaskId?: string;
  expectedVersion: number;
}
