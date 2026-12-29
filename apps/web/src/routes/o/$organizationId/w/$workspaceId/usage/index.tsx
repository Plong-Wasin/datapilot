import { createFileRoute } from '@tanstack/react-router';
import { useWorkspace } from '@/components/shell/organization-context';
import { UsageScreen } from '@/features/usage/screen';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/usage/')({
  component: Usage,
});

function Usage() {
  const { organization, workspace } = useWorkspace();
  return (
    <UsageScreen
      organizationId={organization.id}
      workspaceId={workspace.id}
      allowed={workspace.manage !== undefined}
      canPrice={false}
    />
  );
}
