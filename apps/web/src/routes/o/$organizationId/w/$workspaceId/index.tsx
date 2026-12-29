import { createFileRoute, Link } from '@tanstack/react-router';
import { isOrganizationAdmin, useWorkspace } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { Page } from '@/components/ui/states';
import { JoinWorkspaceForm } from '@/features/workspaces/forms';
import { useI18n } from '@/i18n';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/')({
  component: Overview,
});

function Overview() {
  const { t } = useI18n();
  const { organization, workspace, user, reload } = useWorkspace();
  const manage = workspace.manage;
  const self = manage?.candidates.find((person) => person.email === user.email);
  const joined = manage?.members.some((member) => member.email === user.email);

  return (
    <Page title={workspace.name}>
      {isOrganizationAdmin(organization.role) && self && !joined ? (
        <JoinWorkspaceForm
          organizationId={organization.id}
          workspaceId={workspace.id}
          memberId={self.memberId}
          onJoined={() => void reload()}
        />
      ) : null}
      {manage ? (
        <div className="grid justify-items-start gap-3">
          <p className="text-muted-foreground">{t.workspaces.overviewManage}</p>
          <Button asChild variant="outline">
            <Link
              to="/o/$organizationId/w/$workspaceId/members"
              params={{ organizationId: organization.id, workspaceId: workspace.id }}
            >
              {t.workspaces.goToMembers}
            </Link>
          </Button>
        </div>
      ) : (
        <p className="text-muted-foreground">{t.workspaces.overviewMember}</p>
      )}
    </Page>
  );
}
