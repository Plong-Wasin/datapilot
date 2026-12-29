import { createFileRoute, Navigate } from '@tanstack/react-router';
import { LoadFailure, Loading } from '@/components/ui/states';
import { call, client, getSession } from '@/lib/api';
import { useLoad } from '@/lib/use-load';

export const Route = createFileRoute('/')({ component: Home });

/** Sends each person to where they were going to start anyway. */
function Home() {
  const start = useLoad('start', async () => {
    if (!(await getSession())) return { signedIn: false as const };
    const [first] = await call(client.api.organizations.get());
    return { signedIn: true as const, organizationId: first?.id };
  });

  if (start.error) return <LoadFailure error={start.error} onRetry={start.reload} />;
  if (!start.data) return <Loading />;
  if (!start.data.signedIn) return <Navigate to="/sign-in" replace />;
  const { organizationId } = start.data;
  return organizationId ? (
    <Navigate to="/o/$organizationId" params={{ organizationId }} replace />
  ) : (
    <Navigate to="/organizations/new" replace />
  );
}
