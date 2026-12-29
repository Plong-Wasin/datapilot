import { createFileRoute, Link } from '@tanstack/react-router';
import { isOrganizationAdmin, useOrganization } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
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
      askLink={(workspaceId, label) => (
        <Button asChild>
          <Link
            to="/o/$organizationId/w/$workspaceId/conversations"
            params={{ organizationId: organization.id, workspaceId }}
          >
            {label}
          </Link>
        </Button>
      )}
    />
  );
}
