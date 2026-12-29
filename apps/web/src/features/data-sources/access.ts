import type { OrganizationRole, WorkspaceRole } from '@datapilot/contracts';

/**
 * What a person may do with data sources here, as the API decides it: an organization owner and
 * a workspace admin manage them, an analyst only queries, and nobody else sees them.
 */
export function sourceAccess(organization: OrganizationRole, workspace?: WorkspaceRole) {
  const manage = organization === 'owner' || workspace === 'admin';
  return { manage, query: manage || workspace === 'analyst' };
}
