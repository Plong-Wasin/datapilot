import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { NoPermission } from '@/components/ui/states';
import { EditSource } from '@/features/data-sources/edit';
import { useSources } from '@/features/data-sources/screens';

export const Route = createFileRoute(
  '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId/edit',
)({ component: Edit });

function Edit() {
  const navigate = useNavigate();
  const { dataSourceId } = Route.useParams();
  const { place, manage } = useSources();
  if (!manage) return <NoPermission />;
  return (
    <EditSource
      {...place}
      key={dataSourceId}
      dataSourceId={dataSourceId}
      onSaved={() =>
        void navigate({
          to: '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId',
          params: { ...place, dataSourceId },
        })
      }
    />
  );
}
