import { createFileRoute, Link } from '@tanstack/react-router';
import { useWorkspace } from '@/components/shell/organization-context';
import { Button } from '@/components/ui/button';
import { Page } from '@/components/ui/states';
import { cannotReadData } from '@/features/data-sources/access';
import { WorkspaceSources } from '@/features/data-sources/screens';
import { InviteColleague } from '@/features/invitations/invite-colleague';
import { JoinWorkspaceForm } from '@/features/workspaces/forms';
import { fill, useI18n } from '@/i18n';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/')({
  component: Overview,
});

function Overview() {
  const { t } = useI18n();
  const { organization, workspace, memberId, reload } = useWorkspace();
  const { role, manage } = workspace;

  return (
    <Page title={workspace.name}>
      {role ? (
        <div className="text-muted-foreground">
          <p>{fill(t.workspaces.yourRole, { role: t.roles[role] })}</p>
          <p>{t.roleHelp.workspace[role]}</p>
        </div>
      ) : null}
      {cannotReadData(organization.role, role) ? (
        <JoinWorkspaceForm
          organizationId={organization.id}
          workspaceId={workspace.id}
          memberId={memberId}
          onJoined={() => void reload()}
        />
      ) : null}
      {/* Someone who only manages members has no role that reads data. */}
      {role || organization.role === 'owner' ? <WorkspaceSources /> : null}
      {manage ? (
        <div className="grid justify-items-start gap-3">
          <p className="text-muted-foreground">{t.workspaces.overviewManage}</p>
          <InviteColleague />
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
