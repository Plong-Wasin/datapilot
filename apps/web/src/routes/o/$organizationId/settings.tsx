import { createFileRoute } from '@tanstack/react-router';
import { useOrganization } from '@/components/shell/organization-context';
import { OrganizationSettings } from '@/features/organizations/settings';

export const Route = createFileRoute('/o/$organizationId/settings')({ component: Settings });

function Settings() {
  const { organization, memberId, contacts, reload } = useOrganization();
  return (
    <OrganizationSettings
      organization={organization}
      memberId={memberId}
      contacts={contacts}
      onRenamed={() => void reload()}
      onGone={() => window.location.assign('/')}
    />
  );
}
