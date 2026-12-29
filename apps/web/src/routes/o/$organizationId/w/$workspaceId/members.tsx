import { createFileRoute, useLocation } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { isOrganizationAdmin, useWorkspace } from '@/components/shell/organization-context';
import { Empty, NoPermission, Page, Section } from '@/components/ui/states';
import { InviteForm } from '@/features/invitations/invite';
import { AddWorkspaceMemberForm, WorkspaceMemberList } from '@/features/members/workspace-members';
import { useI18n } from '@/i18n';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/members')({
  component: Members,
});

function Members() {
  const { t } = useI18n();
  const { organization, workspace, user, reload } = useWorkspace();
  const hash = useLocation({ select: (location) => location.hash });
  const invite = useRef<HTMLDivElement>(null);
  // Arriving by "Invite a colleague": the form is below the members.
  useEffect(() => {
    if (hash !== 'invite') return;
    invite.current?.querySelector('input')?.focus({ preventScroll: true });
    invite.current?.scrollIntoView();
  }, [hash]);
  if (!workspace.manage) return <NoPermission />;
  const { members, candidates } = workspace.manage;
  const inside = new Set(members.map((member) => member.memberId));
  const outside = candidates.filter((person) => !inside.has(person.memberId));
  const ids = { organizationId: organization.id, workspaceId: workspace.id };

  return (
    <Page title={t.members.workspaceTitle} help={workspace.name}>
      <WorkspaceMemberList
        {...ids}
        selfEmail={user.email}
        members={members}
        onChanged={() => void reload()}
      />
      <Section title={t.members.add}>
        {outside.length === 0 ? (
          <Empty>
            {isOrganizationAdmin(organization.role)
              ? t.members.everyoneAddedInvite
              : t.members.everyoneAdded}
          </Empty>
        ) : (
          <AddWorkspaceMemberForm {...ids} candidates={outside} onAdded={() => void reload()} />
        )}
      </Section>
      {/* Only an organization owner or admin can invite. */}
      {isOrganizationAdmin(organization.role) ? (
        <div id="invite" ref={invite} className="scroll-mt-20">
          <Section title={t.invitations.colleague}>
            <InviteForm
              organizationId={organization.id}
              actorRole={organization.role}
              workspaces={[{ id: workspace.id, name: workspace.name }]}
              onInvited={() => {}}
            />
          </Section>
        </div>
      ) : null}
    </Page>
  );
}
