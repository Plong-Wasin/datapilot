import { createFileRoute } from '@tanstack/react-router';
import { isOrganizationAdmin, useOrganization } from '@/components/shell/organization-context';
import { NoPermission } from '@/components/ui/states';
import { OrganizationSettings } from '@/features/organizations/settings';

export const Route = createFileRoute('/o/$organizationId/settings')({ component: Settings });

function Settings() {
  const { organization, user, reload } = useOrganization();
  if (!isOrganizationAdmin(organization.role)) return <NoPermission />;
  return (
    <OrganizationSettings
      organization={organization}
      selfEmail={user.email}
      onRenamed={() => void reload()}
      onGone={() => window.location.assign('/')}
    />
  );
}
