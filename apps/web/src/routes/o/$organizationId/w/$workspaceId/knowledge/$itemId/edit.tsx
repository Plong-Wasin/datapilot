import { createFileRoute } from '@tanstack/react-router';
import { EditScreen } from '@/features/knowledge/screens';

export const Route = createFileRoute('/o/$organizationId/w/$workspaceId/knowledge/$itemId/edit')({
  validateSearch: (search): { from?: string; feedback?: string; within?: string } => ({
    ...(typeof search.from === 'string' && { from: search.from }),
    ...(typeof search.feedback === 'string' && { feedback: search.feedback }),
    ...(typeof search.within === 'string' && { within: search.within }),
  }),
  component: Edit,
});

function Edit() {
  const { from, feedback, within } = Route.useSearch();
  return (
    <EditScreen
      itemId={Route.useParams().itemId}
      versionId={from}
      feedbackId={feedback}
      within={within}
    />
  );
}
