import {
  createFileRoute,
  Link,
  Navigate,
  Outlet,
  useLocation,
  useParams,
} from '@tanstack/react-router';
import { useRef } from 'react';
import { AppShell } from '@/components/shell/app-shell';
import { loadOrganization } from '@/components/shell/load-organization';
import { OrganizationContext } from '@/components/shell/organization-context';
import { LoadFailure, Loading } from '@/components/ui/states';
import { AuthLayout } from '@/features/auth/layout';
import { useI18n } from '@/i18n';
import { useLoad } from '@/lib/use-load';

export const Route = createFileRoute('/o/$organizationId')({ component: OrganizationLayout });

function OrganizationLayout() {
  const { t } = useI18n();
  const { organizationId } = Route.useParams();
  const { workspaceId } = useParams({ strict: false });
  const here = useLocation({ select: (location) => location.pathname + location.searchStr });
  // This stays mounted while the redirect to sign-in is under way, when `here` is already the
  // sign-in page: the page asked for is the last one that was ours.
  const asked = useRef(here);
  if (here.startsWith('/o/')) asked.current = here;
  const loaded = useLoad(`${organizationId}/${workspaceId ?? ''}`, () =>
    loadOrganization(organizationId, workspaceId),
  );

  if (loaded.error) {
    return (
      <AuthLayout>
        <LoadFailure error={loaded.error} onRetry={loaded.reload} />
        <Link to="/" className="flex min-h-11 items-center text-primary underline">
          {t.app.backHome}
        </Link>
      </AuthLayout>
    );
  }
  if (loaded.loading) return <Loading />;
  if (!loaded.data) return <Navigate to="/sign-in" search={{ next: asked.current }} replace />;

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
