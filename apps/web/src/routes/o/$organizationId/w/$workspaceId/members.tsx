import { createFileRoute } from '@tanstack/react-router';
import { useWorkspace } from '@/components/shell/organization-context';
import { Empty, NoPermission, Page, Section } from '@/components/ui/states';
import { AddWorkspaceMemberForm, WorkspaceMemberList } from '@/features/members/workspace-members';
import { useI18n } from '@/i18n';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/members')({
  component: Members,
});

function Members() {
  const { t } = useI18n();
  const { organization, workspace, user, reload } = useWorkspace();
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
          <Empty>{t.members.everyoneAdded}</Empty>
        ) : (
          <AddWorkspaceMemberForm {...ids} candidates={outside} onAdded={() => void reload()} />
        )}
      </Section>
    </Page>
  );
}
