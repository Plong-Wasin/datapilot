import { createFileRoute } from '@tanstack/react-router';
import { isOrganizationAdmin, useWorkspace } from '@/components/shell/organization-context';
import { WorkspaceModels } from '@/features/models/screens';
import { sourceRouteLink } from '@/features/models/source-link';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/models/')({
  component: Models,
});

function Models() {
  const { organization, workspace } = useWorkspace();
  return (
    <WorkspaceModels
      organizationId={organization.id}
      workspace={workspace}
      manage={workspace.manage !== undefined}
      organizationAdmin={isOrganizationAdmin(organization.role)}
      sourceLink={sourceRouteLink(organization.id)}
    />
  );
}
