import { createFileRoute, Link, Navigate, useNavigate } from '@tanstack/react-router';
import { LoadFailure, Loading } from '@/components/ui/states';
import { AuthLayout } from '@/features/auth/layout';
import { CreateOrganizationForm } from '@/features/organizations/forms';
import { useI18n } from '@/i18n';
import { getSession } from '@/lib/api';
import { useLoad } from '@/lib/use-load';

export const Route = createFileRoute('/organizations/new')({ component: NewOrganization });

function NewOrganization() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const session = useLoad('session', getSession);

  if (session.error) return <LoadFailure error={session.error} onRetry={session.reload} />;
  if (session.loading) return <Loading />;
  if (!session.data)
    return <Navigate to="/sign-in" search={{ next: '/organizations/new' }} replace />;
  return (
    <AuthLayout title={t.organizations.createTitle}>
      <p className="text-muted-foreground">{t.organizations.createHelp}</p>
      <CreateOrganizationForm
        onCreated={(organizationId, workspaceId) =>
          void (workspaceId
            ? navigate({
                to: '/o/$organizationId/w/$workspaceId',
                params: { organizationId, workspaceId },
              })
            : navigate({
                to: '/o/$organizationId',
                params: { organizationId },
                search: { workspaceFailed: true },
              }))
        }
      />
      <Link to="/" className="flex min-h-11 items-center text-primary underline">
        {t.app.backHome}
      </Link>
    </AuthLayout>
  );
}
