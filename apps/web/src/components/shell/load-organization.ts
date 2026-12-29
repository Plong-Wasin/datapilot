import { ApiError, call, client, getSession } from '@/lib/api';
import {
  type CurrentWorkspace,
  isOrganizationAdmin,
  type OrganizationState,
} from './organization-context';

type Loaded = Omit<OrganizationState, 'reload'>;

/** Everything the frame around a screen needs. `null` when nobody is signed in. */
export async function loadOrganization(
  organizationId: string,
  workspaceId?: string,
): Promise<Loaded | null> {
  const session = await getSession();
  if (!session) return null;
  const organizations = await call(client.api.organizations.get());
  const found = organizations.find((each) => each.id === organizationId);
  if (!found) throw new ApiError(404, 'NOT_FOUND');
  const api = client.api.organizations({ organizationId });
  const [me, workspaces] = await Promise.all([call(api.me.get()), call(api.workspaces.get())]);
  const organization = { ...found, role: me.role };

  let workspace: CurrentWorkspace | undefined;
  if (workspaceId) {
    const chosen = workspaces.find((each) => each.id === workspaceId);
    if (!chosen) throw new ApiError(404, 'NOT_FOUND');
    const role = me.workspaces.find((each) => each.workspaceId === workspaceId)?.role;
    workspace = { ...chosen, role };
    if (isOrganizationAdmin(me.role) || role === 'admin') {
      const inside = api.workspaces({ workspaceId });
      const [members, candidates] = await Promise.all([
        call(inside.members.get()),
        call(inside.candidates.get()),
      ]);
      workspace.manage = { members, candidates };
    }
  }
  return {
    user: session.user,
    memberId: me.memberId,
    contacts: me.contacts,
    organization,
    organizations,
    workspaces,
    workspace,
  };
}
