import { createFileRoute } from '@tanstack/react-router';
import { isOrganizationAdmin, useOrganization } from '@/components/shell/organization-context';
import { UsageScreen } from '@/features/usage/screen';

export const Route = createFileRoute('/o/$organizationId/usage/')({ component: Usage });

function Usage() {
  const { organization } = useOrganization();
  const admin = isOrganizationAdmin(organization.role);
  return <UsageScreen organizationId={organization.id} allowed={admin} canPrice={admin} />;
}
