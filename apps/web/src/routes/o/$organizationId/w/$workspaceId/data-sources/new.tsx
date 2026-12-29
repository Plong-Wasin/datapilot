import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { NoPermission, Page } from '@/components/ui/states';
import { ConnectSource } from '@/features/data-sources/connect';
import { Sample, useSources } from '@/features/data-sources/screens';
import { useI18n } from '@/i18n';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/data-sources/new')({
  component: NewDataSource,
});

function NewDataSource() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { place, manage } = useSources();
  if (!manage) return <NoPermission />;
  return (
    <Page title={t.dataSources.connect} help={t.dataSources.help}>
      <ConnectSource
        {...place}
        sample={<Sample />}
        onSaved={(dataSourceId) =>
          void navigate({
            to: '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId/setup',
            params: { ...place, dataSourceId },
            replace: true,
          })
        }
      />
    </Page>
  );
}
