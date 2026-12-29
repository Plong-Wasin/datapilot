import type { OrganizationRole, Permission, WorkspaceRole } from '@datapilot/contracts';

/** The person an action happens for, with their current roles in one organization. */
export type Actor = {
  userId: string;
  organizationId: string;
  memberId: string;
  organizationRole: OrganizationRole;
  workspaceRoles: ReadonlyMap<string, WorkspaceRole>;
};

/** What the action touches. Without `workspaceId` it is the organization itself. */
export type Resource = { organizationId: string; workspaceId?: string };

type Grant = { organization: OrganizationRole[]; workspace: WorkspaceRole[] };

// The permission table of the specification, one line per row.
const GRANTS: Record<Permission, Grant> = {
  'organization.manage': { organization: ['owner'], workspace: [] },
  'organization.members': { organization: ['owner', 'admin'], workspace: [] },
  'workspace.create': { organization: ['owner', 'admin'], workspace: [] },
  'workspace.manage': { organization: ['owner', 'admin'], workspace: ['admin'] },
  'datasource.manage': { organization: ['owner'], workspace: ['admin'] },
  'query.run': { organization: ['owner'], workspace: ['admin', 'analyst'] },
  'knowledge.view': { organization: ['owner'], workspace: ['admin', 'analyst', 'viewer'] },
  'knowledge.write': { organization: ['owner'], workspace: ['admin', 'analyst'] },
  'knowledge.approve': { organization: ['owner'], workspace: ['admin'] },
  'audit.view': { organization: ['owner', 'admin'], workspace: ['admin'] },
  'report.view': { organization: ['owner'], workspace: ['admin', 'analyst', 'viewer'] },
  'report.write': { organization: ['owner'], workspace: ['admin', 'analyst'] },
  'usage.view': { organization: ['owner', 'admin'], workspace: ['admin'] },
  'usage.price': { organization: ['owner', 'admin'], workspace: [] },
};

export function can(actor: Actor, permission: Permission, resource: Resource): boolean {
  if (resource.organizationId !== actor.organizationId) return false;
  const grant = GRANTS[permission];
  if (grant.organization.includes(actor.organizationRole)) return true;
  if (resource.workspaceId === undefined) {
    // Organization-scope knowledge: owners and admins write and approve it (K3), and everyone
    // with a role in any workspace reads it.
    if (permission === 'knowledge.view') {
      return actor.organizationRole === 'admin' || actor.workspaceRoles.size > 0;
    }
    const knowledge = permission === 'knowledge.write' || permission === 'knowledge.approve';
    return knowledge && actor.organizationRole === 'admin';
  }
  const role = actor.workspaceRoles.get(resource.workspaceId);
  return role !== undefined && grant.workspace.includes(role);
}

/** Whether the actor may know that this workspace of their organization exists. */
export const canSeeWorkspace = (actor: Actor, workspaceId: string) =>
  actor.organizationRole !== 'member' || actor.workspaceRoles.has(workspaceId);
