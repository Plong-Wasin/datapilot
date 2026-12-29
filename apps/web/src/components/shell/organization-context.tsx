import type { OrganizationRole, WorkspaceRole } from '@datapilot/contracts';
import { createContext, useContext } from 'react';
import type { Candidate, WorkspaceMember } from '@/features/members/workspace-members';

export type Organization = { id: string; name: string; role: OrganizationRole };
export type Workspace = { id: string; name: string; timeZone: string };
export type Contact = { name: string; email: string; role: OrganizationRole };

/** The chosen workspace. `manage` is absent for a role that cannot manage it. */
export type CurrentWorkspace = Workspace & {
  /** The person's own role in it, absent when they are not a member. */
  role?: WorkspaceRole;
  manage?: { members: WorkspaceMember[]; candidates: Candidate[] };
};

export type OrganizationState = {
  user: { name: string; email: string };
  memberId: string;
  /** The owners and admins: whom to ask. */
  contacts: Contact[];
  organization: Organization;
  organizations: Organization[];
  workspaces: Workspace[];
  workspace?: CurrentWorkspace;
  reload: () => Promise<void>;
};

export const OrganizationContext = createContext<OrganizationState | null>(null);

export function useOrganization() {
  const value = useContext(OrganizationContext);
  if (!value) throw new Error('useOrganization is used outside an organization route');
  return value;
}

/** For the screens under `/o/$organizationId/w/$workspaceId`. */
export function useWorkspace() {
  const state = useOrganization();
  if (!state.workspace) throw new Error('useWorkspace is used outside a workspace route');
  return { ...state, workspace: state.workspace };
}

/** The zone that screens of the chosen workspace show times in, UTC outside of one. */
export const useTimeZone = () => useContext(OrganizationContext)?.workspace?.timeZone ?? 'UTC';

export const isOrganizationAdmin = (role: OrganizationRole) => role !== 'member';
