import type { OrganizationRole, WorkspaceRole } from '@datapilot/contracts';
import { call, client } from '@/lib/api';

/** The organization's knowledge, or one workspace's when `workspaceId` is given. */
export type Place = { organizationId: string; workspaceId?: string };

export function knowledgeApi({ organizationId, workspaceId }: Place) {
  const organization = client.api.organizations({ organizationId });
  // The two sets of routes are the same, so one type stands for both.
  return (
    workspaceId ? organization.workspaces({ workspaceId }).knowledge : organization.knowledge
  ) as ReturnType<typeof organization.workspaces>['knowledge'];
}

export const listItems = (place: Place) => call(knowledgeApi(place).get({ query: {} }));
export const itemApi = (place: Place, itemId: string) => knowledgeApi(place)({ itemId });
export const getItem = (place: Place, itemId: string) => call(itemApi(place, itemId).get());

export type Entry = Awaited<ReturnType<typeof listItems>>[number];
export type Item = Awaited<ReturnType<typeof getItem>>;
export type Version = Item['versions'][number];

export type Access = {
  write: boolean;
  approve: boolean;
  /** May write what applies to the whole organization. */
  organization: boolean;
};

/** What a person may do, as the API decides it. */
export function knowledgeAccess(
  organization: OrganizationRole,
  workspace: WorkspaceRole | undefined,
  inWorkspace: boolean,
): Access {
  const wide = organization !== 'member';
  if (!inWorkspace) return { write: wide, approve: wide, organization: wide };
  const approve = organization === 'owner' || workspace === 'admin';
  return { approve, write: approve || workspace === 'analyst', organization: wide };
}

/** The version that stands for the item: the one in use, else the newest. */
export const currentVersion = (item: Item) =>
  item.versions.find((version) => version.id === item.approvedVersionId) ?? item.versions[0];

/** What a save or a restore names, so that it is refused if the item changed meanwhile. */
export function readOf(item: Item) {
  const open = item.versions.find(
    (version) =>
      version.origin === 'person' && (version.status === 'draft' || version.status === 'pending'),
  );
  return {
    approvedVersionId: item.approvedVersionId,
    openVersion: open ? { id: open.id, updatedAt: String(open.updatedAt) } : null,
  };
}
