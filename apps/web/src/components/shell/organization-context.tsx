import type { OrganizationRole } from '@datapilot/contracts';
import { createContext, useContext } from 'react';
import type { Candidate, WorkspaceMember } from '@/features/members/workspace-members';

export type Organization = { id: string; name: string; role: OrganizationRole };
export type Workspace = { id: string; name: string };

/** The chosen workspace. `manage` is absent when the API refuses its member list. */
export type CurrentWorkspace = Workspace & {
  manage?: { members: WorkspaceMember[]; candidates: Candidate[] };
};

export type OrganizationState = {
  user: { name: string; email: string };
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

export const isOrganizationAdmin = (role: OrganizationRole) => role !== 'member';
