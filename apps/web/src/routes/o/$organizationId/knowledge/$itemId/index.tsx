import { createFileRoute } from '@tanstack/react-router';
import { ItemScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/knowledge/$itemId/')({
  validateSearch: (search): { within?: string } =>
    typeof search.within === 'string' ? { within: search.within } : {},
  component: Item,
});

function Item() {
  return <ItemScreen itemId={Route.useParams().itemId} within={Route.useSearch().within} />;
}
