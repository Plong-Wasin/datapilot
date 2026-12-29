import { createFileRoute } from '@tanstack/react-router';
import { ItemScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/knowledge/$itemId/')({
  component: Item,
});

function Item() {
  return <ItemScreen itemId={Route.useParams().itemId} />;
}
