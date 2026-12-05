import type { OrganizationItem, ProjectItem, UserSummary } from '../graphql/types';

export interface BoardHeaderProps {
  user: UserSummary | null;
  organizations: OrganizationItem[];
  selectedOrg: OrganizationItem | null;
  selectedProject: ProjectItem | null;
  onSelectOrg: (orgId: string) => void;
  onSelectProject: (projectId: string) => void;
  onOpenAuth: () => void;
}

export function BoardHeader({
  user,
  organizations,
  selectedOrg,
  selectedProject,
  onSelectOrg,
  onSelectProject,
  onOpenAuth,
}: BoardHeaderProps) {
  const projects = selectedOrg?.projects.nodes ?? [];

  return (
    <header className="board-header">
      <div className="board-header__brand">
        <h1 className="board-header__title">PM Platform</h1>
        {selectedOrg ? (
          <span className="role-badge" title="Current organization role">
            {selectedOrg.viewerRole.toLowerCase()}
          </span>
        ) : null}
      </div>

      <div className="board-header__controls">
        {organizations.length > 0 ? (
          <div className="header-select-group">
            <label htmlFor="org-switcher" className="sr-only">
              Organization
            </label>
            <select
              id="org-switcher"
              className="select-input"
              value={selectedOrg?.id ?? ''}
              onChange={(event) => onSelectOrg(event.target.value)}
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {projects.length > 0 ? (
          <div className="header-select-group">
            <label htmlFor="project-switcher" className="sr-only">
              Project
            </label>
            <select
              id="project-switcher"
              className="select-input"
              value={selectedProject?.id ?? ''}
              onChange={(event) => onSelectProject(event.target.value)}
            >
              {projects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.key} · {proj.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {user ? (
          <div className="user-pill">
            <span className="user-pill__name">{user.displayName}</span>
            <button type="button" className="btn btn--ghost" onClick={onOpenAuth}>
              Switch user
            </button>
          </div>
        ) : (
          <button type="button" className="btn btn--secondary" onClick={onOpenAuth}>
            Sign in
          </button>
        )}
      </div>
    </header>
  );
}
