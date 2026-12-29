import { Link } from '@tanstack/react-router';
import { UserPlus } from 'lucide-react';
import { isOrganizationAdmin, useWorkspace } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';

/** To the workspace's invitation form, for those who may invite. */
export function InviteColleague() {
  const { t } = useI18n();
  const { organization, workspace } = useWorkspace();
  if (!isOrganizationAdmin(organization.role)) return null;
  return (
    <Button asChild variant="outline">
      <Link
        to="/o/$organizationId/w/$workspaceId/members"
        params={{ organizationId: organization.id, workspaceId: workspace.id }}
        hash="invite"
      >
        <UserPlus aria-hidden />
        {t.invitations.colleague}
      </Link>
    </Button>
  );
}
