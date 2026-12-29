import { createFileRoute } from '@tanstack/react-router';
import { isOrganizationAdmin, useOrganization } from '@/components/shell/organization-context';
import { LoadFailure, Loading, NoPermission, Page, Section } from '@/components/ui/states';
import { InvitationList, InviteForm } from '@/features/invitations/invite';
import { OrganizationMemberList } from '@/features/members/organization-members';
import { useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useLoad } from '@/lib/use-load';

export const Route = createFileRoute('/o/$organizationId/members')({ component: Members });

function Members() {
  const { organization } = useOrganization();
  return isOrganizationAdmin(organization.role) ? <Manage /> : <NoPermission />;
}

function Manage() {
  const { t } = useI18n();
  const { organization, user, workspaces, reload } = useOrganization();
  const organizationId = organization.id;
  const api = client.api.organizations({ organizationId });
  const loaded = useLoad(organizationId, async () => {
    const [members, invitations] = await Promise.all([
      call(api.members.get()),
      call(api.invitations.get()),
    ]);
    return { members, invitations };
  });

  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!loaded.data) return <Loading />;
  // A change to your own role changes what the frame offers, so it is read again too.
  const changed = () => void Promise.all([loaded.reload(), reload()]);

  return (
    <Page title={t.members.title}>
      <OrganizationMemberList
        organizationId={organizationId}
        actorRole={organization.role}
        selfEmail={user.email}
        members={loaded.data.members}
        onChanged={changed}
      />
      <Section title={t.invitations.title}>
        <InviteForm
          organizationId={organizationId}
          actorRole={organization.role}
          workspaces={workspaces}
          onInvited={() => void loaded.reload()}
        />
      </Section>
      <Section title={t.invitations.pending}>
        <InvitationList
          organizationId={organizationId}
          invitations={loaded.data.invitations}
          workspaces={workspaces}
          onChanged={() => void loaded.reload()}
        />
      </Section>
    </Page>
  );
}
