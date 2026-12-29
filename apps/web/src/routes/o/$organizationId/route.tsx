import { createFileRoute, Link, Navigate, Outlet, useParams } from '@tanstack/react-router';
import { AppShell } from '@/components/shell/app-shell';
import { loadOrganization } from '@/components/shell/load-organization';
import { OrganizationContext } from '@/components/shell/organization-context';
import { LoadFailure, Loading } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { useLoad } from '@/lib/use-load';

export const Route = createFileRoute('/o/$organizationId')({ component: OrganizationLayout });

function OrganizationLayout() {
  const { t } = useI18n();
  const { organizationId } = Route.useParams();
  const { workspaceId } = useParams({ strict: false });
  const loaded = useLoad(`${organizationId}/${workspaceId ?? ''}`, () =>
    loadOrganization(organizationId, workspaceId),
  );

  if (loaded.error) {
    return (
      <main className="grid justify-items-start gap-4 p-6">
        <LoadFailure error={loaded.error} onRetry={loaded.reload} />
        <Link to="/" className="flex min-h-11 items-center text-primary underline">
          {t.app.backHome}
        </Link>
      </main>
    );
  }
  if (loaded.loading) return <Loading />;
  if (!loaded.data) return <Navigate to="/sign-in" replace />;

  const state = { ...loaded.data, reload: loaded.reload };
  return (
    <OrganizationContext value={state}>
      <AppShell state={state}>
        {/* A screen's own state, such as a shown invitation link, does not follow a switch. */}
        <div key={`${organizationId}/${workspaceId ?? ''}`}>
          <Outlet />
        </div>
      </AppShell>
    </OrganizationContext>
  );
}
