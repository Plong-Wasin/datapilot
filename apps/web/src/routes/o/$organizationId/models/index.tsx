import { createFileRoute } from '@tanstack/react-router';
import { isOrganizationAdmin, useOrganization } from '@/components/shell/organization-context';
import { OrganizationModels } from '@/features/models/screens';
import { sourceRouteLink } from '@/features/models/source-link';

export const Route = createFileRoute('/o/$organizationId/models/')({ component: Models });

function Models() {
  const { organization, workspaces } = useOrganization();
  return (
    <OrganizationModels
      organizationId={organization.id}
      admin={isOrganizationAdmin(organization.role)}
      workspaces={workspaces}
      sourceLink={sourceRouteLink(organization.id)}
    />
  );
}
