import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { NoPermission } from '@/components/ui/states';
import { SetupDone } from '@/features/data-sources/done';
import { SourceLink, useSources } from '@/features/data-sources/screens';
import { SetupSource } from '@/features/data-sources/setup';
import { InviteColleague } from '@/features/invitations/invite-colleague';
import { useI18n } from '@/i18n';

export const Route = createFileRoute(
  '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId/setup',
)({
  // How many tables were allowed, once the flow is done.
  validateSearch: (search: Record<string, unknown>): { allowed?: number } =>
    typeof search.allowed === 'number' ? { allowed: search.allowed } : {},
  component: Setup,
});

function Setup() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { dataSourceId } = Route.useParams();
  const { allowed } = Route.useSearch();
  const { place, manage } = useSources();
  if (!manage) return <NoPermission />;
  if (allowed !== undefined) {
    return (
      <SetupDone
        count={allowed}
        action={
          <SourceLink to="view" dataSourceId={dataSourceId} variant="default">
            {t.dataSources.setup.open}
          </SourceLink>
        }
        invite={<InviteColleague />}
      />
    );
  }
  return (
    <SetupSource
      {...place}
      key={dataSourceId}
      dataSourceId={dataSourceId}
      editLink={
        <SourceLink to="edit" dataSourceId={dataSourceId}>
          {t.dataSources.setup.editConnection}
        </SourceLink>
      }
      onSaved={(count) =>
        void navigate({
          to: '/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId/setup',
          params: { ...place, dataSourceId },
          search: { allowed: count },
          replace: true,
        })
      }
    />
  );
}
