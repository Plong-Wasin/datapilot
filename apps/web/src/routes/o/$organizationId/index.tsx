import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { isOrganizationAdmin, useOrganization } from '@/components/shell/organization-context';
import { Empty, Page, Rows, Section } from '@/components/ui/states';
import { CreateWorkspaceForm } from '@/features/workspaces/forms';
import { fill, useI18n } from '@/i18n';

export const Route = createFileRoute('/o/$organizationId/')({ component: Workspaces });

function Workspaces() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organization, workspaces, reload } = useOrganization();
  const organizationId = organization.id;
  const admin = isOrganizationAdmin(organization.role);

  return (
    <Page title={t.workspaces.title} help={t.workspaces.help}>
      <p className="text-muted-foreground">
        {fill(t.organizations.yourRole, { role: t.roles[organization.role] })}
      </p>
      {workspaces.length === 0 ? (
        <Empty>{admin ? t.workspaces.emptyAdmin : t.workspaces.emptyMember}</Empty>
      ) : (
        <Rows>
          {workspaces.map((workspace) => (
            <li key={workspace.id}>
              <Link
                to="/o/$organizationId/w/$workspaceId"
                params={{ organizationId, workspaceId: workspace.id }}
                className="flex min-h-14 items-center justify-between gap-3 px-1 font-medium break-all hover:bg-muted"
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
