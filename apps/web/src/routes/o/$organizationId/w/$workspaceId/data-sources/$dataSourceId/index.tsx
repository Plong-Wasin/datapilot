import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { NoPermission } from '@/components/ui/states';
import { SourceDetail } from '@/features/data-sources/detail';
import { SourceLink, useSources } from '@/features/data-sources/screens';
import { SourceKnowledge } from '@/features/knowledge/screens';
import { useI18n } from '@/i18n';

export const Route = createFileRoute(
  '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId/',
)({ component: DataSource });

function DataSource() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { dataSourceId } = Route.useParams();
  const { place, manage, query } = useSources();
  if (!query) return <NoPermission />;
  return (
    <SourceDetail
      {...place}
      key={dataSourceId}
      dataSourceId={dataSourceId}
      manage={manage}
      editLink={
        <SourceLink to="edit" dataSourceId={dataSourceId}>
          {t.dataSources.detail.edit}
        </SourceLink>
      }
      setupLink={
        <SourceLink to="setup" dataSourceId={dataSourceId}>
          {t.dataSources.detail.finish}
        </SourceLink>
      }
      knowledge={<SourceKnowledge dataSourceId={dataSourceId} />}
      onDeleted={() =>
        void navigate({ to: '/o/$organizationId/w/$workspaceId/data-sources', params: place })
      }
    />
  );
}
