import { createFileRoute } from '@tanstack/react-router';
import { EditScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/knowledge/$itemId/edit')({
  validateSearch: (search): { from?: string } =>
    typeof search.from === 'string' ? { from: search.from } : {},
  component: Edit,
});

function Edit() {
  return <EditScreen itemId={Route.useParams().itemId} versionId={Route.useSearch().from} />;
}
