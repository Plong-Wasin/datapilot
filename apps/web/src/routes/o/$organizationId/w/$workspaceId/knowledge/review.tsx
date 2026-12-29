import { createFileRoute } from '@tanstack/react-router';
import { ReviewScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/knowledge/review')({
  validateSearch: (search): { item?: string } =>
    typeof search.item === 'string' ? { item: search.item } : {},
  component: Review,
});

function Review() {
  return <ReviewScreen selected={Route.useSearch().item} />;
}
