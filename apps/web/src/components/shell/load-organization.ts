import { ApiError, call, client, getSession } from '@/lib/api';
import type { CurrentWorkspace, OrganizationState } from './organization-context';

type Loaded = Omit<OrganizationState, 'reload'>;

async function manageable(
  organizationId: string,
  workspaceId: string,
): Promise<CurrentWorkspace['manage']> {
  const api = client.api.organizations({ organizationId }).workspaces({ workspaceId });
  try {
    const [members, candidates] = await Promise.all([
      call(api.members.get()),
      call(api.candidates.get()),
    ]);
    return { members, candidates };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return undefined;
    throw error;
  }
}

/** Everything the frame around a screen needs. `null` when nobody is signed in. */
export async function loadOrganization(
  organizationId: string,
  workspaceId?: string,
): Promise<Loaded | null> {
  const session = await getSession();
  if (!session) return null;
  const organizations = await call(client.api.organizations.get());
  const organization = organizations.find((each) => each.id === organizationId);
  if (!organization) throw new ApiError(404, 'NOT_FOUND');
  const workspaces = await call(client.api.organizations({ organizationId }).workspaces.get());

  let workspace: CurrentWorkspace | undefined;
  if (workspaceId) {
    const found = workspaces.find((each) => each.id === workspaceId);
    if (!found) throw new ApiError(404, 'NOT_FOUND');
    workspace = { ...found, manage: await manageable(organizationId, workspaceId) };
  }
  return { user: session.user, organization, organizations, workspaces, workspace };
}
