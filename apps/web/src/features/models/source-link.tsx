import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';

/** The routes' way to a data source, where its model sharing choice is shown. */
export function sourceRouteLink(organizationId: string) {
  return (workspaceId: string, dataSourceId: string, label: string) => (
    <Button asChild variant="link">
      <Link
        to="/o/$organizationId/w/$workspaceId/data-sources/$dataSourceId"
        params={{ organizationId, workspaceId, dataSourceId }}
      >
        {label}
      </Link>
    </Button>
  );
}
