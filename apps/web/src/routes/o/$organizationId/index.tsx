import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { isOrganizationAdmin, useOrganization } from '@/components/shell/organization-context';
import { Empty, Notice, Page, Rows, Section } from '@/components/ui/states';
import { CreateWorkspaceForm } from '@/features/workspaces/forms';
import { fill, useI18n } from '@/i18n';

export const Route = createFileRoute('/o/$organizationId/')({
  // Set when the first workspace could not be made along with the organization.
  validateSearch: (search: Record<string, unknown>): { workspaceFailed?: boolean } =>
    search.workspaceFailed === true ? { workspaceFailed: true } : {},
  component: Workspaces,
});

function Workspaces() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organization, workspaces, contacts, reload } = useOrganization();
  const organizationId = organization.id;
  const admin = isOrganizationAdmin(organization.role);
  const { workspaceFailed } = Route.useSearch();

  return (
    <Page title={t.workspaces.title} help={t.workspaces.help}>
      <div className="text-muted-foreground">
        <p>{fill(t.organizations.yourRole, { role: t.roles[organization.role] })}</p>
        <p>
          {organization.role === 'member'
            ? t.roleHelp.self.member
            : t.roleHelp.organization[organization.role]}
        </p>
      </div>
      {workspaceFailed && workspaces.length === 0 ? (
        <Notice>
          <p role="alert">{t.organizations.workspaceFailed}</p>
        </Notice>
      ) : null}
      {workspaces.length === 0 ? (
        <Empty
          action={
            admin ? undefined : (
              <ul className="grid gap-2">
                {contacts.map((person) => (
                  <li key={person.email} className="break-all">
                    <span className="font-medium">{person.name}</span> ({t.roles[person.role]})
                    <span className="block text-muted-foreground">{person.email}</span>
                  </li>
                ))}
              </ul>
            )
          }
        >
          {admin ? t.workspaces.emptyAdmin : t.workspaces.emptyMember}
        </Empty>
      ) : (
        <Rows>
          {workspaces.map((workspace) => (
            <li key={workspace.id}>
              <Link
                to="/o/$organizationId/w/$workspaceId"
                params={{ organizationId, workspaceId: workspace.id }}
                className="flex min-h-14 items-center justify-between gap-3 px-1 py-2 font-medium break-words hover:bg-muted"
              >
                {workspace.name}
                <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </Rows>
      )}
      {admin ? (
        <Section title={t.workspaces.create}>
          <CreateWorkspaceForm
            organizationId={organizationId}
            onCreated={(workspaceId) => {
              void reload();
              void navigate({
                to: '/o/$organizationId/w/$workspaceId',
                params: { organizationId, workspaceId },
              });
            }}
          />
        </Section>
      ) : null}
    </Page>
  );
}
