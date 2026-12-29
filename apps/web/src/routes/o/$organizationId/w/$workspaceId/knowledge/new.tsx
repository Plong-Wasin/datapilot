import { createFileRoute } from '@tanstack/react-router';
import { NewScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/knowledge/new')({
  validateSearch: (search): { feedback?: string } =>
    typeof search.feedback === 'string' ? { feedback: search.feedback } : {},
  component: New,
});

function New() {
  return <NewScreen feedbackId={Route.useSearch().feedback} />;
}
