import { createFileRoute } from '@tanstack/react-router';
import { useWorkspace } from '@/components/shell/organization-context';
import { NoPermission, Page } from '@/components/ui/states';
import { RenameForm } from '@/features/organizations/forms';
import { useI18n } from '@/i18n';
import { call, client } from '@/lib/api';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/settings')({
  component: Settings,
});

function Settings() {
  const { t } = useI18n();
  const { organization, workspace, reload } = useWorkspace();
  if (!workspace.manage) return <NoPermission />;
  const api = client.api
    .organizations({ organizationId: organization.id })
    .workspaces({ workspaceId: workspace.id });

  return (
    <Page title={t.workspaces.settingsTitle}>
      <RenameForm
        label={t.workspaces.name}
        name={workspace.name}
        onRename={async (name) => {
          await call(api.patch({ name }));
          await reload();
        }}
      />
    </Page>
  );
}
