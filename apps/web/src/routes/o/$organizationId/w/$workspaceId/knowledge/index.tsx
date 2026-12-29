import { createFileRoute } from '@tanstack/react-router';
import { ListScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/knowledge/')({
  validateSearch: (search: Record<string, unknown>): { check?: string } =>
    typeof search.check === 'string' ? { check: search.check } : {},
  component: List,
});

function List() {
  return <ListScreen {...Route.useSearch()} />;
}
