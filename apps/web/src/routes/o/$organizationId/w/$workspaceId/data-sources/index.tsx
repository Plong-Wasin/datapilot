import { createFileRoute } from '@tanstack/react-router';
import { Page } from '@/components/ui/states';
import { useSources, WorkspaceSources } from '@/features/data-sources/screens';
import { useI18n } from '@/i18n';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/data-sources/')({
  component: DataSources,
});

function DataSources() {
  const { t } = useI18n();
  useSources();
  return (
    <Page title={t.dataSources.title}>
      <WorkspaceSources />
    </Page>
  );
}
